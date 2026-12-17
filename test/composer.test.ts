// The composer, in the installed Google Chrome, against the host as it is built: the field, sending, starting a
// thread, the model and the effort, the queue of follow-ups, stop, drafts, the lost connection and the phone.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { rmSync } from "node:fs";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright-core";
import { fits, focused, inPage, launch, signedIn as link, newPage, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
// Every page has a browser of its own.
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
const signedIn = (at: { url: string; token: string }, options?: BrowserContextOptions, path?: string) =>
  link(browser, at, options, path);
/** A project with a thread that has a prompt and its reply. */
async function threadOf(engine: Engine, prompt = "First prompt") {
  const project = engine.projects()[0] ?? (await engine.project("Ridgeline"));
  const thread = await engine.thread(project);
  await engine.ask(thread, prompt, `The reply to: ${prompt}`);
  return thread;
}
/** A reply that is held open after its first chunk, until `release`. */
function held(first: string, rest = " The end.") {
  const gate = Promise.withResolvers<void>();
  return { reply: { chunks: [first, gate.promise, rest] }, release: () => gate.resolve() };
}

const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
/** The field's text, as the page reads it, and whether it holds anything but text. */
const text = (page: Page) => inPage<string>(field(page), "return element.textContent");
const elements = (page: Page) => field(page).locator("*").count();
/** The placeholder that is painted in the field: none while the field holds a text. */
const placeholder = (page: Page) =>
  inPage<string>(field(page), `return getComputedStyle(element, "::before").content.replace(/^"|"$|^none$/g, "")`);
/** The button that sends, by what it does now. */
const button = (page: Page, does: "Send" | "Queue follow-up" | "Stop" | "Save follow-up") =>
  page.getByRole("button", { name: does, exact: true });
const chip = (page: Page) => page.getByRole("button", { name: "Choose model" });
/** Chooses a model or an effort in the list of both. */
async function choose(page: Page, name: string) {
  await chip(page).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
  await page.getByRole("menu").waitFor({ state: "detached" });
}
const title = (page: Page, level: 1 | 2, name: string) => page.getByRole("heading", { level, name, exact: true });
const queued = (page: Page) => page.getByRole("list", { name: /^Queued/ }).getByRole("listitem");
/** The texts of the follow-ups in the queue, in order. */
const queue = (page: Page) => queued(page).locator("span:nth-child(2)").allTextContents();
const fromEnd = (page: Page) =>
  page.evaluate(`(() => {
    const view = document.querySelector("[data-view]");
    return view.scrollHeight - view.scrollTop - view.clientHeight;
  })()`) as Promise<number>;
const box = async (element: Locator) => (await element.boundingBox())!;
/** Waits until a menu has finished opening: its boxes move while its animation runs (#51). */
const opened = (menu: Locator) =>
  inPage(menu, "return Promise.all(element.getAnimations({ subtree: true }).map((one) => one.finished))");
/** What the provider was last asked by a thread: the prompt, and the request. */
const asked = (engine: Engine) => engine.provider.requests.filter((request) => request.model !== "title");
const lastPrompt = (engine: Engine) => asked(engine).at(-1)!.messages.at(-1)!.content;
/** Empties the field as a user does. */
async function clear(page: Page) {
  await field(page).press("ControlOrMeta+a");
  await field(page).press("Backspace");
}

test("Enter sends and Shift+Enter adds a line, a blank prompt is not sent, and the view follows to the end", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const long = Array.from({ length: 30 }, (_, line) => `Paragraph ${line + 1}. ${"The trail goes on. ".repeat(12)}`);
  await engine.ask(thread, "Second prompt", long.join("\n\n"));
  const page = await signedIn(engine);
  await title(page, 2, "Second prompt").waitFor();
  const message = field(page);
  await message.waitFor();
  // The browser edits it as plain text: there is no editor.
  expect(await message.getAttribute("contenteditable")).toBe("plaintext-only");
  expect(await message.getAttribute("enterkeyhint")).toBe("send");
  expect(await placeholder(page)).toBe("Ask a follow-up…");
  expect(await button(page, "Send").isDisabled()).toBe(true);

  // Spaces and line breaks alone are nothing to send.
  await message.click();
  await page.keyboard.type("  ");
  await page.keyboard.press("Shift+Enter");
  expect(await placeholder(page)).toBe("");
  expect(await button(page, "Send").isDisabled()).toBe(true);
  await page.keyboard.press("Enter");
  expect(await text(page)).toBe("  \n\n");
  await clear(page);
  expect(await placeholder(page)).toBe("Ask a follow-up…");

  // Away from the end, "Jump to latest" is in the composer's row of tools, as the design has it.
  await page.evaluate(`document.querySelector("[data-view]").scrollTop -= 900`);
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await jump.waitFor();
  const [tools, arrow] = [await box(message.locator("..")), await box(jump)];
  expect(arrow.y).toBeGreaterThan(tools.y);
  expect(arrow.y + arrow.height).toBeLessThan(tools.y + tools.height);
  expect(arrow).toMatchObject({ width: 29, height: 29 });

  await page.keyboard.type("One line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("and another");
  expect(await text(page)).toBe("One line\nand another");
  expect(await elements(page)).toBe(0);
  expect(await button(page, "Send").isEnabled()).toBe(true);
  engine.provider.script({ chunks: ["Third reply."] });
  await page.keyboard.press("Enter");
  // The field is empty at once and keeps the keyboard, and the view is at the end, where the prompt appears.
  expect(await text(page)).toBe("");
  await focused(message);
  await title(page, 2, "One line and another").waitFor();
  await page.getByText("Third reply.").waitFor();
  await until(
    () => fromEnd(page),
    (distance) => distance < 2,
  );
  await jump.waitFor({ state: "detached" });
  await engine.row(thread, (row) => row.state === "idle" && row.lastLine === "Third reply.");
  // One prompt was sent, with its line break, and the blank one never was.
  expect(asked(engine)).toHaveLength(3);
  expect(lastPrompt(engine)).toBe("One line\nand another");
}, 15_000);

test("on a touch device the return key adds a line and the button sends, and the text is large enough not to be zoomed", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const page = await signedIn(engine, { viewport: phone, hasTouch: true, isMobile: true });
  const message = field(page);
  await message.waitFor();
  expect(await message.getAttribute("enterkeyhint")).toBe("enter");
  expect(parseFloat(await inPage<string>(message, "return getComputedStyle(element).fontSize"))).toBeGreaterThanOrEqual(
    16,
  );
  await message.tap();
  await page.keyboard.type("One line");
  await page.keyboard.press("Enter");
  await page.keyboard.type("and another");
  expect(await text(page)).toBe("One line\nand another");
  expect(asked(engine)).toHaveLength(1);

  engine.provider.script({ chunks: ["Done."] });
  await button(page, "Send").tap();
  await title(page, 2, "One line and another").waitFor();
  expect(await text(page)).toBe("");
  // The keyboard stays in the field, so the on-screen keyboard stays up.
  await focused(message);
  await engine.row(thread, (row) => row.state === "idle" && row.lastLine === "Done.");
  expect(lastPrompt(engine)).toBe("One line\nand another");
});

