// Where a path really leads, and whether that is inside a folder: what the permissions judge a file by.
// A path is judged by the files it reaches and not by its text, so `..`, `~`, a link, a
// name in other letters' case and a name that is spelled in another way are all the same to it. Without pi-durable:
// host/engine.ts asks here.
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, readSync, realpathSync, type Stats, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The absolute path that a tool makes of the path its call names, in a thread that works in `cwd`: what pi-durable's
 * `read`, `write` and `edit` do with it before they touch a file. A `~` is the home folder, a `file://` address is
 * its path, a leading `@` is dropped, and a space of another kind is a plain one. If pi-durable ever reads a path
 * otherwise, the thread's environment (host/engine.ts) refuses what the call then reaches, which is not what was
 * judged here.
 */
export function toolPath(cwd: string, path: string): string {
  let named = path.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (named.startsWith("@")) named = named.slice(1);
  if (named === "~") named = homedir();
  else if (named.startsWith("~/")) named = join(homedir(), named.slice(2));
  else if (named.startsWith("file://")) {
    try {
      named = fileURLToPath(named);
    } catch {
      // Not an address of a file: a path like any other, as pi-durable takes it.
    }
  }
  return resolve(cwd, named);
}

/**
 * The absolute path that pi-durable's environment makes of a path before it opens it (`resolvePath` of its
 * `env/node.js`): a `~` is the home folder, a `file://` address is its path, and the rest is resolved in `cwd`. A
 * tool may have tried other spellings of the model's path first; what reaches the environment is judged as the
 * environment takes it.
 */
export function envPath(cwd: string, path: string): string {
  let named = path;
  if (named === "~") named = homedir();
  else if (named.startsWith("~/")) named = join(homedir(), named.slice(2));
  else if (named.startsWith("file://")) {
    try {
      named = fileURLToPath(named);
    } catch {
      // Not an address of a file: a path like any other, as pi-durable takes it.
    }
  }
  return resolve(cwd, named);
}

/** What `lstat` and `stat` say of a path, or nothing when nothing is there. Any other failure is thrown. */
function seen(look: typeof statSync, path: string): Stats | undefined {
  try {
    return look(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // Nothing of that name, or a part of the path is a file: neither is there.
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** A link is followed at most this often for one path, as the system does it. */
const mostLinks = 40;

/**
 * Where an absolute path really leads: the path with every link in it resolved. Of what is not there yet, the part
 * that is there is resolved and the rest is kept as written, which is where a write would create it. A link that
 * leads to nothing is followed too: a write through it creates what it names. Throws when the path cannot be
 * resolved, as for links that lead in a circle.
 */
export function realTarget(path: string, links = 0): string {
  let there = resolve(path);
  const rest: string[] = [];
  for (;;) {
    const found = seen(lstatSync, there);
    if (found?.isSymbolicLink() && !seen(statSync, there)) {
      // A link to nothing. It is followed by hand, and what it names is looked at in its place.
      if (links >= mostLinks) throw new Error(`Too many links: ${path}`);
      return realTarget(join(resolve(dirname(there), readlinkSync(there)), ...rest), links + 1);
    }
    if (found) return join(realpathSync(there), ...rest);
    const parent = dirname(there);
    if (parent === there) return join(there, ...rest);
    rest.unshift(basename(there));
    there = parent;
  }
}

/**
 * Whether a real path is the folder or below it. Told by the files and not by the names: one of the folders the path
 * is in is the same folder on the disk. So it holds where names are compared without their case, and for a name that
 * is written in another form of Unicode. A folder that is not there holds nothing.
 */
export function within(real: string, folder: string): boolean {
  const root = seen(statSync, folder);
  if (!root?.isDirectory()) return false;
  for (let there = real; ; there = dirname(there)) {
    const found = seen(statSync, there);
    if (found && found.dev === root.dev && found.ino === root.ino) return true;
    if (dirname(there) === there) return false;
  }
}

/** Device/inode keys of every file currently in slk's data folder `home`. */
export function dataInodes(home: string): Set<string> {
  const keys = new Set<string>();
  const root = seen(statSync, home);
  if (!root?.isDirectory()) return keys;
  for (const name of new Bun.Glob("**").scanSync({ cwd: home, dot: true, onlyFiles: true })) {
    const data = seen(statSync, join(home, name));
    if (data) keys.add(`${data.dev}:${data.ino}`);
  }
  return keys;
}

/** Whether an open file's stat matches any file inside slk's data folder `home`. */
export function isDataStat(file: { dev: number; ino: number }, home: string): boolean {
  return dataInodes(home).has(`${file.dev}:${file.ino}`);
}

/**
 * Whether a real path is slk's own data: in the data folder, or a file that is one of the data folder's files under
 * another name (a hard link), which no folder it is in gives away. A file with one name only is looked up no further.
 */
export function isDataFile(real: string, home: string): boolean {
  if (within(real, home)) return true;
  const file = seen(statSync, real);
  if (!file?.isFile() || file.nlink < 2) return false;
  return isDataStat(file, home);
}

/**
 * POSIX-slash prefix of `home` inside `folder` (e.g. `"..data/"`), or `""` when `home` is not strictly inside
 * `folder`. Shared by completion and folder-change listing so both handle edge names like `..data` identically.
 */
export function dataFolderPrefix(folder: string, home: string): string {
  const rel = relative(realpathSync(folder), realpathSync(home));
  const outside = rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  return outside ? "" : `${rel.split(sep).join("/")}/`;
}

/** Reads up to `limit` bytes from an already-open file descriptor into a fresh Buffer. */
export function readFd(fd: number, limit: number): Buffer {
  const bytes = Buffer.alloc(limit);
  let read = 0;
  for (let got = 1; got > 0 && read < bytes.length; read += got) {
    got = readSync(fd, bytes, read, bytes.length - read, null);
  }
  return bytes.subarray(0, read);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Whether bytes are not valid UTF-8 text (contain a NUL byte or invalid UTF-8 sequences). */
export function isBinary(bytes: Buffer): boolean {
  if (bytes.includes(0)) return true;
  try {
    utf8.decode(bytes);
    return false;
  } catch {
    return true;
  }
}

/** A JSON value as a text that is the same for the same value, whatever order its fields were written in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "null";
  // Without the fields that have no value: pi-durable drops them before a call runs.
  const fields = Object.entries(value)
    .filter(([, field]) => field !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${fields.map(([name, field]) => `${JSON.stringify(name)}:${canonical(field)}`).join(",")}}`;
}

/**
 * What an approval is bound to: a tool, and the arguments its call runs with. Another tool, or any other argument,
 * is another key.
 */
export const callKey = (tool: string, args: unknown) =>
  createHash("sha256")
    .update(canonical([tool, args]))
    .digest("hex");
