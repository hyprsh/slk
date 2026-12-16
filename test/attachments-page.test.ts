// Attachments in the installed Google Chrome, against the host as it is built: the picker,
// paste and drop, the files of a draft kept on the device, sending, the pictures under a prompt opened large, a model
// that takes none, and the pictures of the thread's folder in a reply.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { inPage, launch, signedIn as link, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";
import { png } from "./png.ts";
import type { Message } from "./provider.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
/** Chooses files in the system's picker of `+`. */
async function pick(page: Page, ...files: { name: string; mimeType: string; buffer: Buffer }[]) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Attach" }).click(),
  ]);
  await chooser.setFiles(files);
}
const picture = (name: string, width = 40, height = 30) => ({
  name,
  mimeType: "image/png",
  buffer: png(width, height),
});
/** Whether an image has loaded, as large as it is. */
const loaded = (page: Page, name: string) =>
  until(
    () =>
      inPage<number>(
        page.getByRole("img", { name, exact: true }).first(),
        "return element.complete ? element.naturalWidth : 0",
      ),
    (width) => width > 0,
  );
/** What the model last got of a prompt: each text, and each picture as its kind. */
const got = (engine: Engine) =>
  (engine.requests().at(-1)!.messages.at(-1)! as Message).content as { type: string; text?: string }[];
/** Drops a file on the field, as the browser does. */
const drop = (page: Page, name: string, text: string) =>
  inPage(
    field(page),
    `const data = new DataTransfer();
    data.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: "text/plain" }));
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));`,
  );

test("the picker, paste and drop attach files, which the draft keeps, and which can be looked at and removed", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const thread = await engine.thread(project);
  await engine.ask(thread, "First", "A reply.");
  const page = await link(
    browser,
    engine,
    { permissions: ["clipboard-read", "clipboard-write"] },
    `/thread/${thread.id}`,
  );
  await page.getByRole("heading", { name: "First" }).waitFor();
  await pick(page, picture("sunset.png", 1800, 1000));
  await page.getByRole("button", { name: "Preview sunset.png" }).getByText("1,800 × 1,000").waitFor();
  // A picture that was copied, as a screenshot is.
  await field(page).focus();
  await page.evaluate(`navigator.clipboard.write([new ClipboardItem({
    "image/png": new Blob([Uint8Array.from(atob(${JSON.stringify(png(20, 10).toString("base64"))}), (c) => c.charCodeAt(0))], { type: "image/png" }),
  })])`);
  await page.keyboard.press("ControlOrMeta+v");
  await page.getByRole("button", { name: "Preview image.png" }).getByText("20 × 10").waitFor();
  expect(await inPage(field(page), "return element.textContent")).toBe("");
  await drop(page, "notes.md", "Some notes.");
  await drop(page, "more.txt", "More.");
  await page.getByRole("button", { name: "Remove more.txt" }).waitFor();
  // The picture opens large, and Escape closes it.
  await page.getByRole("button", { name: "Preview sunset.png" }).click();
  const large = page.getByRole("dialog", { name: "sunset.png" });
  await large.getByRole("button", { name: "Close image" }).waitFor();
  await page.keyboard.press("Escape");
  await large.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Remove more.txt" }).click();
  await page.getByRole("button", { name: "Remove more.txt" }).waitFor({ state: "detached" });
  // The draft has its files on this device after a reload.
  await page.waitForTimeout(400);
  await page.reload();
  await page.getByRole("button", { name: "Preview sunset.png" }).waitFor();
  await page.getByRole("button", { name: "Remove notes.md" }).waitFor();
  expect(await page.getByRole("button", { name: /^Remove / }).allTextContents()).toHaveLength(3);
});

test("a prompt is sent with its files, which leave the field, and its pictures show under it and open large", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const thread = await engine.thread(project);
  await engine.ask(thread, "First", "A reply.");
  const page = await link(browser, engine, undefined, `/thread/${thread.id}`);
  await page.getByRole("heading", { name: "First" }).waitFor();
  await pick(page, picture("trail.png"), {
    name: "notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("A note."),
  });
  await page.getByRole("button", { name: "Preview trail.png" }).waitFor();
  await field(page).focus();
  await page.keyboard.insertText("What is this?");
  engine.provider.script({ chunks: ["A gradient."] });
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "What is this?" }).waitFor();
  expect(await page.getByRole("button", { name: /^Remove / }).count()).toBe(0);
  await until(
    () => engine.requests().length,
    (count) => count === 2,
  );
  expect(got(engine).map((part) => part.type)).toEqual(["text", "text", "image_url"]);
  expect(got(engine)[1]!.text).toBe('<attachment name="notes.md">\nA note.\n</attachment>');
  // Under the prompt: the picture, loaded from the host, and the file's name.
  await loaded(page, "trail.png");
  await page.getByText("notes.md", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Open trail.png" }).click();
  await page.getByRole("dialog", { name: "trail.png" }).waitFor();
  expect(await loaded(page, "trail.png")).toBe(40);
  // A file the host does not take is given back with the text, and the host says why.
  await page.keyboard.press("Escape");
  await pick(page, { name: "song.mp3", mimeType: "audio/mpeg", buffer: Buffer.from([0xff, 0xfb, 0x90, 0, 0xc3]) });
  await field(page).focus();
  await page.keyboard.insertText("Listen");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("song.mp3 is neither a picture slk can read nor text.").waitFor();
  await page.getByRole("button", { name: "Remove song.mp3" }).waitFor();
  expect(await inPage(field(page), "return element.textContent")).toBe("Listen");
});

