// What a `write` or an `edit` of a file outside the thread's folder would change, as its permission's card shows it:
// worked out when the permission is asked, from the arguments that the approval binds and
// the call runs with, and from the file as it is then. An edit is applied by pi-durable's own code of the tool, which
// its package does not export: it is imported by path, and checked on every upgrade of pi-durable.
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { createTwoFilesPatch, OMIT_HEADERS } from "diff";
import {
  applyEditsToNormalizedContent,
  detectLineEnding,
  type Edit,
  normalizeToLF,
  restoreLineEndings,
  stripBom,
} from "../node_modules/@earendil-works/pi-durable/dist/tools/edit-diff.js";
import type { FileChange } from "./contract.ts";
import { isBinary, isDataStat, readFd } from "./gate.ts";

/**
 * The most a card shows of a change: lines added and removed in all, and the size of its patch in bytes. A larger
 * change is not shown, and not put in the permission's entry, which every client of the thread gets.
 */
export const mostLines = 1000;
const mostBytes = 50_000;
/** A file, or what an edit puts in, larger than this is not compared: the change is said to be too large. */
const mostRead = 10_000_000;

/**
 * The lines of a change from `before` to `after`, in the unified format without the lines that name the file, with 4
 * lines around each place, as pi-durable's `edit` makes one. Nothing when it adds and removes more than `most` lines:
 * the comparison stops there, so that it takes a few milliseconds, and about 50 at `mostLines`.
 */
export const patchOf = (before: string, after: string, most: number): string | undefined =>
  createTwoFilesPatch("", "", before, after, undefined, undefined, {
    context: 4,
    maxEditLength: most,
    headerOptions: OMIT_HEADERS,
  });

/** How many lines a patch adds and removes. */
const changed = (patch: string) => patch.split("\n").filter((line) => /^[+-]/.test(line)).length;

/** Why a file was not read, as the card says it, and whether there is something at its path. */
class Unread extends Error {
  constructor(
    message: string,
    readonly there: boolean,
  ) {
    super(message);
  }
}

/**
 * The file at a real path as it is: nothing when there is none, otherwise its size and, unless it is too large, its
 * bytes. The path has no link left in it, so a link in its place is not followed; the size and the bytes are of the
 * one file that was opened, and never of a file of the data folder `home`. Throws `Unread` when the path is no file
 * or the file cannot be read.
 */
function look(path: string, home: string): { size: number; bytes: Buffer | undefined } | undefined {
  let file: number;
  try {
    // Without waiting, so that a pipe in its place does not hold the host.
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return undefined;
    if (code === "ENOTDIR") throw new Unread("A folder of this path is a file.", false);
    if (code === "ELOOP") throw new Unread("This path has become a link.", true);
    throw new Unread(`This file cannot be read: ${code}.`, true);
  }
  try {
    const found = fstatSync(file);
    if (!found.isFile()) throw new Unread("This path is not a file.", true);
    if (isDataStat(found, home)) throw new Unread("This path leads into slk's own data folder now.", true);
    const { size } = found;
    if (size > mostRead) return { size, bytes: undefined };
    // One byte more than the file has tells a file that grows while it is read.
    const bytes = readFd(file, size + 1);
    if (bytes.length > size) throw new Unread("This file changed while it was read.", true);
    return { size, bytes };
  } catch (error) {
    if (error instanceof Unread) throw error;
    throw new Unread(`This file cannot be read: ${(error as NodeJS.ErrnoException).code}.`, true);
  } finally {
    closeSync(file);
  }
}

/**
 * What the call of `tool` with `args`, which name the real path `path`, in a host of the data folder `home`, would change in the file as it is now. A write
 * is compared with the file it replaces, and a new file is all added lines; an edit is applied to the file as the tool
 * applies it, and compared as the tool writes it, with its byte order mark and line breaks. An edit that cannot be, or
 * a file that cannot be read, is a `problem`, and the patch is then what the call gives on its own: the content a
 * write gives, each replacement of an edit. A change that is binary or too large is `hidden`.
 */
export function changeOf(
  tool: "write" | "edit",
  path: string,
  args: Record<string, unknown>,
  home: string,
): FileChange {
  const change: FileChange = { exists: false, size: 0, patch: "", hidden: "", problem: "" };
  let file: ReturnType<typeof look>;
  try {
    file = look(path, home);
    change.exists = file !== undefined;
  } catch (error) {
    if (!(error instanceof Unread)) throw error;
    change.exists = error.there;
    change.problem = error.message;
  }
  // A zero byte, or bytes that are no text: what the tools read and write as text would not be what is there.
  const binary = file?.bytes !== undefined && isBinary(file.bytes);
  const text = binary ? undefined : file?.bytes?.toString("utf8");
  const large = file !== undefined && file.bytes === undefined;
  let patch: string | undefined;
  if (tool === "write") {
    const content = String(args.content);
    change.size = Buffer.byteLength(content);
    if (binary || content.includes("\0")) change.hidden = "binary";
    else if (large || change.size > mostRead) change.hidden = "large";
    else patch = patchOf(text ?? "", content, mostLines);
  } else {
    const edits = args.edits as Edit[];
    change.size = file?.size ?? 0;
    if (binary || edits.some((edit) => `${edit.oldText}${edit.newText}`.includes("\0"))) change.hidden = "binary";
    else if (large || edits.reduce((sum, edit) => sum + edit.newText.length, 0) > mostRead) change.hidden = "large";
    else {
      try {
        if (change.problem) throw new Error(change.problem);
        if (!file) throw new Error("There is no file at this path.");
        // As the tool does: replaced without a byte order mark and with line feeds, written with the file's own.
        const { bom, text: content } = stripBom(text!);
        const { newContent } = applyEditsToNormalizedContent(normalizeToLF(content), edits, path);
        patch = patchOf(text!, bom + restoreLineEndings(newContent, detectLineEnding(content)), mostLines);
      } catch (error) {
        change.problem = (error as Error).message;
        // Each replacement, while the lines they add and remove are within the bound in all.
        patch = "";
        for (const edit of edits) {
          const one = patchOf(normalizeToLF(edit.oldText), normalizeToLF(edit.newText), mostLines - changed(patch));
          if (one === undefined) {
            patch = undefined;
            break;
          }
          patch += one;
        }
      }
    }
  }
  if (change.hidden) return change;
  if (patch === undefined || changed(patch) > mostLines || Buffer.byteLength(patch) > mostBytes)
    change.hidden = "large";
  // A change without a place in the file is none: the content is what the file holds, or empty.
  else if (patch.includes("@@")) change.patch = patch;
  return change;
}
