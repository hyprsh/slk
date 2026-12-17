// What a prompt names: the user's commands, the skills, and files and threads. The commands
// are prompt files in the data folder, `commands/<name>.md`; the skills are `<name>/SKILL.md` in `~/.agents/skills` and
// in the thread's folder's `.agents/skills`, and slk's own, house-style, is in the executable. Completion lists them
// and the files of a thread's folder; host/engine.ts gives the model what a prompt names. Without pi-durable:
// host/engine.ts asks here.
import {
  closeSync,
  constants,
  type Dirent,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import type { FileList, Named } from "./contract.ts";
import { dataFolderPrefix, isDataFile, readFd, realTarget, toolPath, within } from "./gate.ts";
import houseStyleFile from "./house-style.md" with { type: "text" };
import { referencesOf, trailingPunctuation } from "./names.ts";
import { watchOf } from "./watch.ts";

export { referencesOf };

/** A name of a command or a skill: a letter or a digit, then letters, digits, `-`, `_` and `.`. */
const nameRule = /^[A-Za-z0-9][\w.-]{0,63}$/;
/** What a list's line of a skill, and a description in completion, is cut to, in characters. */
const lineLength = 100;
/** The most of a file that is read for its frontmatter. */
const headBytes = 8 * 1024;
/** A command's file or a skill's `SKILL.md` larger than this is not read. */
const mostBody = 256 * 1024;

/** `text` on one line, cut after `length` characters. */
const shorten = (text: string, length: number) => {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > length ? `${line.slice(0, length - 1).trimEnd()}…` : line;
};

/**
 * The bytes of the file at a real path, at most `most` of them, and its size; nothing when it is not a file or cannot
 * be opened. Not through a link in its place, and without waiting for a pipe.
 */
function readFile(real: string, most: number): { bytes: Buffer; size: number } | undefined {
  let file: number;
  try {
    file = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const found = fstatSync(file);
    if (!found.isFile()) return undefined;
    return { bytes: readFd(file, Math.min(found.size, most)), size: found.size };
  } finally {
    closeSync(file);
  }
}

/**
 * A Markdown file's frontmatter, its `name` and `description` when they are texts, and the rest of it. Frontmatter that
 * is not YAML gives neither.
 */
function frontmatter(text: string): { name: string; description: string; body: string } {
  const found = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!found) return { name: "", description: "", body: text };
  let fields: unknown;
  try {
    fields = Bun.YAML.parse(found[1]!);
  } catch {
    fields = undefined;
  }
  const field = (key: string) => {
    const value = typeof fields === "object" && fields !== null ? (fields as Record<string, unknown>)[key] : undefined;
    return typeof value === "string" ? value.trim() : "";
  };
  return { name: field("name"), description: field("description"), body: text.slice(found[0].length) };
}

/** The user's commands, by name: each `<name>.md` of the folder `commands` of the data folder. */
export function commandsOf(home: string): Named[] {
  const folder = join(home, "commands");
  const list: Named[] = [];
  for (const file of names(folder)) {
    if (!file.endsWith(".md") || !nameRule.test(file.slice(0, -3))) continue;
    const head = readFile(join(folder, file), headBytes);
    if (!head) continue;
    const { description, body } = frontmatter(head.bytes.toString("utf8"));
    // Without a description, the first line of the prompt.
    let line = description;
    for (const one of body.split("\n")) {
      if (line !== "") break;
      line = one.trim();
    }
    list.push({ name: file.slice(0, -3), description: shorten(line, lineLength) });
  }
  return list;
}

/** What the command `name` gives the model: its file without the frontmatter. Nothing when there is no such command. */
export function commandBody(home: string, name: string): string | undefined {
  if (!nameRule.test(name)) return undefined;
  const file = readFile(join(home, "commands", `${name}.md`), mostBody);
  if (file && file.size > mostBody) throw new Error(`The command /${name} is larger than 256 KB.`);
  return file && frontmatter(file.bytes.toString("utf8")).body.trim();
}

/** The names in a folder, sorted; none when there is no folder. */
function names(folder: string): string[] {
  try {
    return readdirSync(folder).sort();
  } catch {
    return [];
  }
}

/** A skill: its name, its line, and its `SKILL.md` as a real path, or the text of slk's own. */
export type Skill = Named & ({ file: string } | { text: string });

/** slk's own skill, the house style of long write-ups, which slk's prompt names: its text is in the executable. */
const houseStyle: Skill = {
  name: "house-style",
  description: "How long write-ups look, with tables, sources, quotes and pictures.",
  text: houseStyleFile.trim(),
};