test("pasted rich text arrives as plain text, and pasted lines stay lines and are sent without a stray line break", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const page = await newPage(browser, { permissions: ["clipboard-read", "clipboard-write"] });
  await page.goto(`${engine.url}/#token=${engine.token}`);
  const message = field(page);
  await message.click();
  await page.evaluate(`navigator.clipboard.write([
    new ClipboardItem({
      "text/html": new Blob(
        ['<h2>Rich</h2><p><b>bold</b> <i>italic</i> <a href="https://example.com">link</a></p><ul><li>item</li></ul>'],
        { type: "text/html" },
      ),
      "text/plain": new Blob(["Rich\\nbold italic link\\n\\nitem"], { type: "text/plain" }),
    }),
  ])`);
  await page.keyboard.press("ControlOrMeta+v");
  await until(
    () => text(page),
    (pasted) => pasted !== "",
  );
  expect(await text(page)).toBe("Rich\nbold italic link\n\nitem");
  expect(await elements(page)).toBe(0);
  await clear(page);

  // Lines, with a line break at the end, and one more typed after them.
  await page.evaluate(`navigator.clipboard.writeText("First line\\nSecond line\\n\\nFourth line\\n")`);
  await page.keyboard.press("ControlOrMeta+v");
  await until(
    () => text(page),
    (pasted) => pasted !== "",
  );
  await page.keyboard.press("Shift+Enter");
  expect(await elements(page)).toBe(0);
  // Every line is a line of the field, of 22 px: the four that were pasted, and an empty one for each line break
  // after them.
  expect(await inPage<number>(message, "return element.scrollHeight")).toBe(6 * 22);
  // What was pasted went in through the browser's editing: an undo takes it out, and a redo puts it back.
  const pasted = await text(page);
  await page.keyboard.press("ControlOrMeta+z");
  expect(await text(page)).not.toBe(pasted);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  expect(await text(page)).toBe(pasted);
  engine.provider.script({ chunks: ["Done."] });
  await page.keyboard.press("Enter");
  await engine.row(thread, (row) => row.state === "idle" && row.lastLine === "Done.");
  expect(lastPrompt(engine)).toBe("First line\nSecond line\n\nFourth line");
});

test("the field grows with its text, and scrolls once it is a part of the window high", async () => {
  await using engine = await start();
  await threadOf(engine);
  const page = await signedIn(engine);
  const message = field(page);
  await message.click();
  const view = page.locator("[data-view]");
  // Not while it slides in, when a box of it is a fraction of a pixel off.
  await opened(view);
  const heights = async () => ({ field: (await box(message)).height, view: (await box(view)).height });
  const empty = await heights();
  expect(empty.field).toBe(35);
  await page.keyboard.type("One");
  expect(await heights()).toEqual(empty);
  for (const line of ["Two", "Three"]) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(line);
  }
  // Three lines of 22 px: the thread above gives the room.
  expect(await heights()).toEqual({ field: 66, view: empty.view - 31 });

  for (let line = 4; line <= 12; line++) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(`Line ${line}`);
  }
  // 16 % of the window's 800 px, and no more: the field scrolls, with the line that is typed in view.
  const full = await heights();
  expect(full.field).toBe(128);
  const scroll = await inPage<{ scrolled: number; all: number }>(
    message,
    "return { scrolled: element.scrollTop, all: element.scrollHeight }",
  );
  expect(scroll.all).toBe(264);
  // Within the space over and under the letters of a line.
  expect(scroll.scrolled).toBeGreaterThan(264 - 128 - 5);
  expect(scroll.scrolled).toBeLessThanOrEqual(264 - 128);
  // The composer is whole in the window.
  const send = await box(button(page, "Send"));
  expect(send.y + send.height).toBeLessThan(800);
  await fits(page);
});

