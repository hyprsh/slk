// What changed: of a reply, the files its `write` and `edit` calls changed, which their results say (`details`); of a
// thread's folder, what it holds that its last commit does not, which the Changes tab shows. git is used to list and to
// read what it keeps, never to compare: `git diff` and `git status` can run programs
// that the repository's configuration and `.gitattributes` name, which the agent writes without asking. The files are
// read here, and compared by slk. Without pi-durable: host/engine.ts asks here.
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { diffLines } from "diff";
import { mostLines, patchOf } from "./change.ts";
import type { ChangedFile, FileChange, FileDiff, FileStatus, FolderChanges, Hidden, WriteDetails } from "./contract.ts";
import { dataFolderPrefix, dataInodes, isBinary, readFd, realTarget, toolPath, within } from "./gate.ts";
import { git } from "./references.ts";
import { type Watched, watchOf } from "./watch.ts";

/** The changed files a list holds at most; `more` says that there are more. */
const mostFiles = 1000;
/** A file larger than this, before or after, is not compared: its change is a summary. */
const mostFileBytes = 1_000_000;
/** A file larger than this is not read to learn whether it changed: a change of its size or its time is one. */
const mostHashed = 64_000_000;
/** How long a list may take, in milliseconds: listing past it fails, and the files not counted by then have no counts. */
const listingMs = 2000;
/** The paths a list looks at at most, and what git may write of them, as references.ts bounds it: 200,000 of 1 KB. */
const mostPaths = 200_000;
const mostListed = mostPaths * 1024;
/** The bytes of files, of the last commit and as they are, that a list reads at most to count their lines. */
const mostCounted = 32_000_000;

/**
 * The name of a file that a call of a thread that works in `folder` changed, by the real path that the call's `path`
 * leads to: from the folder when it is in it, absolute when not. So two spellings of one path are one file.
 */
export function fileOf(folder: string, path: string): string {
  const real = realTarget(toolPath(folder, path));
  return within(real, folder) ? relative(folder, real).split(sep).join("/") : real;
}

/** Where the first place of a patch begins: its first line that begins with `@@ `, after the lines that name a file. */
const hunks = (patch: string) => patch.search(/^@@ /m);