/**
 * The skills of a thread that works in `folder`: those of the folder's `.agents/skills` first, then the user's of
 * `~/.agents/skills`, each by name; a name that came before is left out. A skill is a folder with a `SKILL.md`, named by
 * its frontmatter's `name` or the folder's. It is judged by where its `SKILL.md` really leads, as the permissions judge
 * a file: never a file of slk's data folder `home`, and a skill of the thread's folder only when it leads to a
 * file in that folder, which the tools read without asking. The user's own skills lead anywhere else they put them.
 * slk's own skill comes last by name, so that a skill of the folder or the user's of its name stands in its place, as
 * AGENTS.md comes after slk's lines. Whichever it is comes first in the list, so that no number of skills leaves the
 * skill that slk's lines name out of the prompt.
 */
export function skillsOf(folder: string, home: string): Skill[] {
  const list: Skill[] = [];
  const seen = new Set<string>();
  const theirs = join(folder, ".agents", "skills");
  const mine = join(homedir(), ".agents", "skills");
  // A thread that works in `~` has the user's skills as its folder's: they are judged as the folder's.
  const roots: [string, boolean][] = [[theirs, true]];
  if (!(statAt(theirs) && within(mine, theirs))) roots.push([mine, false]);
  for (const [skills, inside] of roots) {
    for (const entry of names(skills)) {
      if (entry.startsWith(".")) continue;
      let file: string;
      try {
        file = realpathSync(join(skills, entry, "SKILL.md"));
      } catch {
        continue;
      }
      if (isDataFile(file, home) || (inside && !within(file, folder))) continue;
      const head = readFile(file, headBytes);
      if (!head) continue;
      const { name, description } = frontmatter(head.bytes.toString("utf8"));
      const named = name || entry;
      if (!nameRule.test(named) || seen.has(named)) continue;
      seen.add(named);
      list.push({ name: named, description: shorten(description, lineLength), file });
    }
  }
  const style = list.findIndex((skill) => skill.name === houseStyle.name);
  list.unshift(style === -1 ? houseStyle : list.splice(style, 1)[0]!);
  return list;
}

/** The most characters of skills' lines in the system prompt: about 575 tokens, within the 2,000-token budget. */
const mostListed = 2300;

/**
 * The list of skills in the system prompt: a line for each, its name and its description, cut to 100 characters, as
 * many as fit in `mostListed`, and how many more there are. Nothing without skills.
 */
export function skillSection(skills: readonly Skill[]): string | undefined {
  if (skills.length === 0) return undefined;
  const lines: string[] = [];
  let length = 0;
  for (const skill of skills) {
    const line = shorten(`- ${skill.name}${skill.description ? `: ${skill.description}` : ""}`, lineLength);
    // As the request carries it, with the line break before it: a quote, a backslash or a line break is two characters
    // there, and the quotes JSON.stringify adds stand for the line break.
    const size = JSON.stringify(line).length;
    if (length + size > mostListed) break;
    lines.push(line);
    length += size;
  }
  const more = skills.length - lines.length;
  if (more > 0) lines.push(`- and ${more} more, not listed.`);
  return `Skills are instructions for kinds of tasks. Before a task that one is for, load it with the skill tool.\n${lines.join("\n")}`;
}

/**
 * What the model gets of a skill: its `SKILL.md` without the frontmatter, and the folder it is in, for its other
 * files, which `read` reads as any other file. Read again by the real path that `skillsOf` judged, not through a link.
 * slk's own has no folder: it has no other files.
 */
export function skillText(skill: Skill): string {
  if ("text" in skill) return `<skill name="${skill.name}">\n${skill.text}\n</skill>`;
  const file = readFile(skill.file, mostBody);
  if (!file) throw new Error(`The skill ${skill.name} cannot be read.`);
  if (file.size > mostBody) throw new Error(`The skill ${skill.name} is larger than 256 KB.`);
  const folder = skill.file.slice(0, skill.file.lastIndexOf(sep));
  return `<skill name="${skill.name}" folder="${folder}">\n${frontmatter(file.bytes.toString("utf8")).body.trim()}\n</skill>`;
}

/** What the model gets of one file at most: as the tool `read` gives it. */
const fileBytes = 50 * 1024;
const fileLines = 2000;
/** What the model gets of all the files of a prompt at most. */
export const mostReferenced = 100 * 1024;