test("a project without threads starts one: the composer creates the thread with the model and effort chosen, and sends", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const page = await signedIn(engine);
  await page.getByRole("heading", { level: 1, name: "Start a thread" }).waitFor();
  const message = field(page);
  // The keyboard is in the field, which asks what the design asks.
  await focused(message);
  expect(await placeholder(page)).toBe("What would you like to build?");
  expect(await page.getByRole("banner").innerText()).toBe("New thread");
  // The first model of the host, until one is chosen.
  expect(await chip(page).innerText()).toBe("scripted\nOff");
  expect(await chip(page).getAttribute("aria-description")).toBe("scripted, Off effort");

  // Unified compact anchored popover: segmented Effort bar on top, Model list underneath.
  await chip(page).click();
  const menu = page.getByRole("menu", { name: "Model and effort" });
  await menu.waitFor();
  await opened(menu);
  const [models, efforts] = [menu.getByRole("group", { name: "Model" }), menu.getByRole("group", { name: "Effort" })];
  expect(await models.getByRole("menuitemradio").allTextContents()).toEqual(["scripted", "title", "thinking"]);
  expect(await efforts.getByRole("menuitemradio").allTextContents()).toEqual(["Off"]);
  expect(await models.getByRole("menuitemradio", { checked: true }).allTextContents()).toEqual(["scripted"]);
  const [modelBox, effortBox, menuBox, opener] = [
    await box(models),
    await box(efforts),
    await box(menu),
    await box(chip(page)),
  ];
  expect(effortBox.y + effortBox.height).toBeLessThanOrEqual(modelBox.y);
  expect(menuBox.width).toBeLessThanOrEqual(296);
  // It opens upward, away from the foot of the window.
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(opener.y);
  await models.getByRole("menuitemradio", { name: "thinking" }).click();
  await menu.waitFor({ state: "detached" });
  // A device that has chosen nothing wants a medium effort, and a model is asked with the nearest one it has. The
  // list has the efforts of the model that is chosen.
  expect(await chip(page).innerText()).toBe("thinking\nMedium");
  await chip(page).click();
  await menu.waitFor();
  expect(await efforts.getByRole("menuitemradio").allTextContents()).toEqual([
    "Off",
    "Minimal",
    "Low",
    "Medium",
    "High",
  ]);
  await efforts.getByRole("menuitemradio", { name: "High" }).click();
  await menu.waitFor({ state: "detached" });
  expect(await chip(page).innerText()).toBe("thinking\nHigh");
  expect(engine.threads()).toEqual([]);

  // Sending creates the thread and sends the prompt: the frame is the thread's, at its address.
  await message.click();
  await page.keyboard.type("Turn the trail notes into journal entries.");
  const open = held("I’ll pair each landscape");
  engine.provider.script({ model: "thinking", ...open.reply });
  await page.keyboard.press("Enter");
  await title(page, 1, "Turn the trail notes into journal entries.").waitFor();
  await page.getByText("I’ll pair each landscape").waitFor();
  const [thread] = engine.threads();
  expect(thread).toMatchObject({ project: project.id, model: { provider: "fake", id: "thinking" }, effort: "high" });
  expect(new URL(page.url()).pathname).toBe(`/thread/${thread!.id}`);
  expect(engine.threads()).toHaveLength(1);
  expect(asked(engine)[0]).toMatchObject({ model: "thinking", reasoning_effort: "high" });
  expect(await text(page)).toBe("");
  expect(await placeholder(page)).toBe("Queue a follow-up…");
  expect(await chip(page).innerText()).toBe("thinking\nHigh");
  open.release();
  await engine.row(thread!, (row) => row.state === "idle");

  // "New thread" of the menu starts another one in the project, with Settings' model and effort of new threads, which
  // the host has: what was chosen for the last one does not hold. The keyboard is in the field.
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "New thread" }).click();
  await page.getByRole("heading", { level: 1, name: "Start a thread" }).waitFor();
  expect(new URL(page.url()).pathname).toBe(`/project/${project.id}/new`);
  await focused(message);
  expect(await chip(page).innerText()).toBe("scripted\nOff");
  // Changed in Settings, on any device: at once, and after the page is loaded again.
  await engine.sync.updateSettings({ defaultModel: { provider: "fake", id: "thinking" }, effort: "high" });
  await chip(page).getByText("thinking").waitFor();
  expect(await chip(page).innerText()).toBe("thinking\nHigh");
  await page.reload();
  await page.getByRole("heading", { level: 1, name: "Start a thread" }).waitFor();
  expect(await chip(page).innerText()).toBe("thinking\nHigh");
  // The project is named under the composer, with its folder.
  await page.getByText("Ridgeline", { exact: true }).waitFor();
  expect(await page.getByText(project.folder, { exact: true }).count()).toBe(1);

  // When the prompt cannot be sent, the thread is there, with the text still in its field, and says why.
  rmSync(project.folder, { recursive: true });
  await focused(message);
  await page.keyboard.type("This one has no folder to work in.");
  await page.keyboard.press("Enter");
  const alert = page.getByRole("alert");
  await alert.waitFor();
  expect(await alert.textContent()).toBe(`This thread's folder is missing: ${project.folder}`);
  expect(engine.threads()).toHaveLength(2);
  const second = engine.threads().find((row) => row.id !== thread!.id)!;
  expect(second).toMatchObject({ title: "", state: "idle" });
  expect(new URL(page.url()).pathname).toBe(`/thread/${second.id}`);
  expect(await text(page)).toBe("This one has no folder to work in.");
  // It is that thread's draft.
  await page.reload();
  await until(
    () => text(page),
    (draft) => draft !== "",
  );
  expect(await text(page)).toBe("This one has no folder to work in.");
  expect(asked(engine)).toHaveLength(1);

  // An address of no project says so.
  await page.goto(`${engine.url}/project/99/new`);
  await page.getByText("No such project.").waitFor();
  expect(await message.count()).toBe(0);
}, 20_000);

