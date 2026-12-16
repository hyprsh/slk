// A reply's references: what a reply names is a reference when it leads to something,
// drawn as a sent prompt's file or thread is (web/references.tsx): a word in the ink of a reference. A path when the
// host says it is a file of the thread's folder, asked once for each path of each thread, and for all the paths that
// are drawn at once in one request; a thread when it is in the lists, by its title now. Else it stays as it was
// written. A script of its own, loaded with the first reply that names something that may be one.
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import type { Sync } from "./sync.ts";

/** Of each thread and path, `thread\npath`: whether the host said it is a file. Asked once. */
const files = new Map<string, boolean>();
/** The paths of each thread that are to be asked, until the next task. */
const asking = new Map<string, string[]>();
const told = new Set<() => void>();
const subscribe = (listener: () => void) => (told.add(listener), () => void told.delete(listener));

function ask(sync: Sync, thread: string, path: string) {
  const key = `${thread}\n${path}`;
  if (files.has(key)) return;
  files.set(key, false);
  if (!asking.has(thread)) {
    asking.set(thread, []);
    setTimeout(() => {
      const paths = asking.get(thread)!;
      asking.delete(thread);
      for (let at = 0; at < paths.length; at += 200)
        sync.paths(thread, paths.slice(at, at + 200)).then(
          (found) => {
            for (const file of found) files.set(`${thread}\n${file}`, true);
            for (const listener of told) listener();
          },
          (error: Error) => console.error("slk: the host could not say which paths are files:", error.message),
        );
    });
  }
  asking.get(thread)!.push(path);
}

/**
 * What a reply names: the file `path` of the thread's folder, or the thread `named`, as a reference once it is known to
 * lead to something, else `children`, as written. Nothing is asked while the reply is `writing`: its last word grows.
 */
export function Reference({
  path,
  thread,
  named,
  sync,
  writing,
  children,
}: {
  path?: string;
  thread: string;
  named?: string;
  sync: Sync;
  writing: boolean;
  children?: ReactNode;
}) {
  const file = useSyncExternalStore(subscribe, () => files.get(`${thread}\n${path}`) === true);
  const title = useSyncExternalStore(sync.threads.subscribe, () =>
    named === undefined ? undefined : sync.threads.get().find((one) => one.id === named)?.title,
  );
  useEffect(() => {
    if (path !== undefined && path.length < 1000 && !writing) ask(sync, thread, path);
  }, [path, writing, sync, thread]);
  return title !== undefined || file ? <span className="text-(--ref-ink)">{title || children}</span> : children;
}