test("a thread is started with a picture, and a model that takes none says that it gets a placeholder", async () => {
  await using engine = await start();
  await engine.project("Ridgeline");
  const page = await link(browser, engine, { viewport: phone, hasTouch: true, isMobile: true });
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  await pick(page, picture("map.png"));
  await page.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("menuitemradio", { name: "title", exact: true }).click();
  await page.getByText("title takes no pictures: it gets a placeholder in their place.").waitFor();
  await page.getByRole("menuitemradio", { name: "title", exact: true }).waitFor({ state: "detached" });
  await field(page).focus();
  await page.keyboard.insertText("Where is this?");
  engine.provider.script({ model: "title", chunks: ["Somewhere."] });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("heading", { name: "Where is this?" }).waitFor();
  await loaded(page, "map.png");
  const request = await until(
    () => engine.provider.requests.find((one) => one.model === "title" && one.messages.at(-1)?.role === "user"),
    (found) => found !== undefined,
  );
  expect((request!.messages.at(-1)!.content as { text?: string }[]).map((part) => part.text)).toEqual([
    "Where is this?",
    "(image omitted: model does not support images)",
  ]);
});

test("a reply shows the pictures of the thread's folder, and a remote one or one outside the folder is not loaded", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  mkdirSync(join(project.folder, "docs"));
  writeFileSync(join(project.folder, "docs/shot.png"), png(48, 24));
  writeFileSync(join(engine.folder, "outside.png"), png(10, 10));
  const thread = await engine.thread(project);
  await engine.ask(
    thread,
    "Show me",
    "Here: ![The shot](docs/shot.png)\n\nNot this: ![Outside](../outside.png)\n\nNor this: ![Remote](https://example.com/a.png)",
  );
  const page = await link(browser, engine, undefined, `/thread/${thread.id}`);
  expect(await loaded(page, "The shot")).toBe(48);
  // What is not shown is its description, and a remote picture is a link to it.
  await page.getByText("Not this: Outside", { exact: true }).waitFor();
  expect(await page.getByRole("img", { name: "Outside" }).count()).toBe(0);
  expect(await page.getByRole("link", { name: "Remote" }).getAttribute("href")).toBe("https://example.com/a.png");
});

test("a file picked just before Enter goes with the prompt, and a follow-up keeps its files through an edit that adds one", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const thread = await engine.thread(project);
  await engine.ask(thread, "First", "A reply.");
  const page = await link(browser, engine, undefined, `/thread/${thread.id}`);
  await page.getByRole("heading", { name: "First" }).waitFor();
  const gate = Promise.withResolvers<void>();
  engine.provider.script({ chunks: ["Working", gate.promise, "."] }, { chunks: ["Done."] });
  await engine.sync.send(thread.id, "Second");
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  // Its script is not loaded yet when Enter is pressed.
  await pick(page, picture("first.png"));
  await field(page).focus();
  await page.keyboard.insertText("Look");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Edit follow-up 1" }).click();
  await pick(page, { name: "b.txt", mimeType: "text/plain", buffer: Buffer.from("bee") });
  await page.getByRole("button", { name: "Remove b.txt" }).waitFor();
  await field(page).press("ControlOrMeta+a");
  await page.keyboard.insertText("Look again");
  await page.getByRole("button", { name: "Save follow-up" }).click();
  await page.getByRole("button", { name: "Remove b.txt" }).waitFor({ state: "detached" });
  gate.resolve();
  await until(
    () => engine.requests().length,
    (count) => count === 3,
  );
  expect(got(engine).map((part) => part.text ?? part.type)).toEqual([
    "Look again",
    '<attachment name="b.txt">\nbee\n</attachment>',
    "image_url",
  ]);
});
