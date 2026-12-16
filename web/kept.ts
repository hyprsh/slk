// What the device keeps of the host's state, so that the app shows it at once when it opens, also without the host:
// the lists and the models, and the view of each of the last threads that were open, with its
// newest items and without the data of its images. In IndexedDB, written a second after what the host sent stops
// changing and when the page is hidden, and deleted when the page is signed out (web/client.ts). A script of its own,
// loaded after the first paint.
import type { ModelChoice, Project, Thread } from "../host/contract.ts";
import type { OpenThread, Sync, TranscriptView } from "./sync.ts";

/** How many threads keep their view, and how many items of it. */
const threadsKept = 10;
const itemsKept = 100;

/**
 * A view as it is kept, as JSON: its newest items, after a first `earlier` when there were more, and each image
 * without its data. A view can hold pictures of megabytes; their text stays.
 */
function slim(view: TranscriptView): string {
  const items = view.items.length > itemsKept ? [{ kind: "earlier" }, ...view.items.slice(-itemsKept + 1)] : view.items;
  return JSON.stringify({ ...view, items }, (_key, value) =>
    value?.type === "image" && typeof value.data === "string" ? { ...value, data: "" } : value,
  );
}

/** The value a request ends with. */
const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/**
 * Shows what the device kept until the host sends its own (`Sync.restore`), and keeps what the host sends. `follow`
 * keeps a thread's view while the thread is open, and returns what stops it.
 */
export function keep(sync: Sync) {
  const request = indexedDB.open("slk", 1);
  // The first time, the database is made.
  request.onupgradeneeded = () => request.result.createObjectStore("kept");
  const opening = done(request);
  opening.then(
    // A page that is signed out deletes the database: this connection lets it.
    (database) => (database.onversionchange = () => database.close()),
    (error) => console.error("slk: the device keeps nothing:", error),
  );
  const read = async <T>(key: string) =>
    (await done((await opening).transaction("kept").objectStore("kept").get(key))) as T | undefined;

  const report = (error: unknown) => console.error("slk: the device could not read what it kept:", error);

  /** The views that were restored: they are not written back. */
  const views = new WeakSet<TranscriptView>();
  void read<{ projects: Project[]; threads: Thread[]; models: ModelChoice[] }>("lists").then(
    (lists) => lists && sync.restore(lists),
    report,
  );

  /** What is to be written, by its key, read when it is written: nothing when it reads `undefined`. */
  const due = new Map<string, () => unknown>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = (key: string, value: () => unknown) => {
    due.set(key, value);
    clearTimeout(timer);
    timer = setTimeout(flush, 1000);
  };
  function flush() {
    clearTimeout(timer);
    // Not for a page that was signed out.
    if (due.size === 0 || sync.status.get() === "closed") return;
    const entries = [...due].flatMap(([key, value]) => {
      const kept = value();
      return kept === undefined ? [] : [[key, kept] as const];
    });
    due.clear();
    const ids = entries.flatMap(([key]) => (key.startsWith("thread:") ? [key.slice(7)] : []));
    void (async () => {
      // In one transaction with what it writes, so that two pages do not lose each other's threads.
      const store = (await opening).transaction("kept", "readwrite").objectStore("kept");
      for (const [key, value] of entries) store.put(value, key);
      const order = ((await done(store.get("order"))) as string[] | undefined) ?? [];
      const kept = [...ids, ...order.filter((id) => !ids.includes(id))];
      for (const id of kept.splice(threadsKept)) store.delete(`thread:${id}`);
      await done(store.put(kept, "order"));
    })().catch((error) => console.error("slk: the device could not keep the state:", error));
  }
  addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush());

  // The lists and the models are the host's while the client is connected, and only then are they written: not those
  // that were restored, nor none at all before the host sent any.
  const lists = () =>
    later("lists", () =>
      sync.status.get() === "connected"
        ? { projects: sync.projects.get(), threads: sync.threads.get(), models: sync.models.get() }
        : undefined,
    );
  // Also for what the host sent before this script was there.
  lists();
  for (const store of [sync.projects, sync.threads, sync.models, sync.status]) store.subscribe(lists);

  return {
    follow(id: string, thread: OpenThread) {
      void read<string>(`thread:${id}`).then((json) => {
        if (!json) return;
        const view = JSON.parse(json) as TranscriptView;
        views.add(view);
        sync.restore({ thread: id, view });
      }, report);
      const changed = () => {
        const { view } = thread.get();
        if (view && !views.has(view)) later(`thread:${id}`, () => slim(view));
      };
      const stop = thread.subscribe(changed);
      changed();
      return () => {
        stop();
        flush();
      };
    },
  };
}
