// What a prompt is sent with: files posted to `/api/upload` and named by `send` and
// `editFollowUp`, the pictures a prompt was sent with at `/api/attachment`, and the pictures of a thread's folder at
// `/api/file`. Like the other tests of the host these run from source and against both executables.
import { expect, test } from "bun:test";
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Thread } from "../host/contract.ts";
import { docs, refused, start } from "./engine.ts";
import { until } from "./host.ts";
import { png } from "./png.ts";
import type { Message } from "./provider.ts";

type Host = Awaited<ReturnType<typeof start>>;

/** Posts a file for a prompt of the thread, as the client does, and returns the answer. */
const post = (host: Host, thread: string, name: string, body: Uint8Array | string, headers = {}) =>
  fetch(`${host.url}/api/upload?thread=${thread}&name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { Cookie: host.cookie, ...headers },
    body,
  });
/** Posts a file, and returns its id. */
async function upload(host: Host, thread: Thread, name: string, body: Uint8Array | string) {
  const answer = await post(host, thread.id, name, body);
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { id: string }).id;
}
const get = (host: Host, path: string) => fetch(`${host.url}${path}`, { headers: { Cookie: host.cookie } });

/** A user message as the model got it: each text, and each picture as its type and size, from the PNG's header. */
function parts({ content }: Message): string[] {
  if (content === null || typeof content === "string") return [content ?? ""];
  return content.map((part) => {
    const data = /^data:image\/png;base64,(.+)$/.exec(part.image_url?.url ?? "")?.[1];
    if (!data) return part.text ?? "";
    const header = Buffer.from(data.slice(0, 44), "base64");
    return `image/png ${header.readUInt32BE(16)}x${header.readUInt32BE(20)}`;
  });
}
/** The size of a PNG. */
const size = (bytes: Uint8Array) => {
  const header = Buffer.from(bytes);
  return `${header.readUInt32BE(16)}x${header.readUInt32BE(20)}`;
};

test("a prompt is sent with a picture fitted to the model's limits and a text file, and the view has no picture's data", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const picture = await upload(host, thread, "photo.png", png(3000, 1500));
  const notes = await upload(host, thread, "notes.md", "# Notes\nThe trail is 12 km.");
  host.provider.script({ chunks: ["A gradient."] });
  await host.sync.send(thread.id, "What is this?", [picture, notes]);
  await host.row(thread, (row) => row.state === "idle");
  // The prompt's text, then the file, then the picture, fitted to 2000 px.
  expect(parts(host.requests().at(-1)!.messages.at(-1)!)).toEqual([
    "What is this?",
    '<attachment name="notes.md">\n# Notes\nThe trail is 12 km.\n</attachment>',
    "image/png 2000x1000",
  ]);
  const { view } = await host.watch(thread.id);
  const entry = view.items.flatMap((item) => (item.kind === "entry" ? [item.entry] : []))[0]!;
  expect(entry.kind).toBe("slk.prompt");
  expect(entry.data).toEqual({
    text: "What is this?",
    attachments: [
      { name: "notes.md", kind: "file" },
      { name: "photo.png", kind: "image" },
    ],
  });
  // Neither the picture nor the file's text is in the view, which every client that opens the thread gets.
  expect(JSON.stringify(view).length).toBeLessThan(10_000);
  expect(JSON.stringify(view)).not.toContain("The trail");
  expect((entry.model![0] as { content: { type: string; data?: string; mimeType?: string }[] }).content[2]).toEqual({
    type: "image",
    data: "",
    mimeType: "image/png",
  });
  // It is at its own address, as the model got it, and nothing takes it for a page.
  const answer = await get(host, `/api/attachment?thread=${thread.id}&entry=${entry.id}&image=0`);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("content-type")).toBe("image/png");
  expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
  expect(answer.headers.get("content-security-policy")).toBe("sandbox");
  expect(size(new Uint8Array(await answer.arrayBuffer()))).toBe("2000x1000");
  // There is one picture, and another thread has none of it.
  expect((await get(host, `/api/attachment?thread=${thread.id}&entry=${entry.id}&image=1`)).status).toBe(404);
  const other = await host.thread(await host.project("Two"));
  expect((await get(host, `/api/attachment?thread=${other.id}&entry=${entry.id}&image=0`)).status).toBe(404);
  // An upload is taken once, by the thread it was posted for.
  await refused(
    host.sync.send(thread.id, "Again", [picture]),
    "An attachment is no longer on the host. Send the prompt again.",
  );
  // An upload that no prompt took before the ones a prompt takes is dropped with them: its prompt's files were posted
  // again.
  const left = await upload(host, thread, "left.txt", "left");
  host.provider.script({ chunks: ["Yes."] });
  await host.sync.send(thread.id, "And this?", [await upload(host, thread, "next.txt", "next")]);
  await host.row(thread, (row) => row.state === "idle");
  await refused(
    host.sync.send(thread.id, "Left", [left]),
    "An attachment is no longer on the host. Send the prompt again.",
  );
  const elsewhere = await upload(host, thread, "photo.png", png(10, 10));
  await refused(
    host.sync.send(other.id, "Here", [elsewhere]),
    "An attachment is no longer on the host. Send the prompt again.",
  );
});

test("a model that takes no pictures gets pi-ai's placeholder in a picture's place", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project(), { provider: "fake", id: "title" });
  const picture = await upload(host, thread, "photo.png", png(20, 10));
  host.provider.script({ model: "title", chunks: ["I cannot see it."] });
  await host.sync.send(thread.id, "What is this?", [picture]);
  await host.row(thread, (row) => row.state === "idle");
  const request = host.provider.requests.find((one) => one.model === "title")!;
  expect(parts(request.messages.at(-1)!)).toEqual(["What is this?", "(image omitted: model does not support images)"]);
});

test("a follow-up keeps what it was sent with through an edit, which can add more", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const gate = Promise.withResolvers<void>();
  host.provider.script({ chunks: ["Working", gate.promise, "."] }, { chunks: ["Done."] });
  await host.sync.send(thread.id, "First");
  await host.row(thread, (row) => row.state === "working");
  const watched = await host.watch(thread.id);
  await host.sync.send(thread.id, "Look", [await upload(host, thread, "a.png", png(30, 20))]);
  const queued = () =>
    docs(watched.view)["pi.inbox"].items as unknown as { id: number; content: unknown; entry: unknown }[];
  const followUp = await (async () => {
    while (queued().length === 0) await Bun.sleep(10);
    return queued()[0]!.id;
  })();
  // The queue, in every client's view, has no picture's data either.
  expect(JSON.stringify(queued())).toContain('"data":""');
  expect(JSON.stringify(queued())).not.toContain("iVBOR");
  await host.sync.editFollowUp(thread.id, followUp, "Look again", [await upload(host, thread, "b.txt", "bee")]);
  // Nor the text of its files, also after an edit.
  await until(
    () => JSON.stringify(queued()),
    (queue) => queue.includes("b.txt"),
  );
  expect(JSON.stringify(queued())).not.toContain("bee");
  // At most 10 in all, also after edits.
  const nine = [];
  for (let file = 0; file < 9; file++) nine.push(await upload(host, thread, `${file}.txt`, "x"));
  await refused(host.sync.editFollowUp(thread.id, followUp, "More", nine), "A prompt takes at most 10 attachments.");
  gate.resolve();
  await until(host.requests, (requests) => requests.length === 2);
  await host.row(thread, (row) => row.state === "idle");
  expect(parts(host.requests().at(-1)!.messages.at(-1)!)).toEqual([
    "Look again",
    '<attachment name="b.txt">\nbee\n</attachment>',
    "image/png 30x20",
  ]);
});

test("the host takes text and pictures it can read, within their bounds, from a signed-in page of its own", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const refusedWith = async (answer: Response, status: number, text: string) => {
    expect(answer.status).toBe(status);
    expect(await answer.text()).toBe(text);
  };
  await refusedWith(
    await post(host, thread.id, "song.mp3", new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0xc3, 0x28])),
    400,
    "song.mp3 is neither a picture slk can read nor text.",
  );
  await refusedWith(
    await post(host, thread.id, "big.txt", "a".repeat(256 * 1024 + 1)),
    400,
    "big.txt is over 256 KB of text.",
  );
  await refusedWith(
    await post(host, thread.id, "huge.png", new Uint8Array(20 * 1024 * 1024 + 1)),
    413,
    "huge.png is over 20 MB.",
  );
  await refusedWith(await post(host, "999", "a.txt", "a"), 400, "No such thread.");
  await refusedWith(await post(host, thread.id, "", "a"), 400, "The file has no name.");
  // Not signed in, or from a page of another origin.
  expect((await fetch(`${host.url}/api/upload?thread=${thread.id}&name=a`, { method: "POST", body: "a" })).status).toBe(
    401,
  );
  expect((await post(host, thread.id, "a.txt", "a", { Origin: "https://elsewhere.example" })).status).toBe(403);
  // The ids a prompt names are checked before the engine has them.
  await refused(host.sync.send(thread.id, "Hi", ["../x"]), "An attachment must be an id.");
  // The sign-in, which anyone can ask, reads at most 64 KB of what it is sent.
  const signIn = await fetch(`${host.url}/api/signin`, { method: "POST", body: " ".repeat(65 * 1024) });
  expect(signIn.status).toBe(413);
});

test("a reply shows a picture of the thread's folder, and nothing outside it, of the data folder or that is not a raster", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  mkdirSync(join(project.folder, "docs"));
  writeFileSync(join(project.folder, "docs/shot.png"), png(40, 30));
  writeFileSync(
    join(project.folder, "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );
  writeFileSync(join(project.folder, "fake.png"), "<html><script>alert(1)</script></html>");
  writeFileSync(join(host.folder, "outside.png"), png(5, 5));
  symlinkSync(join(host.folder, "outside.png"), join(project.folder, "link.png"));
  writeFileSync(join(host.home, "secret.png"), png(5, 5));
  linkSync(join(host.home, "secret.png"), join(project.folder, "hard.png"));
  const file = (path: string) => get(host, `/api/file?thread=${thread.id}&path=${encodeURIComponent(path)}`);

  for (const path of ["docs/shot.png", "./docs/shot.png", join(project.folder, "docs/shot.png")]) {
    const answer = await file(path);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("image/png");
    expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
    expect(answer.headers.get("content-security-policy")).toBe("sandbox");
    expect(size(new Uint8Array(await answer.arrayBuffer()))).toBe("40x30");
  }
  const outside = "Only pictures of the thread's folder are shown.";
  for (const [path, reason] of [
    ["../outside.png", outside],
    [join(host.folder, "outside.png"), outside],
    ["link.png", outside],
    ["hard.png", outside],
    [join(host.home, "secret.png"), outside],
    ["logo.svg", "Not a PNG, JPEG, GIF or WebP picture."],
    ["fake.png", "Not a PNG, JPEG, GIF or WebP picture."],
    ["missing.png", "No such picture."],
    ["docs", "No such picture."],
  ]) {
    const answer = await file(path!);
    expect([path, answer.status, await answer.text()]).toEqual([path, 404, reason]);
  }
  expect((await fetch(`${host.url}/api/file?thread=${thread.id}&path=docs/shot.png`)).status).toBe(401);
});
