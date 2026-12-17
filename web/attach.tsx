// What a prompt is sent with, as the design's "Composer" has it: the files attached to a
// draft, each a thumbnail with its name and its size in pixels that can be removed, and a picture opened large. The
// device keeps them with the draft, in IndexedDB as they were given, and posts them to the host only when the prompt is
// sent (`/api/upload`). Under a sent prompt, the pictures it was sent with (`/api/attachment`). A script of its own,
// loaded with the first file that is attached, a draft that has some, or a prompt that was sent with some. It imports
// nothing the composer's or the thread's scripts have, and draws its own icons, so that it needs nothing beside it.
import { useEffect, useState } from "react";
import type { Attachment, ModelChoice, Uploaded } from "../host/contract.ts";
import { button, Close, Lightbox } from "./lightbox.tsx";

/** A file attached to a draft, as the device keeps it: its name and its bytes, with their type. */
export type Attached = { id: string; name: string; blob: Blob };

// --- The files of the drafts --------------------------------------------------------------------------------------
//
// By the draft's key (`thread:<id>` or `project:<id>`, as its text in web/composer.tsx), or `edit:<id>` while a
// follow-up is edited, which is no draft and is not kept. A database of their own, `slk-drafts`: the one of
// web/kept.ts holds the host's state, which a page that is signed out deletes, and a draft is the device's.

const opening = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open("slk-drafts", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("files");
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
/** Asks the store something, and returns its answer. */
async function ask<T>(mode: IDBTransactionMode, what: (files: IDBObjectStore) => IDBRequest): Promise<T> {
  const request = what((await opening).transaction("files", mode).objectStore("files"));
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error);
  });
}
// A browser that keeps nothing has the files as long as the page is open.
const report = (error: unknown) => console.error("slk: the device could not keep a draft's files:", error);

const lists = new Map<string, readonly Attached[]>();
/** What the device reads of each draft: a draft has its files once it is done. */
const reads = new Map<string, Promise<unknown>>();
const listeners = new Set<() => void>();
const none: readonly Attached[] = [];
/** What tells the composer, without this script, that a draft has files (web/composer.tsx). */
export const markOf = (key: string) => `slk-attached:${key}`;

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The files of a draft: none until the device has read them. The same list until they change. */
export function filesOf(key: string): readonly Attached[] {
  if (!lists.has(key)) {
    lists.set(key, none);
    if (!key.startsWith("edit:")) {
      const reading = ask<readonly Attached[] | undefined>("readonly", (files) => files.get(key));
      reads.set(
        key,
        reading.then((kept) => kept && set(key, kept), report),
      );
    }
  }
  return lists.get(key)!;
}

function set(key: string, files: readonly Attached[]) {
  lists.set(key, files);
  for (const listener of listeners) listener();
  if (key.startsWith("edit:")) return;
  try {
    if (files.length > 0) localStorage.setItem(markOf(key), "1");
    else localStorage.removeItem(markOf(key));
  } catch {
    // The composer then finds the files when this script is loaded for another reason.
  }
  ask("readwrite", (store) => (files.length > 0 ? store.put(files, key) : store.delete(key))).catch(report);
}

/** Once the device has read a draft's files. */
const read = (key: string) => (filesOf(key), reads.get(key));

/** Attaches files to a draft: after its own, or `before` them, as files that could not be sent are given back. */
export async function add(key: string, files: readonly (File | Attached)[], before = false) {
  await read(key);
  const added = files.map((file) =>
    file instanceof File ? { id: crypto.randomUUID(), name: file.name || "Pasted", blob: file } : file,
  );
  const kept = filesOf(key);
  set(key, before ? [...added, ...kept] : [...kept, ...added]);
}

/** Takes the files with these ids out of a draft. */
export async function remove(key: string, ids: readonly string[]) {
  await read(key);
  set(
    key,
    filesOf(key).filter((file) => !ids.includes(file.id)),
  );
}

/** Takes a draft's files away to send them. */
export async function take(key: string) {
  await read(key);
  const files = filesOf(key);
  if (files.length > 0) set(key, none);
  return files;
}

