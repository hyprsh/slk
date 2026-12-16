// What prepares the images the agent reads: pi-durable's processor on pi-images, in a worker thread, so that a large
// photo does not hold up the threads that are streaming.
//
// pi-durable's own worker thread cannot be used in an executable. It finds its worker file and the WebAssembly by
// their paths in node_modules, which exist on the machine that built the executable and nowhere else, and where the
// worker does not start it prepares the image on the calling thread without saying so. So the worker is a file of
// slk's (host/image-worker.ts), which the build compiles as an entry point of its own, and the WebAssembly is
// embedded. `threadedImages` and `serveImages` are pi-durable's thread host, which its package does not export: they
// are imported by path, and checked on every upgrade of pi-durable.
import { readFile } from "node:fs/promises";
import { createPiImages } from "@earendil-works/pi-durable/images/pi-images";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { compileImages } from "@earendil-works/pi-images";
import wasm from "@earendil-works/pi-images/pi-images.wasm" with { type: "file" };
import { serveImages, threadedImages } from "../node_modules/@earendil-works/pi-durable/dist/images/thread.js";

/** pi-images on the embedded WebAssembly, which is read and compiled with the first image: what the worker runs. */
function embeddedImages(): ImageProcessor {
  let images: ImageProcessor | undefined;
  return {
    prepare(bytes, mimeType, limits) {
      images ??= createPiImages(readFile(wasm).then((file) => compileImages(new Uint8Array(file))));
      return images.prepare(bytes, mimeType, limits);
    },
  };
}

/** The body of the worker thread: answers the images its parent sends. */
export const serve = () => serveImages(embeddedImages());

/**
 * Prepares images in a worker thread, which starts with the first image and ends 30 s after the last. Never on the
 * calling thread: where the worker cannot start, reading an image fails and says so.
 */
export function workerImages(delayMs = 0): ImageProcessor {
  const images = threadedImages(new URL("./image-worker.ts", import.meta.url), 30_000, () =>
    Promise.reject(new Error("slk's image worker could not start")),
  );
  if (delayMs <= 0) return images;
  // For the tests alone (SLK_TEST_IMAGE_DELAY_MS): a read of a picture that takes as long as a test needs it to, so
  // that a host killed during it is killed during it, whatever the machine's load.
  // It says when it begins: from then on, the read commits nothing more until the picture is prepared.
  return {
    prepare: async (...args) => {
      console.log("slk: test: preparing a picture");
      await Bun.sleep(delayMs);
      return images.prepare(...args);
    },
  };
}