test("the model and the effort are a thread's own, also after a reload, and a thread whose model is gone asks for one", async () => {
  await using engine = await start();
  const one = await threadOf(engine, "Thread one");
  const two = await threadOf(engine, "Thread two");
  const page = await signedIn(engine, undefined, `/thread/${one.id}`);
  await title(page, 1, "Thread one").waitFor();
  // The helper's threads ask for an effort that their model does not have: the button names the one it gets.
  expect(await chip(page).innerText()).toBe("scripted\nOff");
  await choose(page, "thinking");
  await choose(page, "Low");
  expect(await chip(page).innerText()).toBe("thinking\nLow");
  await engine.row(one, (row) => row.model.id === "thinking" && row.effort === "low");
  expect(engine.threads().find((row) => row.id === two.id)).toMatchObject({ model: { id: "scripted" } });

  // Its next prompt is asked of that model with that effort.
  await field(page).click();
  await page.keyboard.type("Again");
  engine.provider.script({ model: "thinking", chunks: ["Done."] });
  await page.keyboard.press("Enter");
  await engine.row(one, (row) => row.state === "idle" && row.lastLine === "Done.");
  expect(asked(engine).at(-1)).toMatchObject({ model: "thinking", reasoning_effort: "low" });

  // The other thread has its own, and each has it after the page is loaded again.
  await page.goto(`${engine.url}/thread/${two.id}`);
  await title(page, 1, "Thread two").waitFor();
  expect(await chip(page).innerText()).toBe("scripted\nOff");
  await page.goto(`${engine.url}/thread/${one.id}`);
  await title(page, 1, "Thread one").waitFor();
  expect(await chip(page).innerText()).toBe("thinking\nLow");

  // A thread whose model the host no longer has says so, and sends nothing before one is chosen.
  const gone = await engine.sync.createThread({
    project: one.project,
    model: { provider: "fake", id: "retired" },
    effort: "high",
  });
  await page.goto(`${engine.url}/thread/${gone.id}`);
  await page.getByText("This thread's model, retired, is no longer there. Choose another one.").waitFor();
  expect(await chip(page).innerText()).toBe("Choose a model");
  const before = asked(engine).length;
  await field(page).click();
  await page.keyboard.type("Hello");
  expect(await button(page, "Send").isDisabled()).toBe(true);
  await page.keyboard.press("Enter");
  expect(await text(page)).toBe("Hello");
  await choose(page, "thinking");
  // The effort it had, which this model has too.
  expect(await chip(page).innerText()).toBe("thinking\nHigh");
  expect(await page.getByText("is no longer there").count()).toBe(0);
  engine.provider.script({ model: "thinking", chunks: ["Hello."] });
  await field(page).press("Enter");
  await engine.row(gone, (row) => row.state === "idle" && row.lastLine === "Hello.");
  expect(asked(engine).slice(before)).toMatchObject([{ model: "thinking", reasoning_effort: "high" }]);
}, 20_000);

