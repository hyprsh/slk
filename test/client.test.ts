// The embedded client's answers for what the placeholder client does not have yet: files in folders, and a file large
// enough for the build to compress. test/host.test.ts asks the host for the client as it is built.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { readClient } from "../host/client.ts";

/** A page as the build leaves it, with the build of the client. */
const page = '<title>slk</title><meta name="slk-build" content="0a1b2c3d4e5f6789" />';

test("answers from memory, for files in folders, with the brotli copy for a browser that accepts it", async () => {
  const web = mkdtempSync(join(tmpdir(), "slk-test-"));
  const script = "slk();".repeat(500);
  mkdirSync(join(web, "assets"));
  writeFileSync(join(web, "index.html"), page);
  writeFileSync(join(web, "manifest.json"), "{}");
  writeFileSync(join(web, "assets/app-0a1b2c3d.js"), script);
  writeFileSync(join(web, "assets/app-0a1b2c3d.js.br"), brotliCompressSync(script));
  const { build, answer: client } = readClient(web);
  rmSync(web, { recursive: true });
  expect(build).toBe("0a1b2c3d4e5f6789");

  const plain = client("/assets/app-0a1b2c3d.js", "gzip")!;
  expect(await plain.text()).toBe(script);
  expect(Object.fromEntries(plain.headers)).toEqual({
    "cache-control": "public, max-age=31536000, immutable",
    "content-type": "text/javascript;charset=utf-8",
    vary: "Accept-Encoding",
  });
  expect(await client("/assets/app-0a1b2c3d.js", null)!.text()).toBe(script);

  const compressed = client("/assets/app-0a1b2c3d.js", "gzip, deflate, br, zstd")!;
  expect(await compressed.bytes()).toEqual(new Uint8Array(brotliCompressSync(script)));
  expect(Object.fromEntries(compressed.headers)).toEqual({
    ...Object.fromEntries(plain.headers),
    "content-encoding": "br",
  });

  // The copy is not a file of its own, and a file without a copy is sent as it is.
  expect(client("/assets/app-0a1b2c3d.js.br", "br")).toBeUndefined();
  const manifest = client("/manifest.json", "br")!;
  expect(await manifest.text()).toBe("{}");
  expect(Object.fromEntries(manifest.headers)).toEqual({
    "cache-control": "no-cache",
    "content-type": "application/json;charset=utf-8",
  });

  expect(await client("/assets/thread", "br")!.text()).toBe(page);
  expect(client("/assets/nope.js", "br")).toBeUndefined();
});

test("serves brotli-only assets directly to br clients and decompresses on demand for others", async () => {
  const web = mkdtempSync(join(tmpdir(), "slk-test-br-"));
  const script = "slk();".repeat(500);
  mkdirSync(join(web, "assets"));
  writeFileSync(join(web, "index.html.br"), brotliCompressSync(page));
  writeFileSync(join(web, "assets/app-0a1b2c3d.js.br"), brotliCompressSync(script));
  const { build, answer: client } = readClient(web);
  rmSync(web, { recursive: true });
  expect(build).toBe("0a1b2c3d4e5f6789");

  expect(await client("/assets/app-0a1b2c3d.js", "gzip")!.text()).toBe(script);
  expect(await client("/assets/app-0a1b2c3d.js", "br")!.bytes()).toEqual(new Uint8Array(brotliCompressSync(script)));
  expect(client("/assets/app-0a1b2c3d.js.br", "br")).toBeUndefined();
});

test("fails without the built client, or with a page that does not name its build", () => {
  const web = mkdtempSync(join(tmpdir(), "slk-test-"));
  expect(() => readClient(web)).toThrow("index.html");
  writeFileSync(join(web, "index.html"), "<title>slk</title>");
  expect(() => readClient(web)).toThrow("index.html that names its build");
  rmSync(web, { recursive: true });
});
