// What a write or an edit of a file outside the project's folder would change, on its permission's card:
// the change that the host worked out when it asked, from the arguments the answer is bound
// to, in the look of the design's "Diffs", and a line on what allowing it does. The first paint of a thread does not
// need it, so it is a script of its own, loaded with the first such card.
import type { ReactNode } from "react";
import type { PermissionAsk } from "../host/contract.ts";
import type { DiffLine } from "./activity.ts";

/**
 * What the change needs of the thread's document, which gives it: the diff of a call's line (web/activity.tsx), and
 * how a text of the model's is drawn with its invisible characters marked (web/permission.tsx). Given, and not
 * imported, so that this script holds the change alone.
 */
export type Given = {
  ask: PermissionAsk;
  Diff(props: { file: string; lines: readonly DiffLine[]; most: number; mark(text: string): ReactNode }): ReactNode;
  diffOf(patch: string): DiffLine[];
  mark(text: string): ReactNode;
};

/** Lines from which the box of a change scrolls, and a line under it says how long the change is. */
const longChange = 9;

/** A size in bytes, as the design writes one. */
const sized = (bytes: number) =>
  bytes < 1000
    ? `${bytes} ${bytes === 1 ? "byte" : "bytes"}`
    : bytes < 1_000_000
      ? `${(bytes / 1000).toFixed(1)} KB`
      : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** What a write or an edit would change, and what allowing it does, as the card says it. */
export function Change({ ask, Diff, diffOf, mark }: Given) {
  const { exists, size, patch, hidden, problem } = ask.change!;
  const write = ask.tool === "write";
  const outside = "outside the project's folder";
  const said = [
    write
      ? exists
        ? `Replaces what this file, ${outside}, holds.`
        : `Creates this file, ${outside}.`
      : `Changes this file, ${outside}.`,
  ];
  if (hidden === "binary") {
    said.push(
      write
        ? `What it writes, ${sized(size)}, or the file it replaces is binary, and is not shown.`
        : `The file, ${sized(size)}, or what the edit puts in is binary, and the change is not shown.`,
    );
  } else if (hidden === "large") {
    said.push(
      `The change is too large to show: more than 1,000 lines or 50 KB, or of a file over 10 MB. ${write ? "What it writes" : "The file"} is ${sized(size)}.`,
    );
  } else if (problem) {
    said.push(problem);
    if (!write) said.push("Allowed, it fails unless the file has changed by then.");
    if (patch) said.push(write ? "Below is what it writes." : "Below is each replacement on its own.");
  } else if (!patch) said.push(exists ? "It writes what the file already holds." : "It writes an empty file.");
  else {
    said.push(
      !write
        ? "Below is its change of the file as it is now."
        : exists
          ? "Below is the change from what it holds now."
          : "Below is what it writes.",
    );
    // A line break at the end is a change that the lines do not show: the patch marks the line that has none.
    const marked = patch.split("\n");
    const unended = (signs: string) =>
      marked.some((line, at) => line.startsWith("\\") && signs.includes(marked[at - 1]![0]!));
    if (unended("+ ")) said.push("The file it leaves ends without a line break.");
    else if (unended("-")) said.push("The file ends without a line break now.");
  }
  const lines = patch ? diffOf(patch) : [];
  // The lines of the file, and not the marks between two places of it.
  const count = lines.filter((line) => line.before !== undefined || line.after !== undefined).length;
  return (
    <>
      <p>{said.join(" ")}</p>
      {patch && <Diff file={ask.path ?? ""} lines={lines} most={lines.length} mark={mark} />}
      {count > longChange && <p className="long">{count} lines: scroll the box to read all of the change.</p>}
    </>
  );
}