test("while the agent works, sending queues a follow-up: the queue is over the field, on every device, and its items are edited, removed and sent", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const page = await signedIn(engine);
  const other = await signedIn(engine);
  const message = field(page);
  await message.click();
  const open = held("Working on the second");
  engine.provider.script(open.reply);
  await page.keyboard.type("Second prompt");
  await page.keyboard.press("Enter");
  await page.getByText("Working on the second").waitFor();
  expect(await placeholder(page)).toBe("Queue a follow-up…");
  expect(await queued(page).count()).toBe(0);

  await page.keyboard.type("Summarize");
  expect(await button(page, "Queue follow-up").isEnabled()).toBe(true);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Use morning.webp as the cover.");
  await page.keyboard.press("Enter");
  await page.getByText("Queued · 2").waitFor();
  expect(await queue(page)).toEqual(["Summarize", "Use morning.webp as the cover."]);
  expect(await queued(page).locator("span:first-child").allTextContents()).toEqual(["1", "2"]);
  // They are not prompts of the thread yet, and the field is free again.
  expect(await page.getByRole("heading").count()).toBe(2);
  expect(await text(page)).toBe("");
  // Over the field, in the column.
  const [list, composer] = [await box(page.getByRole("list", { name: /^Queued/ })), await box(message)];
  expect(list.y + list.height).toBeLessThan(composer.y);
  // The other device has the same queue.
  await other.getByText("Queued · 2").waitFor();
  expect(await queue(other)).toEqual(["Summarize", "Use morning.webp as the cover."]);

  // Editing takes the follow-up into the field, in place of the draft, which is back afterwards.
  await page.keyboard.type("A draft");
  await page.getByRole("button", { name: "Edit follow-up 2" }).click();
  await page.getByText("Editing follow-up 2").waitFor();
  expect(await text(page)).toBe("Use morning.webp as the cover.");
  await focused(message);
  expect(await queued(page).nth(1).getAttribute("data-editing")).toBe("true");
  expect(await page.getByRole("button", { name: "Send all" }).count()).toBe(0);
  expect(await button(page, "Save follow-up").isEnabled()).toBe(true);
  // Escape and Cancel leave it as it was.
  await page.keyboard.press("Escape");
  expect(await text(page)).toBe("A draft");
  await page.getByRole("button", { name: "Edit follow-up 2" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(await text(page)).toBe("A draft");
  expect(await page.getByText("Editing follow-up").count()).toBe(0);
  await page.getByRole("button", { name: "Edit follow-up 2" }).click();
  await clear(page);
  expect(await button(page, "Save follow-up").isDisabled()).toBe(true);
  await page.keyboard.type("Use sunset.webp as the cover.");
  await page.keyboard.press("Enter");
  await page.getByText("Editing follow-up").waitFor({ state: "detached" });
  expect(await text(page)).toBe("A draft");
  expect(await queue(page)).toEqual(["Summarize", "Use sunset.webp as the cover."]);
  await until(
    () => queue(other),
    (texts) => texts[1] === "Use sunset.webp as the cover.",
  );

  // Removed on the other device, it is gone on this one. One that was being edited here leaves the field.
  await page.getByRole("button", { name: "Edit follow-up 1" }).click();
  expect(await text(page)).toBe("Summarize");
  await other.getByRole("button", { name: "Remove follow-up 1" }).click();
  await page.getByText("Queued · 1").waitFor();
  expect(await queue(page)).toEqual(["Use sunset.webp as the cover."]);
  await page.getByRole("alert").getByText("The follow-up you were editing is no longer queued.").waitFor();
  expect(await text(page)).toBe("A draft");

  // "Send all" hands them to the work under way, and each says so until it is taken in.
  await clear(page);
  await page.keyboard.type("Make the caption shorter.");
  await page.keyboard.press("Enter");
  await page.getByText("Queued · 2").waitFor();
  await page.getByRole("button", { name: "Send all" }).click();
  await queued(page).nth(1).getByText("Sending").waitFor();
  expect(await queued(page).getByText("Sending").count()).toBe(2);
  expect(await page.getByRole("button", { name: "Send all" }).count()).toBe(0);
  await until(
    () => queued(other).getByText("Sending").count(),
    (count) => count === 2,
  );

  // The reply ends: both are prompts of the thread, answered in one reply, and the queue is gone.
  engine.provider.script({ chunks: ["Both are done."] });
  open.release();
  await page.getByText("Both are done.").waitFor();
  await title(page, 2, "Make the caption shorter.").waitFor();
  expect(await page.getByRole("heading").allTextContents()).toEqual([
    "First prompt",
    "Second prompt",
    "Use sunset.webp as the cover.",
    "Make the caption shorter.",
  ]);
  await page.getByText(/^Queued/).waitFor({ state: "detached" });
  await engine.row(thread, (row) => row.state === "idle");
  expect(await placeholder(page)).toBe("Ask a follow-up…");
  expect(asked(engine).at(-1)!.messages.slice(-2)).toEqual([
    { role: "user", content: "Use sunset.webp as the cover." },
    { role: "user", content: "Make the caption shorter." },
  ]);
  expect(asked(engine)).toHaveLength(3);
  await other.getByText(/^Queued/).waitFor({ state: "detached" });
}, 25_000);

test("while the agent works and the field is empty the button is Stop, which keeps the partial reply and the queue", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const page = await signedIn(engine);
  const message = field(page);
  await message.click();
  const open = held("The first half of a reply");
  engine.provider.script(open.reply);
  await page.keyboard.type("Second prompt");
  expect(await button(page, "Send").isEnabled()).toBe(true);
  await page.keyboard.press("Enter");
  await page.getByText("The first half of a reply").waitFor();

  // Stop while there is nothing to send, and the button that queues while there is.
  const stop = button(page, "Stop");
  await stop.waitFor();
  expect(await stop.locator("svg").getAttribute("class")).toContain("lucide-square");
  await page.keyboard.type("Then this");
  await button(page, "Queue follow-up").waitFor();
  expect(await stop.count()).toBe(0);
  await page.keyboard.press("Enter");
  await page.getByText("Queued · 1").waitFor();
  await stop.waitFor();
  await page.keyboard.type(" ");
  expect(await stop.count()).toBe(1);

  await stop.click();
  const reply = page.locator("[data-reply]").last();
  await page.locator('[data-reply="stopped"]').waitFor();
  expect(await reply.locator(".prose").innerText()).toBe("The first half of a reply");
  expect(await reply.getByText("Stopped", { exact: true }).count()).toBe(1);
  expect(await engine.row(thread, (row) => row.state !== "working")).toMatchObject({ state: "stopped" });
  // The button sends again, the keyboard is still in the field, and the follow-up waits on.
  await button(page, "Send").waitFor();
  await focused(message);
  expect(await placeholder(page)).toBe("");
  await clear(page);
  expect(await placeholder(page)).toBe("Ask a follow-up…");
  expect(await queue(page)).toEqual(["Then this"]);
  expect(await page.getByRole("button", { name: "Send all" }).count()).toBe(0);
  open.release();
  // Nothing more of the reply arrives.
  await page.waitForTimeout(200);
  expect(await reply.locator(".prose").innerText()).toBe("The first half of a reply");
  expect(asked(engine)).toHaveLength(2);
});