/** A file named in a prompt, as the model gets it. */
const fileBlock = (path: string, text: string) => `<file path=${JSON.stringify(path)}>\n${text}\n</file>`;

/**
 * What the model gets of the file `path` names in a thread that works in `folder`: its text, up to 2,000 lines or 50 KB
 * (matching `read`), and at most what is `left` of the prompt's 100 KB, which it lessens. A file the tools would have to
 * ask for, outside the folder, is not read, and neither is one of the data folder `home`: the model is told why,
 * and can use `read`. Nor a folder, an image or a file that is not text. Nothing when there is no file: the reference
 * stays text. A path that ends in punctuation is also tried without it, as in "look at @a.ts.".
 */
export function fileReference(folder: string, home: string, path: string, left: { bytes: number }): string | undefined {
  for (const one of new Set([path, path.replace(trailingPunctuation, "")])) {
    if (!one) continue;
    let real: string;
    try {
      real = realTarget(toolPath(folder, one));
    } catch {
      // Links in a circle, or a path too long: it leads to nothing.
      continue;
    }
    const found = statAt(real);
    if (!found) continue;
    if (isDataFile(real, home)) {
      return fileBlock(one, "Not included: it is in slk's own data folder, which the agent does not reach.");
    }
    if (!within(real, folder)) {
      return fileBlock(one, "Not included: it is outside the thread's folder. `read` reads it, if the user allows.");
    }
    if (found.isDirectory()) return fileBlock(one, "Not included: it is a folder.");
    if (/\.(png|jpe?g|gif|webp)$/i.test(real)) return fileBlock(one, "Not included: it is an image. `read` shows it.");
    if (left.bytes <= 0) return fileBlock(one, "Not included: the prompt's files are over 100 KB. `read` reads it.");
    const most = Math.min(fileBytes, left.bytes);
    const file = readFile(real, most + 1);
    if (!file) return fileBlock(one, "Not included: it is not a file that can be read.");
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(cut(file.bytes, most));
    } catch {
      text = "\0";
    }
    if (text.includes("\0")) return fileBlock(one, `Not included: it is not text (${file.size} bytes).`);
    const lines = text.split("\n");
    if (lines.length > fileLines) text = lines.slice(0, fileLines).join("\n");
    const shown = Buffer.byteLength(text);
    left.bytes -= shown;
    if (shown < file.size) {
      const count = text.split("\n").length;
      text += `\n[The first ${count} lines, ${shown} of ${file.size} bytes. \`read\` reads the rest.]`;
    }
    return fileBlock(one, text);
  }
  return undefined;
}

/**
 * The bytes of a file up to `most`: all of them when there are no more, otherwise up to the end of the last line that
 * is whole in them, so that no character is cut.
 */
function cut(bytes: Buffer, most: number): Buffer {
  if (bytes.length <= most) return bytes;
  const end = bytes.lastIndexOf(10, most - 1);
  return bytes.subarray(0, end < 0 ? 0 : end);
}