/** Posts the files to the host for a prompt of the thread, one after the other, and returns their ids. */
export async function upload(thread: string, files: readonly Attached[]) {
  if (files.length > 10) throw new Error("A prompt takes at most 10 attachments.");
  const ids: string[] = [];
  for (const file of files) {
    const answer = await fetch(`/api/upload?thread=${thread}&name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      body: file.blob,
    });
    if (!answer.ok) throw new Error(await answer.text());
    ids.push(((await answer.json()) as Uploaded).id);
  }
  return ids;
}

// --- How they are drawn ---------------------------------------------------------------------------------------------

const pixels = new Intl.NumberFormat();

/** A file of the draft: a picture's thumbnail, name and size in pixels, or a file's name and bytes; and Remove. */
function Chip({ file, remove }: { file: Attached; remove: () => void }) {
  const [src, setSrc] = useState<string>();
  const [size, setSize] = useState("");
  const [open, setOpen] = useState(false);
  const picture = file.blob.type.startsWith("image/");
  useEffect(() => {
    const url = URL.createObjectURL(file.blob);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file.blob]);
  const name = (
    <span className="min-w-0 truncate pr-1 text-left">
      {file.name}
      <small className="block text-[11px] font-normal text-mut">
        {picture ? size : `${pixels.format(Math.ceil(file.blob.size / 1000))} KB`}
      </small>
    </span>
  );
  return (
    <div className="flex w-fit max-w-full items-center gap-[6px] rounded-[11px] border border-line bg-faint p-[4px] pr-[6px] text-[12px] font-[500]">
      {picture ? (
        <button
          type="button"
          aria-label={`Preview ${file.name}`}
          onClick={() => setOpen(true)}
          className="flex min-w-0 items-center gap-[7px] rounded-[7px] outline-focus hover:opacity-[.86] focus-visible:outline-2"
        >
          <img
            src={src}
            alt=""
            onLoad={(event) => {
              const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
              setSize(`${pixels.format(width)} × ${pixels.format(height)}`);
            }}
            className="aspect-[1.65] w-[54px] shrink-0 rounded-[7px] object-cover ring-1 ring-black/8 ring-inset dark:ring-white/10"
          />
          {name}
        </button>
      ) : (
        <span className="flex min-w-0 items-center gap-[6px] pl-[6px]">{name}</span>
      )}
      <button
        type="button"
        aria-label={`Remove ${file.name}`}
        onClick={remove}
        className={`${button} tap size-[26px] rounded-full bg-soft text-mut hover:bg-hover hover:text-fg [&_svg]:size-[13px]`}
      >
        <Close />
      </button>
      {open && src && <Lightbox src={src} name={file.name} close={() => setOpen(false)} />}
    </div>
  );
}

/**
 * The files of the field's draft, over its text, and what the model will do with a picture when it takes none: pi-ai
 * puts a placeholder in its place.
 */
export function Files({
  at,
  files,
  model,
}: {
  at: string;
  files: readonly Attached[];
  model: ModelChoice | undefined;
}) {
  return (
    <>
      <div className="mx-[4px] mb-[7px] flex flex-wrap gap-2">
        {files.map((file) => (
          <Chip key={file.id} file={file} remove={() => void remove(at, [file.id])} />
        ))}
      </div>
      {model && !model.images && files.some((file) => file.blob.type.startsWith("image/")) && (
        <p className="mx-[5px] mb-2 text-[12px] leading-[1.5] text-mut">
          {model.name} takes no pictures: it gets a placeholder in their place.
        </p>
      )}
    </>
  );
}

/**
 * The pictures a prompt was sent with, under it, and the names of its files; a picture opens large. `entry` is the
 * prompt's entry in the thread.
 */
export function Sent({ thread, entry, files }: { thread: string; entry: string; files: readonly Attachment[] }) {
  const [open, setOpen] = useState<{ src: string; name: string }>();
  let pictures = 0;
  return (
    <div className="-mt-3 mb-7 flex flex-wrap items-end gap-2 text-[12px] text-mut">
      {files.map((file, index) => {
        if (file.kind === "file")
          return (
            <span
              key={index}
              className="inline-flex items-center rounded-[8px] border border-line bg-faint px-2.5 py-1 text-[12px] font-[480] text-fg"
            >
              {file.name}
            </span>
          );
        const src = `/api/attachment?thread=${thread}&entry=${entry}&image=${pictures++}`;
        return (
          <button
            key={index}
            type="button"
            aria-label={`Open ${file.name}`}
            onClick={() => setOpen({ src, name: file.name })}
            className="overflow-hidden rounded-[10px] ring-1 ring-black/8 transition-opacity outline-focus hover:opacity-[.86] focus-visible:outline-2 dark:ring-white/10"
          >
            <img src={src} alt={file.name} className="w-[120px] rounded-[10px] object-cover" />
          </button>
        );
      })}
      {open && <Lightbox {...open} close={() => setOpen(undefined)} />}
    </div>
  );
}