test("a draft is kept for each thread and for the thread that is started, across navigation and a reload, until it is sent", async () => {
  await using engine = await start();
  const one = await threadOf(engine, "Thread one");
  const two = await threadOf(engine, "Thread two");
  const page = await signedIn(engine, undefined, `/thread/${one.id}`);
  await title(page, 1, "Thread one").waitFor();
  const message = field(page);
  await message.click();
  await page.keyboard.type("A draft for one");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("in two lines");

  // To the start of a new thread, which has a draft of its own, and back.
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "New thread" }).click();
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(await text(page)).toBe("");
  await focused(message);
  await page.keyboard.type("A draft for a new thread");
  await page.goBack();
  await title(page, 1, "Thread one").waitFor();
  expect(await text(page)).toBe("A draft for one\nin two lines");
  await page.goForward();
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(await text(page)).toBe("A draft for a new thread");
  await page.goBack();

  // After the page is loaded again, at once after a key.
  await title(page, 1, "Thread one").waitFor();
  await message.click();
  await page.keyboard.type("!");
  await page.reload();
  await title(page, 1, "Thread one").waitFor();
  await until(
    () => text(page),
    (draft) => draft !== "",
  );
  expect(await text(page)).toBe("A draft for one\nin two lines!");
  expect(await placeholder(page)).toBe("");
  expect(await button(page, "Send").isEnabled()).toBe(true);

  // Another thread has none, and then its own.
  await page.goto(`${engine.url}/thread/${two.id}`);
  await title(page, 1, "Thread two").waitFor();
  await message.waitFor();
  expect(await text(page)).toBe("");
  await message.click();
  await page.keyboard.type("A draft for two");
  await page.goto(`${engine.url}/thread/${one.id}`);
  await title(page, 1, "Thread one").waitFor();
  await until(
    () => text(page),
    (draft) => draft !== "",
  );
  expect(await text(page)).toBe("A draft for one\nin two lines!");

  // Sending clears it, for good.
  engine.provider.script({ chunks: ["Done."] });
  await message.press("Enter");
  await engine.row(one, (row) => row.state === "idle" && row.lastLine === "Done.");
  await page.reload();
  await title(page, 2, "A draft for one in two lines!").waitFor();
  await message.waitFor();
  expect(await text(page)).toBe("");
  const kept = (await page.evaluate(
    `Object.keys(localStorage).filter((key) => key.startsWith("slk-draft:"))`,
  )) as string[];
  expect(kept.sort()).toEqual([`slk-draft:project:${one.project}`, `slk-draft:thread:${two.id}`]);
}, 20_000);

test("the start address becomes its thread's address, and what is typed there stays with that thread", async () => {
  await using engine = await start();
  const one = await threadOf(engine, "Thread one");
  const two = await threadOf(engine, "Thread two");
  const page = await signedIn(engine);
  // The start address shows the thread that was last active, and is that thread's address from then on: it does not
  // turn to another thread that is active later.
  await title(page, 1, "Thread two").waitFor();
  expect(new URL(page.url()).pathname).toBe(`/thread/${two.id}`);
  await engine.ask(one, "More for one", "Done.");
  await engine.row(one, (row) => row.lastLine === "Done.");
  await page.waitForTimeout(200);
  expect(await title(page, 1, "Thread two").count()).toBe(1);

  await field(page).click();
  await page.keyboard.type("For thread two");
  engine.provider.script({ chunks: ["Sent to two."] });
  await page.keyboard.press("Enter");
  await engine.row(two, (row) => row.lastLine === "Sent to two.");
  expect(lastPrompt(engine)).toBe("For thread two");
});