/** What is at a path, or nothing, also when a part of it is a file. */
function statAt(path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

/** The files completion offers at most, and how many files of a folder are looked at at most. */
const mostOffered = 50;
const mostListedFiles = 200_000;
/** How long listing a folder's files may take, in milliseconds. */
const listingMs = 2000;

/** Pre-lowercased path entry cached briefly across consecutive completion keystrokes. */
type ListedEntry = { path: string; lower: string; nameStart: number };
type ListedCache = {
  data: string;
  folderMtime: number;
  indexMtime: number;
  ignoreMtime: number;
  at: number;
  lastQuery: string;
  /** The version of the folder's watch before it was listed, when it was watched. */
  version: number | undefined;
  entries: ListedEntry[];
  evict: ReturnType<typeof setTimeout>;
};
const fileCache = new Map<string, ListedCache>();
const cacheTtlMs = 1500;
/** Of a folder that is watched: until something in it changes, and no longer than this, so that memory is let go. */
const watchedTtlMs = 30_000;
const maxCachedFolders = 8;

const mtimeOf = (path: string) => statAt(path)?.mtimeMs ?? -1;

/** Drops cached completion entries for `folder` (called when a tool mutates the folder). */
export function invalidateFiles(folder: string) {
  try {
    const key = realpathSync(folder);
    const cached = fileCache.get(key);
    if (cached) {
      clearTimeout(cached.evict);
      fileCache.delete(key);
    }
  } catch {
    // Folder no longer exists; nothing to invalidate.
  }
}

/**
 * The files of a thread's folder whose path holds `query`, for completion: those whose name begins with it first,
 * then whose name holds it, then whose path does, the shorter first. Without the files that `.gitignore` leaves out,
 * as git lists them, and without slk's data folder `home`. In a folder that is no repository of git's, every file but
 * those of `.git` and `node_modules` folders. At most 50, and `more` when there are more.
 */
export async function filesOf(folder: string, home: string, query: string): Promise<FileList> {
  // Nothing of a folder in slk's data folder.
  const real = realpathSync(folder);
  if (within(real, home)) return { files: [], more: false };
  const data = dataFolderPrefix(real, home);
  const wanted = query.toLowerCase();
  const folderMtime = mtimeOf(real);
  const indexMtime = mtimeOf(join(real, ".git", "index"));
  const ignoreMtime = mtimeOf(join(real, ".gitignore"));
  const now = performance.now();
  const version = watchOf(real)?.version;
  const ttl = version === undefined ? cacheTtlMs : watchedTtlMs;
  const cached = fileCache.get(real);
  let entries: ListedEntry[];
  // Reuse the pre-lowercased list when folder/index/.gitignore mtimes match: in a watched folder until it changes, in
  // another across forward typing within one completion burst.
  if (
    cached &&
    cached.version === version &&
    (version !== undefined || (wanted !== "" && wanted.startsWith(cached.lastQuery))) &&
    cached.data === data &&
    cached.folderMtime === folderMtime &&
    cached.indexMtime === indexMtime &&
    cached.ignoreMtime === ignoreMtime &&
    now - cached.at < ttl
  ) {
    cached.lastQuery = wanted;
    entries = cached.entries;
  } else {
    if (cached) clearTimeout(cached.evict);
    const all = (await gitFiles(real)) ?? (await walk(real));
    entries = [];
    for (const path of all) {
      if (data && (path.startsWith(data) || `${path}/` === data)) continue;
      const lower = path.toLowerCase();
      entries.push({ path, lower, nameStart: lower.lastIndexOf("/") + 1 });
    }
    if (!fileCache.has(real) && fileCache.size >= maxCachedFolders) {
      const oldest = fileCache.keys().next().value!;
      clearTimeout(fileCache.get(oldest)!.evict);
      fileCache.delete(oldest);
    }
    // Automatically release memory when idle so large repo listings are never retained in heap.
    const evict = setTimeout(() => fileCache.delete(real), ttl);
    evict.unref();
    const at = { folderMtime, indexMtime, ignoreMtime, version, at: now };
    fileCache.set(real, { data, ...at, lastQuery: wanted, entries, evict });
  }

  // Bucket by match rank (0: basename prefix, 1: basename contains, 2: path contains) so we never sort lower-ranked
  // buckets once higher-ranked buckets already fill `mostOffered`.
  const b0: string[] = [];
  const b1: string[] = [];
  const b2: string[] = [];
  let total = 0;
  for (let i = 0; i < entries.length; i++) {
    const { path, lower, nameStart } = entries[i]!;
    if (wanted !== "") {
      const at = lower.indexOf(wanted);
      if (at < 0) continue;
    }
    total += 1;
    if (wanted === "" || lower.startsWith(wanted, nameStart)) {
      b0.push(path);
    } else if (b0.length < mostOffered) {
      if (lower.indexOf(wanted, nameStart) >= 0) b1.push(path);
      else if (b0.length + b1.length < mostOffered) b2.push(path);
    }
  }
  const byOrder = (a: string, b: string) => a.length - b.length || (a < b ? -1 : 1);
  b0.sort(byOrder);
  const files = b0.slice(0, mostOffered);
  if (files.length < mostOffered) {
    b1.sort(byOrder);
    files.push(...b1.slice(0, mostOffered - files.length));
  }
  if (files.length < mostOffered) {
    b2.sort(byOrder);
    files.push(...b2.slice(0, mostOffered - files.length));
  }
  return { files, more: total > mostOffered };
}

/**
 * The files of a folder as git lists them, tracked and not ignored, relative to the folder; nothing when it is in no
 * repository. `ls-files` runs no hook, no filter and no other program of the configuration (see `git`). It writes no
 * lock, so it does not get in the way of the agent's git.
 */
async function gitFiles(folder: string): Promise<string[] | undefined> {
  // At most `mostListedFiles` paths of 1 KB each: git is stopped once it has written more.
  const listed = await git(
    folder,
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"],
    mostListedFiles * 1024,
  );
  if (!listed || (!listed.over && listed.code !== 0)) return undefined;
  const files = listed.out.toString("utf8").split("\0");
  // The last is after the last path's end: empty, or a path that was cut.
  files.pop();
  return files.length > mostListedFiles ? files.slice(0, mostListedFiles) : files;
}

/** What every command is given: no program of the repository's, no transport, and paths as they are, not patterns. */
export const gitOptions = ["-c", "core.fsmonitor=false", "-c", "protocol.allow=never", "--literal-pathspecs"];

/**
 * git's own executable. On a Mac `git` is a stand-in that looks for it at every start, which takes as long as a short
 * command itself. Looked for again when it is gone, as after an update of Xcode; `git` when it is not where git says.
 */
let program: string | undefined;
export function gitProgram(): string {
  if (program === undefined || (program !== "git" && !existsSync(program))) {
    const found = Bun.spawnSync(["git", "--exec-path"], { env: gitEnv(), stderr: "ignore", timeout: listingMs });
    const real = join(found.stdout.toString().trim(), "git");
    program = isAbsolute(real) && existsSync(real) ? real : "git";
  }
  return program;
}

/**
 * Runs git in `folder` with `args`, to list and to read what it keeps, and never to run a program that the
 * repository's configuration names, which the agent writes without asking in the thread's folder: its own
 * configuration and `.gitattributes`. So `core.fsmonitor` is off, which would have git run a program to learn what
 * changed, and no transport is allowed (`GIT_ALLOW_PROTOCOL` empty, which the configuration cannot override), nor a
 * fetch of an object that a partial clone lacks, which would run `core.sshCommand` or another transport's program. The commands that slk runs (`ls-files`, `ls-tree`, `rev-parse`,
 * `symbolic-ref`, `cat-file --batch` without `--filters` or `--textconv`) run no hook, no filter, no textconv and no
 * external diff. `input` is given to git's input; its output is read up to `most` bytes, after which git is
 * stopped (`over`). Nothing when git cannot be started; throws when it takes more than 2 s.
 */
export async function git(
  folder: string,
  args: readonly string[],
  most: number,
  input?: string,
): Promise<{ code: number; out: Buffer; over: boolean } | undefined> {
  let run: Bun.Subprocess<"pipe" | "ignore", "pipe", "ignore">;
  try {
    run = Bun.spawn([gitProgram(), ...gitOptions, ...args], {
      cwd: folder,
      stdin: input === undefined ? "ignore" : "pipe",
      stdout: "pipe",
      stderr: "ignore",
      env: gitEnv(),
      timeout: listingMs,
    });
  } catch {
    return undefined;
  }
  if (input !== undefined) {
    const stdin = run.stdin as Bun.FileSink;
    // git stops reading when it is stopped; what it did not take is of no use then.
    Promise.resolve(stdin.write(input))
      .then(() => stdin.end())
      .catch(() => {});
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let over = false;
  for await (const chunk of run.stdout) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > most) {
      over = true;
      run.kill();
      break;
    }
  }
  const code = await run.exited;
  if (!over && run.signalCode !== null) throw new Error("Listing the folder's files took too long.");
  return { code, out: Buffer.concat(chunks), over };
}

