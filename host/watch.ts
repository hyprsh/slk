// Watches the folders of the threads that clients have open, so that what changes in one outside of slk is shown as it
// happens, and so that a list of its changes (host/changes.ts) looks only where something changed. What the system
// tells is a hint and never an answer: it says where to look, and that a client should ask.
import { type FSWatcher, watch } from "node:fs";
import { homedir } from "node:os";
import { dataFolderPrefix, within } from "./gate.ts";

/** How long after the first change the folder's clients are told, and how long they are left alone after that. */
const gatherMs = 50;
const restMs = 500;
/** How long a folder that no client has open stays watched: as another of its threads is opened. */
const lingerMs = 5000;
/** How long a folder is quiet before its clients are told once more, when the last list looked only at some paths. */
const quietMs = 3000;
/** The changed paths that are kept by name at most, and their length: they are arguments of git's. */
const mostPaths = 100;
const longest = 1024;

export type Watched = {
  /** Another one after each change, and no other watch's: what was read of the folder is as it was while it is the same. */
  version: number;
  /** The paths that changed since they were last taken, each with all that is under it; `undefined`: any may have. */
  paths: Set<string> | undefined;
  /** Tells the clients soon, once for all that changes until then. */
  tell(): void;
  /** Tells the clients once more when the folder has been quiet, unless this is called again before. */
  tellLater(): void;
};

type Entry = Watched & { users: number; watcher: FSWatcher; end: ReturnType<typeof setTimeout> | undefined };

const entries = new Map<string, Entry>();
let versions = 0;

/** The watch of a folder, by its real path: nothing when no client has a thread of it open. */
export const watchOf = (folder: string): Watched | undefined => entries.get(folder);

/** What of `.git` says that the last commit, the branch, the index or the ignored files are others now. */
const gitState = /^\.git(\/(HEAD|index|packed-refs|refs\/.*|info\/exclude))?$/;

/**
 * Watches a folder, given by its real path, until what it returns is called: `changed` is called after something in it
 * changed. A folder that holds the home folder is not watched, where programs write all the time.
 */
export function watchFolder(folder: string, home: string, changed: () => void): () => void {
  let entry = entries.get(folder);
  if (!entry) {
    if (within(homedir(), folder)) return () => {};
    const started = begin(folder, home, changed);
    if (!started) return () => {};
    entries.set(folder, (entry = started));
    unsettled(entry);
  }
  const used = entry;
  used.users += 1;
  clearTimeout(used.end);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    used.users -= 1;
    // Not another watch of the folder, which began after this one failed.
    const stop = () => entries.get(folder) === used && stopWatching(folder);
    if (used.users === 0) used.end = setTimeout(stop, lingerMs).unref();
  };
}

/** Ends the watch of a folder, whoever uses it. */
export function stopWatching(folder: string) {
  entries.get(folder)?.watcher.close();
  entries.delete(folder);
  unsettled();
}

/**
 * After a watch ended, or `begun` did, which loses what the system has not told of the others yet: anything in them may
 * have changed.
 */
function unsettled(begun?: Entry) {
  setTimeout(() => {
    for (const entry of entries.values()) {
      if (entry === begun) continue;
      entry.version = ++versions;
      entry.paths = undefined;
      entry.tell();
    }
  }, gatherMs).unref();
}

function begin(folder: string, home: string, changed: () => void): Entry | undefined {
  const data = dataFolderPrefix(folder, home);
  let telling: ReturnType<typeof setTimeout> | undefined;
  let told = Number.NEGATIVE_INFINITY;
  const tell = () => {
    telling ??= setTimeout(
      () => {
        telling = undefined;
        told = performance.now();
        if (entries.get(folder) === entry) changed();
      },
      Math.max(gatherMs, told + restMs - performance.now()),
    ).unref();
  };
  let later: ReturnType<typeof setTimeout> | undefined;
  const tellLater = () => {
    clearTimeout(later);
    later = setTimeout(tell, quietMs).unref();
  };
  let watcher: FSWatcher;
  try {
    watcher = watch(folder, { recursive: true, persistent: false }, (_, name) => {
      const whole = name ?? "";
      // Packages are many and not the user's: nobody is told of them, and the next list looks at them together.
      const packages = /^(.*?\/)?node_modules(?=\/)/.exec(whole)?.[0];
      const path = packages ?? whole;
      if (data && (path.startsWith(data) || `${path}/` === data)) return;
      // What git keeps of its own says nothing of the folder's files.
      const ofGit = path === ".git" || path.startsWith(".git/");
      if ((ofGit && (!gitState.test(path) || path.endsWith(".lock"))) || path.includes("/.git/")) return;
      entry.version = ++versions;
      const named = path !== "" && path.length <= longest && path === path.normalize("NFC") && !path.includes("\uFFFD");
      // Another repository in it, or other rules of what is ignored, change what is listed of other paths too.
      if (!named || ofGit || /(^|\/)\.git(ignore)?$/.test(path)) entry.paths = undefined;
      else if (entry.paths && entry.paths.add(path).size > mostPaths) {
        // As when a build writes: the folders at the top that they are in, unless those are many too.
        const tops = new Set(Array.from(entry.paths, (one) => one.split("/", 1)[0]!));
        entry.paths = tops.size > mostPaths / 2 ? undefined : tops;
      }
      if (packages === undefined) tell();
    });
  } catch {
    // The folder is gone, or the system watches no more of them: its changes are listed when they are asked for.
    return undefined;
  }
  const entry: Entry = { version: ++versions, paths: new Set(), tell, tellLater, users: 0, watcher, end: undefined };
  watcher.on("error", () => {
    if (entries.get(folder) !== entry) return;
    stopWatching(folder);
    changed();
  });
  return entry;
}