test("while the host is away the field keeps its text and cannot send, and says so; it sends when the host is back", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const page = await signedIn(engine);
  const message = field(page);
  await message.click();
  await page.keyboard.type("Keep this");
  expect(await button(page, "Send").isEnabled()).toBe(true);

  await engine.stop({ keep: true });
  // Quietly, in the composer's row of tools.
  const reconnecting = page.getByRole("status").getByText("Reconnecting…");
  await reconnecting.waitFor();
  const [status, tools] = [await box(reconnecting), await box(chip(page))];
  expect(Math.abs(status.y + status.height / 2 - (tools.y + tools.height / 2))).toBeLessThan(2);
  expect(await button(page, "Send").isDisabled()).toBe(true);
  await page.keyboard.press("Enter");
  await page.keyboard.type(", and this");
  await page.keyboard.press("Enter");
  expect(await text(page)).toBe("Keep this, and this");

  await using again = await start({ folder: engine.folder, port: engine.port, replies: [{ chunks: ["Kept."] }] });
  await reconnecting.waitFor({ state: "detached" });
  await until(
    () => button(page, "Send").isEnabled(),
    (enabled) => enabled,
  );
  expect(await text(page)).toBe("Keep this, and this");
  await page.keyboard.press("Enter");
  await again.row(thread, (row) => row.state === "idle" && row.lastLine === "Kept.");
  expect(again.requests().at(-1)!.messages.at(-1)!.content).toBe("Keep this, and this");
  expect(await text(page)).toBe("");
}, 20_000);

test("a prompt whose answer was lost is back in the field, and leaves it once the host says that it has it", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  engine.provider.script({ chunks: ["Taken."] }, { chunks: ["Once."] });
  const page = await newPage(browser);
  // The page's connection is cut when it sends the next prompt (`request`), when the host has answered that (`answer`),
  // or after that by hand (`hold`), and stays so until `away` is over.
  let cut: "no" | "answer" | "hold" | "request" = "no";
  let away = false;
  let drop = () => {};
  let held = false;
  await page.routeWebSocket(/\/api\/ws$/, (socket) => {
    if (away) return void socket.close();
    const host = socket.connectToServer();
    let sending: number | undefined;
    drop = () => {
      [cut, away] = ["no", true];
      void host.close();
      void socket.close();
    };
    socket.onMessage((message) => {
      const { method, id } = JSON.parse(String(message)) as { method?: string; id?: number };
      if (method === "send" && cut === "request") return drop();
      if (method === "send" && (cut === "answer" || cut === "hold")) sending ??= id;
      host.send(message);
    });
    host.onMessage((message) => {
      const { type, id } = JSON.parse(String(message)) as { type: string; id?: number };
      if (type !== "answer" || id !== sending) socket.send(message);
      else if (cut === "answer") drop();
      else held = true;
    });
  });
  await page.goto(`${engine.url}/thread/${thread.id}#token=${engine.token}`);
  await title(page, 1, "First prompt").waitFor();
  const lost = page.getByRole("alert").getByText("The connection to slk was lost before it answered.");
  const back = async () => {
    away = false;
    await page.evaluate("dispatchEvent(new Event('online'))");
  };

  // Taken by the host: what was typed after it stays.
  cut = "answer";
  await field(page).click();
  await page.keyboard.type("Only once");
  await page.keyboard.press("Enter");
  await lost.waitFor();
  expect(await text(page)).toBe("Only once");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("and more");
  await back();
  await title(page, 2, "Only once").waitFor();
  await until(
    () => text(page),
    (now) => now === "and more",
  );

  // The page was closed meanwhile, which a phone does: the next one asks too.
  await clear(page);
  cut = "answer";
  await page.keyboard.type("And again");
  await page.keyboard.press("Enter");
  await lost.waitFor();
  away = false;
  await page.reload();
  await title(page, 2, "And again").waitFor();
  await until(
    () => text(page),
    (now) => now === "",
  );
  expect(asked(engine).map((request) => request.messages.at(-1)!.content)).toEqual([
    "First prompt",
    "Only once",
    "And again",
  ]);

  // Another prompt was sent while the first one's answer was waited for: that one was not sent, and stays.
  cut = "hold";
  engine.provider.script({ chunks: ["Alone."] });
  await field(page).click();
  await page.keyboard.type("Taken");
  await page.keyboard.press("Enter");
  await until(
    () => held,
    (held) => held,
  );
  await page.keyboard.type("Left");
  await page.keyboard.press("Enter");
  drop();
  await until(
    () => text(page),
    (now) => now === "Left\nTaken",
  );
  await back();
  await title(page, 2, "Taken").waitFor();
  await until(
    () => text(page),
    (now) => now === "Left",
  );
  await clear(page);

  // Not taken: it stays, and is sent by hand.
  cut = "request";
  await field(page).click();
  await page.keyboard.type("Not yet");
  await page.keyboard.press("Enter");
  await lost.waitFor();
  await back();
  await until(
    () => button(page, "Send").isEnabled(),
    (enabled) => enabled,
  );
  expect(await text(page)).toBe("Not yet");
  engine.provider.script({ chunks: ["Now."] });
  await page.keyboard.press("Enter");
  await title(page, 2, "Not yet").waitFor();
  await engine.row(thread, (row) => row.state === "idle" && row.lastLine === "Now.");
  expect(await text(page)).toBe("");
  expect(await title(page, 2, "Not yet").count()).toBe(1);
}, 30_000);

/**
 * Counts what React does, which it tells its developer tools, in production too: in `window.commits` every time it
 * changes the page, and in `window.renders` every time it renders a block of a reply. Set before the page's scripts run.
 */
