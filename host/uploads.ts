// What a prompt is sent with: pictures and files that the client posts to `/api/upload`
// (host/main.ts) just before it sends the prompt, and that `send` and `editFollowUp` then name by the ids this gives
// them. A picture is fitted to the model's limits in the image worker (host/images.ts) here, before anything stores
// it; any other file is passed by its content, when that is text. Kept in memory until a prompt takes it, and at most
// 10 minutes. host/engine.ts alone imports this file, which imports pi-durable.
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import type { ImageLimits, ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { Attachment } from "./contract.ts";

/** The most bytes of a file that is passed by its content, under the prompt's 262,144 characters. */
const mostText = 256 * 1024;
/** How many files a prompt may have, also after edits (host/transport.ts checks a request's own). */
export const mostAttached = 10;
/** How many uploads may wait for a prompt or be prepared, of all clients together, and how long one waits. */
const mostWaiting = 20;
const waitsMs = 10 * 60 * 1000;

/**
 * An upload that waits for its prompt: of a thread, what the model gets of it, what the thread shows of it, and when
 * it came, as a count.
 */
type Upload = { thread: string; part: ImageContent | TextContent; shown: Attachment; came: number };

/** A file passed by its content, as the model gets it. */
const fileBlock = (name: string, text: string) => `<attachment name=${JSON.stringify(name)}>\n${text}\n</attachment>`;

export function createUploads(images: ImageProcessor) {
  const waiting = new Map<string, Upload>();
  /** The uploads that are being prepared, which count as waiting, and how many came so far. */
  let preparing = 0;
  let came = 0;
  return {
    /**
     * Takes a posted file for a prompt of `thread`, whose model has `limits`, and returns its id. Refused with the
     * reason for a file that is neither a picture the worker can read nor text, and while 20 uploads wait.
     */
    async add(thread: string, name: string, bytes: Uint8Array, limits: ImageLimits): Promise<string> {
      if (waiting.size + preparing >= mostWaiting) {
        // The thread's oldest is of an attempt that failed, as `take` has it: the client posts a prompt's files, at
        // most 10, one after the other.
        const oldest = [...waiting].find(([, upload]) => upload.thread === thread)?.[0];
        if (oldest === undefined) throw new Error("Too many attachments wait to be sent. Send them first.");
        waiting.delete(oldest);
      }
      preparing += 1;
      try {
        const id = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
        waiting.set(id, { ...(await prepared(thread, name, bytes, limits, images)), came: (came += 1) });
        // What no prompt took is dropped: the client keeps the file with its draft, and posts it again.
        setTimeout(() => waiting.delete(id), waitsMs).unref();
        return id;
      } finally {
        preparing -= 1;
      }
    },

    /**
     * The uploads `ids` name, for a prompt of `thread`, which they then leave: each once. Refused when one of them is
     * not waiting for this thread. The thread's uploads that came before them and no prompt took are dropped too: the
     * client posts a prompt's files one after the other just before it sends it, so those are of a prompt whose files
     * were not all taken, which it posts again.
     */
    take(thread: string, ids: readonly string[]): Upload[] {
      if (ids.length === 0) return [];
      const taken = ids.map((id) => waiting.get(id));
      if (taken.some((upload) => upload?.thread !== thread) || new Set(ids).size !== ids.length) {
        throw new Error("An attachment is no longer on the host. Send the prompt again.");
      }
      const first = Math.min(...taken.map((upload) => upload!.came));
      for (const [id, upload] of waiting)
        if (ids.includes(id) || (upload.thread === thread && upload.came < first)) waiting.delete(id);
      return taken as Upload[];
    },
  };
}

/** What the model gets of a posted file, and what the thread shows of it; refused with the reason. */
async function prepared(
  thread: string,
  name: string,
  bytes: Uint8Array,
  limits: ImageLimits,
  images: ImageProcessor,
): Promise<Omit<Upload, "came">> {
  let text: string | undefined;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Not text: a picture, or nothing slk passes on.
  }
  if (text !== undefined && !text.includes("\0")) {
    if (bytes.length > mostText) throw new Error(`${name} is over 256 KB of text.`);
    return { thread, part: { type: "text", text: fileBlock(name, text) }, shown: { name, kind: "file" } };
  }
  // The type is read from the bytes. A picture that cannot be read, or a file of another kind, is refused.
  const fitted = await fitImage(bytes, "application/octet-stream", limits, images);
  if (fitted.kind === "omitted") throw new Error(`${name} is neither a picture slk can read nor text.`);
  return { thread, part: fitted.image, shown: { name, kind: "image" } };
}