/**
 * The host's environment for git, without what would have it read another repository or other settings than the
 * folder's own (`GIT_DIR`, `GIT_CONFIG_PARAMETERS` and the rest), without the locks it can do without, and without
 * fetching an object it lacks.
 */
export function gitEnv(): Record<string, string> {
  // An empty list of the transports allowed allows none, whatever the configuration says of one (`protocol.*.allow`).
  const env: Record<string, string> = { GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" };
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith("GIT_") && value !== undefined) env[name] = value;
  }
  return env;
}

/**
 * The files of a folder that is no repository, without `.git` and `node_modules`, at most `mostListedFiles`. A folder
 * at a time, so that the host goes on with other work between them.
 */
async function walk(folder: string): Promise<string[]> {
  const files: string[] = [];
  const folders = [""];
  const ends = performance.now() + listingMs;
  for (let at = 0; at < folders.length && files.length < mostListedFiles; at++) {
    if (performance.now() > ends) throw new Error("Listing the folder's files took too long.");
    const parent = folders[at]!;
    let entries: Dirent[];
    try {
      entries = await readdir(join(folder, parent), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = parent === "" ? entry.name : `${parent}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== ".git" && entry.name !== "node_modules") folders.push(path);
      } else if (files.push(path) >= mostListedFiles) break;
    }
  }
  return files;
}