const countReact = `
  window.commits = 0;
  window.renders = 0;
  const performedWork = 1;
  function visit(fiber, mounted) {
    for (; fiber; fiber = fiber.sibling) {
      const before = mounted ? null : fiber.alternate;
      if ((!before || fiber.flags & performedWork) && typeof fiber.memoizedProps?.source === "string") window.renders++;
      if (!before) visit(fiber.child, true);
      else if (fiber.child !== before.child) visit(fiber.child, false);
    }
  }
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot(id, root) {
      window.commits++;
      visit(root.current, false);
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
`;

test("typing renders nothing of the thread's document, and nothing at all after the first key", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  await engine.ask(thread, "Second prompt", "A reply.\n\nIn three blocks.\n\n- and a list");
  const page = await newPage(browser);
  await page.addInitScript(countReact);
  await page.goto(`${engine.url}/#token=${engine.token}`);
  await page.getByText("In three blocks.").waitFor();
  const message = field(page);
  await message.click();
  // The thread is read, and the page is at rest: what it loads after the first paint is there (the kept lists, the
  // menus), and React has committed nothing for a while. A fixed wait was too short on a busy machine.
  await engine.row(thread, (row) => !row.unread);
  const counts = () =>
    page.evaluate("({ commits: window.commits, renders: window.renders })") as Promise<{
      commits: number;
      renders: number;
    }>;
  await page.waitForLoadState("networkidle");
  await until(
    async () => {
      const was = (await counts()).commits;
      await page.waitForTimeout(300);
      return was === (await counts()).commits;
    },
    (quiet) => quiet,
  );
  const before = await counts();
  // The four blocks of the two replies were rendered once each.
  expect(before.renders).toBe(4);

  // The first key changes the button and the placeholder, and nothing of the document.
  await page.keyboard.type("A");
  expect(await button(page, "Send").isEnabled()).toBe(true);
  const first = await counts();
  expect(first.renders).toBe(before.renders);
  expect(first.commits).toBeGreaterThan(before.commits);

  // Every key after it changes nothing that React draws: it is not asked at all.
  await page.keyboard.type(" prompt that is typed key by key, with a second line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("and a third one.");
  // The draft is kept a moment after the last key, without a render either.
  await page.waitForTimeout(400);
  expect(await page.evaluate(`localStorage.getItem("slk-draft:thread:${thread.id}")`)).toBe(
    "A prompt that is typed key by key, with a second line\nand a third one.",
  );
  expect(await counts()).toEqual(first);
});

test("on a phone nothing of the composer is wider than the window, and it stays above the on-screen keyboard", async () => {
  await using engine = await start();
  const project = await engine.project("A project with a name that is longer than a phone is wide");
  const page = await signedIn(engine, { viewport: phone, hasTouch: true, isMobile: true });
  // Where a thread is started.
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  const message = field(page);
  await message.waitFor();
  await fits(page);
  // The keyboard is not brought up before the field is touched.
  expect(await page.evaluate("document.activeElement === document.body")).toBe(true);

  const thread = await engine.thread(project);
  const open = held("Working");
  engine.provider.script(open.reply);
  await engine.sync.send(thread.id, "A prompt");
  const long = "A follow-up that is much longer than the queue of a phone is wide, by quite a few words";
  await engine.sync.send(thread.id, long);
  await engine.sync.send(thread.id, "A short one");
  // The frame stays where it was: the thread is opened at its address.
  await page.goto(`${engine.url}/thread/${thread.id}`);
  await page.getByText("Queued · 2").waitFor();
  await fits(page);
  await message.tap();
  await page.keyboard.type(
    `${"A prompt of many words that wraps. ".repeat(6)}Donaudampfschifffahrtsgesellschaft${"x".repeat(60)}`,
  );
  await fits(page);
  // As the design's phone has it: the column's width but 12 px at each side, and the button at its right end.
  const composer = await box(message.locator(".."));
  expect(composer).toMatchObject({ x: 12, width: 366 });
  const send = await box(button(page, "Queue follow-up"));
  expect(send).toMatchObject({ width: 32, height: 32 });
  expect(send.x + send.width).toBe(12 + 366 - 11);
  await chip(page).tap();
  await page.getByRole("menu").waitFor();
  await fits(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Edit follow-up 1" }).tap();
  await page.getByText("Editing follow-up 1").waitFor();
  await fits(page);
  await page.getByRole("button", { name: "Cancel" }).tap();

  // The on-screen keyboard of iOS covers the foot of the page, and tells the page only by the visual viewport.
  const keyboard = (height: number | undefined) =>
    page.evaluate(`(() => {
      if (${height} === undefined) delete visualViewport.height;
      else Object.defineProperty(visualViewport, "height", { configurable: true, get: () => ${height} });
      visualViewport.dispatchEvent(new Event("resize"));
    })()`);
  const bottom = async () => {
    const { y, height } = await box(message.locator(".."));
    return y + height;
  };
  expect(await bottom()).toBeGreaterThan(520);
  await keyboard(520);
  expect(await bottom()).toBeLessThanOrEqual(520);
  expect(await bottom()).toBeGreaterThan(500);
  // All of the composer is above it, and the header is still at the top.
  expect((await box(page.getByRole("list", { name: /^Queued/ }))).y).toBeGreaterThan(52);
  expect((await box(page.getByRole("banner"))).y).toBe(0);
  await keyboard(undefined);
  expect(await bottom()).toBeGreaterThan(800);
});