/** The lines a patch adds and removes: those after its first `@@` that begin with `+` and `-`. */
export function counted(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  const start = hunks(patch);
  if (start < 0) return { added, removed };
  for (const line of patch.slice(start).split("\n")) {
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

/** The lines of a text: a last line without a line break counts. */
function lineCount(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/**
 * What a `write` of `content` changed, from what its environment found in the file as it wrote it (`change`, as
 * host/change.ts works it out for a card). A new file is all added lines, counted whatever their number.
 */
export function writeDetails(file: string, change: FileChange, content: string): WriteDetails {
  const created = !change.exists;
  const shown = change.hidden === "" && change.problem === "";
  const counts = shown
    ? counted(change.patch)
    : created && change.hidden !== "binary" && change.problem === ""
      ? { added: lineCount(content), removed: 0 }
      : { added: null, removed: null };
  return {
    file,
    created,
    added: counts.added,
    removed: counts.removed,
    patch: shown ? change.patch : "",
    hidden: change.hidden,
  };
}

/**
 * A change of a thread's own, as its call's result says it: what the folder's changes are without git. Its `patch` is
 * there only when it was asked for its file.
 */
export type OwnChange = {
  file: string;
  created: boolean;
  added: number | null;
  removed: number | null;
  patch: string;
  hidden: Hidden;
};

/** The whole of a text as one place of a patch: all added, or all removed. */
function whole(text: string, sign: "+" | "-"): string {
  if (text === "") return "";
  const lines = text.split("\n");
  const ends = lines.at(-1) === "";
  if (ends) lines.pop();
  const range = sign === "+" ? `-0,0 +1,${lines.length}` : `-1,${lines.length} +0,0`;
  return `@@ ${range} @@\n${lines.map((line) => sign + line).join("\n")}\n${ends ? "" : "\\ No newline at end of file\n"}`;
}

/**
 * How a file changed from `before` to `after` (nothing: there was none, or there is none now): the lines added and
 * removed, and, with `patch`, the change in the unified format without the lines that name the file. Not compared:
 * a side over `mostFileBytes` (`large`), a binary one (`binary`), or a change of more than `mostLines` lines between
 * two versions (`large`), which bounds the comparison to about 50 ms.
 */
function compare(
  before: Buffer | undefined,
  after: Buffer | undefined,
  patch: boolean,
): { added: number | null; removed: number | null; hidden: Hidden; patch: string } {
  if ((before?.length ?? 0) > mostFileBytes || (after?.length ?? 0) > mostFileBytes) {
    return { added: null, removed: null, hidden: "large", patch: "" };
  }
  if ((before && isBinary(before)) || (after && isBinary(after))) {
    return { added: null, removed: null, hidden: "binary", patch: "" };
  }
  const old = before?.toString("utf8") ?? "";
  const now = after?.toString("utf8") ?? "";
  if (before === undefined || after === undefined) {
    const sign = before === undefined ? "+" : "-";
    const lines = lineCount(sign === "+" ? now : old);
    return {
      added: sign === "+" ? lines : 0,
      removed: sign === "-" ? lines : 0,
      hidden: "",
      patch: patch ? whole(sign === "+" ? now : old, sign) : "",
    };
  }
  if (patch) {
    const made = patchOf(old, now, mostLines);
    if (made === undefined) return { added: null, removed: null, hidden: "large", patch: "" };
    const { added, removed } = counted(made);
    return { added, removed, hidden: "", patch: made.includes("@@") ? made : "" };
  }
  const parts = diffLines(old, now, { maxEditLength: mostLines });
  if (parts === undefined) return { added: null, removed: null, hidden: "large", patch: "" };
  let added = 0;
  let removed = 0;
  for (const part of parts) {
    if (part.added) added += part.count ?? 0;
    else if (part.removed) removed += part.count ?? 0;
  }
  return { added, removed, hidden: "", patch: "" };
}

/** Lets the host do other work between files: a list reads and compares many. */
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A file of the last commit: its object, its mode and its size. */
type Kept = { oid: string; mode: string; size: number };
/** A file of git's index, as `ls-files --debug` says it: its object, and what the file was like when it was taken in. */
type Indexed = { oid: string; mode: string; ctime: bigint; mtime: bigint; ino: number; size: number };
/** A changed file of a folder, as the list finds it: what the last commit has of it, and what is there now. */
type Found = { path: string; status: FileStatus; kept: Kept | undefined; size: number };

/**
 * What a folder of git's is: its branch, the changed files, sorted, what reads them, and which commit and index they were
 * found by.
 */
type Scan = { branch: string | null; files: Found[]; more: boolean; read: Reader; state: string };

/**
 * Reads a file of the folder as it is now: its size, its bytes (a link's target), and its mode as git writes it; or
 * nothing when it is not there to read.
 */
type Reader = (path: string, most: number) => { size: number; bytes: Buffer | undefined; mode: string } | undefined;

/** The mode git gives what `lstat` found: a link, an executable file, a file. */
const modeOf = (found: { mode: number | bigint; isSymbolicLink(): boolean }) =>
  found.isSymbolicLink() ? "120000" : (BigInt(found.mode) & 0o100n) !== 0n ? "100755" : "100644";

/**
 * A reader of a folder's files that never leaves the folder: not through a link in a file's place, nor through a
 * folder of its path that has become a link (git lists the paths it had), and never a file of slk's data folder `home`,
 * also by another name (a hard link), as the permissions judge one. A link is read as git keeps it: its
 * target, as text. A file over `most` bytes is not read: its size alone.
 */
function readerOf(folder: string, home: string): Reader {
  let data: Set<string> | undefined;
  const isData = (found: { dev: number; ino: number }) => (data ??= dataInodes(home)).has(`${found.dev}:${found.ino}`);
  // Looked at right before each file is opened, not once for a folder: a list waits for git between its reads. What
  // another process changes between the look and the open is a known TOCTOU limit.
  const inside = (path: string) => {
    const parent = dirname(path);
    // The folder itself too: it may have been made a link while git listed it.
    const there = parent === "." ? folder : join(folder, parent);
    try {
      return realpathSync(there) === there;
    } catch {
      return false;
    }
  };
  return (path, most) => {
    if (!inside(path)) return undefined;
    const full = join(folder, path);
    const found = lstatAt(full);
    if (found?.isSymbolicLink()) {
      const target = Buffer.from(readlinkSync(full));
      return { size: target.length, bytes: target, mode: "120000" };
    }
    if (!found?.isFile()) return undefined;
    let file: number;
    try {
      file = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
      return undefined;
    }
    try {
      const opened = fstatSync(file);
      if (!opened.isFile() || (opened.nlink > 1 && isData(opened))) return undefined;
      const mode = modeOf(opened);
      if (opened.size > most) return { size: opened.size, bytes: undefined, mode };
      return { size: opened.size, bytes: readFd(file, opened.size), mode };
    } finally {
      closeSync(file);
    }
  };
}

/** The object id that git gives bytes as a file: SHA-1, or SHA-256 in a repository of those (a longer id). */
function objectId(bytes: Buffer, like: string): string {
  const hash = new Bun.CryptoHasher(like.length === 64 ? "sha256" : "sha1");
  hash.update(`blob ${bytes.length}\0`);
  hash.update(bytes);
  return hash.digest("hex");
}

/** The texts of a list git wrote with `-z`. Without the last, which is after the last one's end. */
function paths(out: Buffer): string[] {
  const all = out.toString("utf8").split("\0");
  all.pop();
  return all;
}

/** The output of a git command that must have worked once the folder is known to be a repository's. */
function listed(run: Awaited<ReturnType<typeof git>>): Buffer {
  if (run?.over) throw new Error("The folder has too many files to list its changes.");
  if (!run || run.code !== 0) throw new Error("The folder's changes cannot be listed: git failed.");
  return run.out;
}

/**
 * The changed files of a folder that is in a repository of git's, from its last commit to what it holds now, by
 * path from the folder, sorted; nothing when it is in none. Of its own files only: those of a folder of it, not of
 * the folders above it. Added: what is not in the last commit, and not ignored. Deleted: what is not there now.
 * Changed: what holds other bytes than the last commit has. git's index says which files are as it took them in, by
 * their size, times and inode, as git itself decides it; the others are read and their object id computed here,
 * without git's filters. So a file that a filter or a line-ending setting of git's would make the same is changed.
 * A data folder of slk's in the folder is left out. Changed: also what changed its kind (a link, an executable file).
 * A request for a folder that is being scanned waits for that scan and gets its result: one scan of a folder at a time.
 */
function scan(folder: string, home: string): Promise<Scan | undefined> {
  let scanning = scans.get(folder);
  if (!scanning) {
    scanning = scanAnew(folder, home, performance.now() + listingMs).finally(() => scans.delete(folder));
    scans.set(folder, scanning);
  }
  return scanning;
}

/** The scans under way, by folder. */
const scans = new Map<string, Promise<Scan | undefined>>();

/** The files of a folder that are scanned next, together: those asked for while the scan before is under way. */
type Batch = { paths: Set<string>; begun: boolean; scan: Promise<Scan | undefined> };
/** The newest batch of each folder. */
const batches = new Map<string, Batch>();
/** The files of a batch at most, and the characters of a path in one: the system bounds git's arguments to 1 MB. */
const mostBatched = 100;
const mostNamed = 1024;

/**
 * Scans one file of the folder, which costs the same however many files the folder has. Files asked for at once, as a
 * tab with many open does, share their scans.
 */
function scanFile(folder: string, home: string, path: string): Promise<Scan | undefined> {
  const last = batches.get(folder);
  if (last && !last.begun && last.paths.size < mostBatched) {
    last.paths.add(path);
    return last.scan;
  }
  const paths = new Set([path]);
  const begin = () => {
    batch.begun = true;
    return scanAnew(folder, home, performance.now() + listingMs, paths);
  };
  const batch: Batch = {
    paths,
    begun: false,
    scan: (last?.scan ?? Promise.resolve()).then(begin, begin).finally(() => {
      if (batches.get(folder) === batch) batches.delete(folder);
    }),
  };
  batches.set(folder, batch);
  return batch.scan;
}

/** Scans the folder, or with `only` those paths of it, and with `below` also what is under them. */
async function scanAnew(
  folder: string,
  home: string,
  ends: number,
  only?: ReadonlySet<string>,
  below = false,
): Promise<Scan | undefined> {
  const at = only ? ["--", ...only] : [];
  const [where, ref, head, tree, index, others] = await Promise.all([
    git(folder, ["rev-parse", "--is-inside-work-tree", "--git-path", "index"], 64 * 1024),
    git(folder, ["symbolic-ref", "--quiet", "HEAD"], 64 * 1024),
    git(folder, ["rev-parse", "--quiet", "--verify", "HEAD^{commit}"], 64 * 1024),
    // Without `-l`: avoids opening every blob header in `.git/objects` (10x+ faster on large repos); sizes of the
    // handful of candidate changed files are fetched in one `cat-file --batch-check` below.
    git(folder, ["ls-tree", "-r", "-z", "HEAD", ...at], mostListed),
    git(folder, ["ls-files", "-s", "--debug", "-z", ...at], mostListed),
    // With `.git`, which it never lists: git forgets what it keeps outside the folder that all the paths share, and
    // then takes another repository's folder for one of this one's, or the other way round.
    git(folder, ["ls-files", "-z", "--others", "--exclude-standard", ...at, ...(only ? [".git"] : [])], mostListed),
  ]);
  if (!where || where.over || where.code !== 0) return undefined;
  const [inside, indexPath] = where.out.toString("utf8").split("\n");
  if (inside !== "true" || !indexPath) return undefined;
  let slice = performance.now();
  const breathe = async () => {
    if (performance.now() - slice <= 10) return;
    await pause();
    slice = performance.now();
  };
  const full = ref?.code === 0 ? ref.out.toString("utf8").trim() : undefined;
  const kept = new Map<string, Kept>();
  if (head?.code !== 0) {
    // Without a last commit, everything is added: a branch that has none yet, as in a repository just made. A HEAD
    // that names a commit git cannot read is no such branch.
    const named = full !== undefined && (await git(folder, ["rev-parse", "--quiet", "--verify", full], 64 * 1024));
    if (!named || named.code !== 1) throw new Error("The folder's changes cannot be listed: git failed.");
  } else {
    if (tree?.over) throw new Error("The folder has too many files to list its changes.");
    if (!tree || tree.code !== 0) throw new Error("The folder's changes cannot be listed: git failed.");
    for (const line of paths(tree.out)) {
      await breathe();
      const found = /^(\d{6}) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(line);
      // Not a folder of another repository (a submodule): its files are its own.
      if (!found || found[2] !== "blob") continue;
      kept.set(found[4]!, { oid: found[3]!, mode: found[1]!, size: -1 });
    }
  }
  const indexed = new Map<string, Indexed>();
  // A file in conflict has its stages, and none of them is what is there: it is read.
  const conflicted: string[] = [];
  const entry =
    /(\d{6}) ([0-9a-f]+) (\d)\t([^\0]*)\0 {2}ctime: (\d+):(\d+)\n {2}mtime: (\d+):(\d+)\n {2}dev: \d+\tino: (\d+)\n {2}uid: \d+\tgid: \d+\n {2}size: (\d+)\tflags: [0-9a-f]+\n/g;
  for (const found of listed(index).toString("utf8").matchAll(entry)) {
    await breathe();
    if (found[1] === "160000") continue;
    if (found[3] !== "0") {
      conflicted.push(found[4]!);
      continue;
    }
    const time = (seconds: string, nanoseconds: string) => BigInt(seconds) * 1_000_000_000n + BigInt(nanoseconds);
    indexed.set(found[4]!, {
      oid: found[2]!,
      mode: found[1]!,
      ctime: time(found[5]!, found[6]!),
      mtime: time(found[7]!, found[8]!),
      ino: Number(found[9]),
      size: Number(found[10]),
    });
  }
  // A file changed in the same moment as the index was written can look as git took it in: git reads it, and so does
  // this (git's "racily clean").
  const indexFile = statSync(resolve(folder, indexPath), { bigint: true, throwIfNoEntry: false });
  const written = indexFile?.mtimeNs ?? 0n;
  const state = `${head?.out.toString("utf8")} ${written} ${indexFile?.ino} ${indexFile?.size}`;
  const untracked = paths(listed(others));
  const data = dataFolderPrefix(folder, home);
  const read = readerOf(folder, home);
  const all = [...new Set([...kept.keys(), ...indexed.keys(), ...conflicted, ...untracked])];
  if (all.length > mostPaths) throw new Error("The folder has too many files to list its changes.");
  all.sort();
  const files: Found[] = [];
  let more = false;
  // Process candidate changes in bounded chunks so bulk modifications/deletions stop right at `mostFiles` without
  // feeding tens of thousands of OIDs into `cat-file --batch-check`.
  const batchLimit = mostFiles + 1;
  type Candidate = { path: string; before: Kept | undefined; stat: BigIntStats | undefined };
  let batch: Candidate[] = [];
  for (let i = 0; i <= all.length; i++) {
    const flush = i === all.length || batch.length >= batchLimit;
    if (!flush) {
      const path = all[i]!;
      // A path that is a folder now has git list what is in it.
      if (only && !below && !only.has(path)) continue;
      if (performance.now() > ends) throw new Error("Listing the folder's changes took too long.");
      await breathe();
      // A path that is not UTF-8 cannot be opened by the name it was given here.
      if ((data && (path.startsWith(data) || `${path}/` === data)) || path.includes("\uFFFD")) continue;
      const before = kept.get(path);
      const taken = indexed.get(path);
      const stat = lstatAt(join(folder, path));
      const unchanged =
        before && taken && before.oid === taken.oid && before.mode === taken.mode && same(taken, stat, written);
      if (unchanged) continue;
      batch.push({ path, before, stat });
      continue;
    }
    if (batch.length === 0) continue;
    const needSize = new Set<string>();
    for (const candidate of batch) {
      if (candidate.before && candidate.before.size < 0) needSize.add(candidate.before.oid);
    }
    if (needSize.size > 0) {
      if (performance.now() > ends) throw new Error("Listing the folder's changes took too long.");
      const sizes = await objectSizes(folder, [...needSize]);
      for (const candidate of batch) {
        if (candidate.before && candidate.before.size < 0)
          candidate.before.size = sizes.get(candidate.before.oid) ?? -1;
      }
    }
    for (const { path, before, stat } of batch) {
      if (performance.now() > ends) throw new Error("Listing the folder's changes took too long.");
      await breathe();
      // Read to be compared only when its size is the last commit's: otherwise it changed.
      const now = read(path, before && Number(stat?.size) === before.size ? mostHashed : 0);
      let status: FileStatus;
      if (!now) {
        if (!before) continue;
        status = "deleted";
      } else if (!before) status = "added";
      // The same bytes and the same kind: a link, an executable file, a file.
      else if (now.bytes && objectId(now.bytes, before.oid) === before.oid && now.mode === before.mode) continue;
      else status = "modified";
      if (files.length === mostFiles) {
        more = true;
        break;
      }
      files.push({ path, status, kept: before, size: now?.size ?? before?.size ?? 0 });
    }
    batch = [];
    if (more) break;
    if (i < all.length) i -= 1;
  }
  const branch = full?.startsWith("refs/heads/") ? full.slice("refs/heads/".length) : null;
  return { branch, files, more, read, state };
}

/** What `lstat` says of a path, in nanoseconds, or nothing, also when a file stands where a folder of it was. */
function lstatAt(path: string): BigIntStats | undefined {
  try {
    return lstatSync(path, { bigint: true, throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

/** Whether a file is as the index took it in, as git decides it: its size, times and inode, not since the index. */
function same(taken: Indexed, now: BigIntStats | undefined, written: bigint): boolean {
  return (
    now !== undefined &&
    // git keeps the low 32 bits of a size and an inode.
    taken.size === Number(now.size % 4_294_967_296n) &&
    taken.ino === Number(now.ino % 4_294_967_296n) &&
    taken.mtime === now.mtimeNs &&
    taken.ctime === now.ctimeNs &&
    taken.mode === modeOf(now) &&
    now.mtimeNs < written
  );
}

/** Sizes of git blob objects by id via `cat-file --batch-check`, without fetching missing partial-clone objects. */
async function objectSizes(folder: string, ids: readonly string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  if (ids.length === 0) return sizes;
  const run = await git(folder, ["cat-file", "--batch-check"], ids.length * 100, `${ids.join("\n")}\n`);
  if (!run || run.over || run.code !== 0) throw new Error("The folder's changes cannot be listed: git failed.");
  for (const line of run.out.toString("utf8").split("\n")) {
    if (!line) continue;
    const [id, type, raw] = line.split(" ");
    if (!id || type === "missing" || raw === undefined) continue;
    const size = Number(raw);
    if (Number.isSafeInteger(size)) sizes.set(id, size);
  }
  return sizes;
}

/** The bytes of objects of the repository, by id, as git keeps them: `cat-file --batch`, which runs no filter. */
async function objects(folder: string, ids: readonly string[]): Promise<Map<string, Buffer>> {
  const found = new Map<string, Buffer>();
  if (ids.length === 0) return found;
  const run = await git(folder, ["cat-file", "--batch"], mostCounted + ids.length * 100, `${ids.join("\n")}\n`);
  if (!run || run.over || run.code !== 0) throw new Error("The folder's changes cannot be listed: git failed.");
  const out = run.out;
  let at = 0;
  while (at < out.length) {
    const end = out.indexOf(10, at);
    if (end < 0) break;
    const [id, type, size] = out.subarray(at, end).toString("utf8").split(" ");
    at = end + 1;
    if (type === undefined || type === "missing" || size === undefined) continue;
    found.set(id!, out.subarray(at, at + Number(size)));
    at += Number(size) + 1;
  }
  return found;
}

/** The folder of a thread, when it is not in slk's data folder: nothing of that is listed. */
function realFolder(folder: string, home: string): string | undefined {
  const real = realpathSync(folder);
  return within(real, home) ? undefined : real;
}

/**
 * The changes of a thread's folder, for the Changes tab: in a repository of git's, what the folder holds that its
 * last commit does not, with the branch; in no repository, the thread's own writes and edits of files in the folder,
 * `own()`. At most `mostFiles`, sorted by path, each with the lines added and removed when they were counted in time.
 */
export async function folderChanges(
  folder: string,
  home: string,
  own: (path?: string) => Promise<OwnChange[]>,
): Promise<FolderChanges> {
  const real = realFolder(folder, home);
  if (real === undefined) return { git: false, branch: null, files: [], more: false };
  const watched = watchOf(real);
  const ends = performance.now() + listingMs;
  const list = await (watched ? listWatched(watched, real, home) : listOf(real, await scan(real, home), ends));
  return list ? list.changes : ownChanges(real, await own());
}

/** A list of a folder's changes, and which commit and index it was made by. */
type List = { changes: FolderChanges; state: string };
/** The list of a watched folder: when it was made, and when the last one was that looked everywhere. */
type KeptList = List & { at: number; whole: number };
/** How long a list is given again while nothing changed, as to a second client that was told of the same change. */
const sameMs = 1000;
/** How long after a list that looked everywhere the next ones may look only where something changed. */
const partialMs = 10_000;

/** The last list of each watched folder, which goes with its watch. */
const lists = new WeakMap<Watched, KeptList>();
/** The newest listing of each watched folder that is under way or waits for the one before it. */
const listings = new WeakMap<Watched, { begun: boolean; list: Promise<List | undefined> }>();

/**
 * The list of a folder that is watched. Asked for after something changed, it looks only there, and the rest is as it
 * was listed before; asked for when nothing did, as by a tab that opens, it looks everywhere. It also does so every
 * `partialMs` while something always changes, and once that ends, so that a change that the system did not tell of is not
 * missed for long. Clients that ask at once share a listing, but not one that had begun before the last change.
 */
function listWatched(watched: Watched, folder: string, home: string): Promise<List | undefined> {
  const last = listings.get(watched);
  if (last && (!last.begun || watched.paths?.size === 0)) return last.list;
  const begin = () => {
    listing.begun = true;
    return relist(watched, folder, home);
  };
  const listing = {
    begun: false,
    list: (last?.list ?? Promise.resolve()).then(begin, begin).finally(() => {
      if (listings.get(watched) === listing) listings.delete(watched);
    }),
  };
  listings.set(watched, listing);
  return listing.list;
}

async function relist(watched: Watched, folder: string, home: string): Promise<List | undefined> {
  const { paths } = watched;
  const before = lists.get(watched);
  const at = performance.now();
  if (before && paths?.size === 0 && at - before.at < sameMs) return before;
  const ends = at + listingMs;
  // What changes from here on is for the next list. A list that fails leaves none to go on from.
  watched.paths = new Set();
  lists.delete(watched);
  if (before && !before.changes.more && paths && paths.size > 0 && at - before.whole < partialMs) {
    const part = await listOf(folder, await scanAnew(folder, home, ends, paths, true), ends);
    // Of another commit or index, the files that did not change may be listed otherwise too.
    if (part && part.state === before.state && !part.changes.more) {
      const parts = [...paths];
      const same = before.changes.files.filter(
        (file) => !parts.some((path) => file.path === path || file.path.startsWith(`${path}/`)),
      );
      const files = [...same, ...part.changes.files].sort((a, b) => (a.path < b.path ? -1 : 1));
      if (files.length <= mostFiles) {
        const list = { changes: { ...part.changes, files }, state: part.state, at, whole: before.whole };
        lists.set(watched, list);
        watched.tellLater();
        return list;
      }
    }
  }
  // Anew: a scan that is under way may be from before what changed, and this list is kept.
  const whole = performance.now();
  const list = await listOf(folder, await scanAnew(folder, home, whole + listingMs), whole + listingMs);
  if (list) lists.set(watched, { ...list, at: whole, whole });
  return list;
}

/** The list of what a scan of a folder found, with the lines counted that can be by `ends`; nothing without git. */
async function listOf(folder: string, found: Scan | undefined, ends: number): Promise<List | undefined> {
  if (!found) return undefined;
  // The last commit's side of each file that is counted, within what is read at most.
  let budget = mostCounted;
  const wanted: string[] = [];
  for (const file of found.files) {
    if (!file.kept || file.kept.size < 0 || file.kept.size > mostFileBytes || file.kept.size > budget) continue;
    budget -= file.kept.size;
    wanted.push(file.kept.oid);
  }
  // Out of time: nothing more is asked of git, and nothing is counted.
  const kept = await objects(folder, performance.now() < ends ? wanted : []);
  const files: ChangedFile[] = [];
  let slice = performance.now();
  for (const file of found.files) {
    if (performance.now() - slice > 10) {
      await pause();
      slice = performance.now();
    }
    const listed = { path: file.path, status: file.status, size: file.size };
    const before = file.kept ? kept.get(file.kept.oid) : undefined;
    const large = file.size > mostFileBytes || (file.kept?.size ?? 0) > mostFileBytes;
    if (large) {
      files.push({ ...listed, added: null, removed: null, hidden: "large" });
      continue;
    }
    // Not counted: out of time, or of what is read, or changed again since it was found.
    const deleted = file.status === "deleted";
    const counts = performance.now() < ends && (deleted || file.size <= budget) && !(file.kept && !before);
    // At most what is left of the budget, whatever its size was when it was found.
    const now = !counts || deleted ? undefined : found.read(file.path, Math.min(mostFileBytes, budget));
    budget -= now?.bytes?.length ?? 0;
    if (!counts || (!deleted && !now?.bytes)) {
      files.push({ ...listed, added: null, removed: null, hidden: "" });
      continue;
    }
    const { added, removed, hidden } = compare(before, now?.bytes, false);
    files.push({ ...listed, added, removed, hidden });
  }
  return { changes: { git: true, branch: found.branch, files, more: found.more }, state: found.state };
}

/** The change of one file that `folderChanges` lists, whole: what the tab shows when the file is opened. */
export async function folderFile(
  folder: string,
  home: string,
  path: string,
  own: (path?: string) => Promise<OwnChange[]>,
): Promise<FileDiff> {
  const real = realFolder(folder, home);
  const notListed = new Error("This file has no change in the thread's folder.");
  if (real === undefined) throw notListed;
  // Only a path as the list writes one: git would follow `..` out of the folder, and cannot be given a NUL.
  if (path.includes("\0") || path.split("/").some((part) => part === "" || part === "." || part === ".."))
    throw notListed;
  // git on a Mac composes the characters of a path it is given, so one that is not composed is looked for among all.
  const named = path.length <= mostNamed && path === path.normalize("NFC");
  const found = await (named ? scanFile(real, home, path) : scan(real, home));
  if (!found) return ownFile(real, path, await own(path));
  const file = found.files.find((one) => one.path === path);
  if (!file) throw notListed;
  const listed = { path, status: file.status, size: file.size };
  if (file.size > mostFileBytes || (file.kept?.size ?? 0) > mostFileBytes) {
    return { ...listed, patch: "", hidden: "large" };
  }
  const before = file.kept ? (await objects(real, [file.kept.oid])).get(file.kept.oid) : undefined;
  const now = file.status === "deleted" ? undefined : found.read(path, mostFileBytes);
  if ((file.kept && !before) || (file.status !== "deleted" && !now?.bytes)) {
    throw new Error("This file's change cannot be read.");
  }
  const { patch, hidden } = compare(before, now?.bytes, true);
  return { ...listed, patch, hidden };
}

/** A thread's own changes of files in its folder, by file: the order they were made in. */
function byFile(changes: readonly OwnChange[]): Map<string, OwnChange[]> {
  const files = new Map<string, OwnChange[]>();
  for (const change of changes) {
    if (isAbsolute(change.file)) continue;
    const list = files.get(change.file) ?? [];
    list.push(change);
    files.set(change.file, list);
  }
  return files;
}

/** The size of a file of the folder now; 0 when it is not there. */
const sizeAt = (folder: string, path: string) => Number(lstatAt(join(folder, path))?.size ?? 0n);

/** Without git: the files the thread's own writes and edits changed in its folder, with their lines in all. */
function ownChanges(folder: string, changes: readonly OwnChange[]): FolderChanges {
  const files: ChangedFile[] = [];
  const all = [...byFile(changes)].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [path, made] of all.slice(0, mostFiles)) {
    let added: number | null = 0;
    let removed: number | null = 0;
    let hidden: Hidden = "";
    for (const change of made) {
      added = added === null || change.added === null ? null : added + change.added;
      removed = removed === null || change.removed === null ? null : removed + change.removed;
      if (change.hidden !== "") hidden = change.hidden;
    }
    const status: FileStatus = made[0]!.created ? "added" : "modified";
    files.push({ path, status, added, removed, hidden, size: sizeAt(folder, path) });
  }
  return { git: false, branch: null, files, more: all.length > files.length };
}

/**
 * Without git: the changes of one file that the thread made, one after the other, each as its call's result has it.
 * Their places are each of the file as it was then.
 */
function ownFile(folder: string, path: string, changes: readonly OwnChange[]): FileDiff {
  const made = byFile(changes).get(path);
  if (!made) throw new Error("This file has no change in the thread's folder.");
  const listed = {
    path,
    status: made[0]!.created ? ("added" as const) : ("modified" as const),
    size: sizeAt(folder, path),
  };
  const hidden = made.find((change) => change.hidden !== "")?.hidden;
  if (hidden) return { ...listed, patch: "", hidden };
  let patch = "";
  for (const change of made) {
    const start = hunks(change.patch);
    if (start >= 0) patch += change.patch.slice(start);
    if (Buffer.byteLength(patch) > mostFileBytes) return { ...listed, patch: "", hidden: "large" };
  }
  return { ...listed, patch, hidden: "" };
}

/** The branch of a thread's folder: nothing when the folder is in no repository of git's, or on no branch. */
export async function branchOf(folder: string): Promise<string | null> {
  const run = await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"], 64 * 1024);
  return run && !run.over && run.code === 0 ? run.out.toString("utf8").trim() : null;
}
