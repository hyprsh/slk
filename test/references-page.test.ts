// References in the installed Google Chrome, against the host as it is built: a
// prompt that names something as its heading and in the queue, the composer's colours, and the list that completes
// commands, skills, files and threads.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { inPage, launch, signedIn as link, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;

/**
 * A host with a command and a skill of the test's own home, a project with two files, a thread to name, titled
 * "Trail map interactions", and a thread to write in.
 */
async function setUp(engine: Engine) {
  mkdirSync(join(engine.home, "commands"));
  writeFileSync(
    join(engine.home, "commands", "summarize.md"),
    "---\ndescription: Summarize a conversation\n---\nSummarize it.\n",
  );
  mkdirSync(join(engine.folder, ".agents/skills/review"), { recursive: true });
  writeFileSync(
    join(engine.folder, ".agents/skills/review/SKILL.md"),
    "---\nname: review\ndescription: Review the current changes\n---\nReview them.\n",
  );
  const project = await engine.project("Ridgeline");
  writeFileSync(join(project.folder, "index.html"), "<html></html>\n");
  writeFileSync(join(project.folder, "trail notes.md"), "Notes.\n");
  const other = await engine.thread(project);
  await engine.ask(other, "Plan the map", "A plan.");
  await engine.sync.updateThread(other.id, { title: "Trail map interactions" });
  const thread = await engine.thread(project);
  return { project, other, thread };
}

const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
const text = (page: Page) => inPage<string>(field(page), "return element.textContent");
/** What the composer colours: the text of each range of the highlight, in order. */
const coloured = (page: Page) =>
  page.evaluate(
    `[...(CSS.highlights.get("slk-ref") ?? [])].sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b)).map(String)`,
  ) as Promise<string[]>;
/** Puts the caret after the first `offset` characters of the field's text, which is one text node here. */
const caret = (page: Page, offset: number) =>
  inPage(field(page), `getSelection().collapse(element.firstChild, ${offset})`);
const list = (page: Page) => page.getByRole("listbox");
const options = (page: Page) => list(page).getByRole("option");
const chosen = (page: Page) => list(page).getByRole("option", { selected: true });
/** The scripts of completion that the page asked for. */
function scripts(page: Page) {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/\/assets\/(completion|references)-/.test(request.url())) asked.push(new URL(request.url()).pathname);
  });
  return asked;
}

test("a prompt that names something is its heading as typed, drawn with its references, as are the queue and the prompts", async () => {
  await using engine = await start();
  const { other, thread, project } = await setUp(engine);
  await engine.ask(thread, `/summarize the plan in @thread:${other.id} and @index.html.`, "Summarized.");
  await engine.ask(thread, "/nothing @gone.ts, plain", "Plain.");
  const page = await link(browser, engine, {}, `/thread/${thread.id}`);
  // The command is ⌘ and a verb, the thread its title, the file its path: the full stop stays text.
  const first = page.getByRole("heading", { level: 1 });
  await first.getByText("Trail map interactions").waitFor();
  expect(await first.innerText()).toBe("Summarize the plan in Trail map interactions and index.html.");
  expect(await first.locator("svg.lucide-command").count()).toBe(1);
  const ink = await page.evaluate(`getComputedStyle(document.documentElement).getPropertyValue("--ref-ink").trim()`);
  const colours = await inPage<string[]>(
    first.locator("span"),
    "return elements.map((element) => getComputedStyle(element).color)",
    true,
  );
  expect(colours.length).toBe(3);
  expect(
    await page.evaluate(`(() => { const probe = document.createElement("i"); probe.style.color = ${JSON.stringify(ink)};
      document.body.append(probe); const colour = getComputedStyle(probe).color; probe.remove(); return colour; })()`),
  ).toBe(colours[2]!);
  // A prompt whose names led to nothing is the text as typed.
  expect(await page.getByRole("heading", { level: 2 }).innerText()).toBe("/nothing @gone.ts, plain");
  // The queue: a follow-up that names a skill and a file is drawn the same way, and edited as typed.
  const gate = Promise.withResolvers<void>();
  engine.provider.script({ chunks: ["Working", gate.promise, "."] }, { chunks: ["Reviewed."] });
  await engine.sync.send(thread.id, "Go on");
  await engine.row(thread, (row) => row.state === "working");
  await engine.sync.send(thread.id, '/review @"trail notes.md" now');
  const item = page.getByRole("list", { name: /^Queued/ }).getByRole("listitem");
  await item.locator("svg.lucide-sparkles").waitFor();
  expect(await item.locator("span").nth(1).innerText()).toBe("Review trail notes.md now");
  await page.getByRole("button", { name: "Edit follow-up 1" }).click();
  expect(await text(page)).toBe('/review @"trail notes.md" now');
  await page.getByRole("button", { name: "Cancel" }).click();
  gate.resolve();
  await page.getByRole("heading", { level: 2, name: "Review trail notes.md now", exact: true }).waitFor();
  // The phone's list of prompts draws them too.
  const narrow = await link(
    browser,
    engine,
    { viewport: phone, hasTouch: true, isMobile: true },
    `/thread/${thread.id}`,
  );
  await narrow
    .getByRole("banner")
    .getByRole("button", { name: new RegExp(project.name) })
    .tap();
  const prompts = narrow.getByRole("menu", { name: "Your prompts" });
  await prompts.locator("svg.lucide-command").waitFor();
  expect(await prompts.getByRole("menuitem", { name: /^1/ }).innerText()).toContain(
    "Summarize the plan in Trail map interactions and index.html.",
  );
});

test("the composer completes commands and skills, files and threads with the keys and the pointer, colours what it names, and sends it raw", async () => {
  await using engine = await start();
  const { other, thread } = await setUp(engine);
  await engine.ask(thread, "First", "One.");
  const page = await link(browser, engine, {}, `/thread/${thread.id}`);
  const asked = scripts(page);
  await field(page).click();
  await page.keyboard.type("Hello there");
  await page.waitForTimeout(200);
  // Nothing of it is loaded before the field has a `/` or an `@`.
  expect(asked).toEqual([]);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("/");
  await until(
    () => options(page).allInnerTexts(),
    (texts) => texts.length === 3,
  );
  expect(await list(page).getAttribute("aria-label")).toBe("Commands and skills");
  // slk's own skill is listed with the user's.
  expect((await options(page).allInnerTexts()).map((one) => one.replace(/\s+/g, " ").trim())).toEqual([
    "/summarize Summarize a conversation",
    "/house-style How long write-ups look, with tables, sources, quotes and pictures.",
    "/review Review the current changes",
  ]);
  expect(asked.some((path) => path.includes("completion-"))).toBe(true);
  // The list opens upward, over the field's box.
  const box = (await field(page).locator("xpath=..").boundingBox())!;
  const listed = (await list(page).boundingBox())!;
  expect(listed.y + listed.height).toBeLessThanOrEqual(box.y);
  // Typing narrows it, the names that begin with it first; the arrows choose and Enter puts it in, with a space.
  await page.keyboard.type("r");
  await until(
    () => chosen(page).innerText(),
    (one) => one.includes("/review"),
  );
  await page.keyboard.press("ArrowDown");
  expect(await chosen(page).innerText()).toContain("/summarize");
  await page.keyboard.press("ArrowUp");
  expect(await chosen(page).innerText()).toContain("/review");
  await page.keyboard.press("Enter");
  expect(await text(page)).toBe("/review ");
  await list(page).waitFor({ state: "detached" });
  // `@` lists the folder's files, as the host finds them, and the other threads; Tab puts a file in.
  await page.keyboard.type("the @ind");
  await until(
    () =>
      chosen(page)
        .innerText()
        .catch(() => ""),
    (one) => one.includes("index.html"),
  );
  expect(await list(page).getByRole("group", { name: "Threads" }).count()).toBe(0);
  await page.keyboard.press("Tab");
  expect(await text(page)).toBe("/review the @index.html ");
  // A path with spaces is put in quoted, and a thread by its id, chosen with the pointer.
  await page.keyboard.type("and @trail");
  const notes = options(page).filter({ hasText: "trail notes.md" });
  await notes.click();
  expect(await text(page)).toBe('/review the @index.html and @"trail notes.md" ');
  await page.keyboard.type("@Trail");
  await options(page).filter({ hasText: "Trail map interactions" }).click();
  expect(await text(page)).toBe(`/review the @index.html and @"trail notes.md" @thread:${other.id} `);
  // Escape closes the list, and leaves the text.
  await page.keyboard.type("@");
  await list(page).waitFor();
  await page.keyboard.press("Escape");
  await list(page).waitFor({ state: "detached" });
  await page.keyboard.type("x");
  expect(await list(page).count()).toBe(0);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  // What it names is coloured, and only that: the ranges follow a key typed in the middle of the text.
  expect(await coloured(page)).toEqual(["/review", "@index.html", '@"trail notes.md"', `@thread:${other.id}`]);
  await caret(page, "/review the".length);
  await page.keyboard.type("se");
  expect(await coloured(page)).toEqual(["/review", "@index.html", '@"trail notes.md"', `@thread:${other.id}`]);
  // A word typed into a reference changes it; a space splits it; deleting the space joins it again.
  await caret(page, "/review these @ind".length);
  await page.keyboard.type(" ");
  expect(await coloured(page)).toEqual(["/review", "@ind", '@"trail notes.md"', `@thread:${other.id}`]);
  await page.keyboard.press("Backspace");
  expect(await coloured(page)).toEqual(["/review", "@index.html", '@"trail notes.md"', `@thread:${other.id}`]);
  // A character before the command: it is no longer the first word.
  await caret(page, 0);
  await page.keyboard.type("x");
  expect(await coloured(page)).toEqual(["@index.html", '@"trail notes.md"', `@thread:${other.id}`]);
  await page.keyboard.press("Backspace");
  expect(await coloured(page)).toEqual(["/review", "@index.html", '@"trail notes.md"', `@thread:${other.id}`]);
  // Completed inside a word, the whole word is replaced, and the caret goes past the space after it: the list is closed.
  await caret(page, "/review these @ind".length);
  await page.keyboard.type("e");
  await until(
    () =>
      chosen(page)
        .innerText()
        .catch(() => ""),
    (one) => one.includes("index.html"),
  );
  await page.keyboard.press("Tab");
  await list(page).waitFor({ state: "detached" });
  expect(await text(page)).toBe(`/review these @index.html and @"trail notes.md" @thread:${other.id} `);
  expect(await inPage<number>(field(page), "return getSelection().focusOffset")).toBe(
    "/review these @index.html ".length,
  );
  // It is sent as typed: the thread keeps it, and the model gets what it names.
  engine.provider.script({ chunks: ["Reviewed."] });
  await caret(page, (await text(page)).length);
  await page.keyboard.press("Enter");
  await engine.row(thread, (row) => row.state === "idle" && row.lastLine === "Reviewed.");
  const got = engine.requests().at(-1)!.messages.at(-1)!.content;
  expect(JSON.stringify(got)).toContain("Review them.");
  expect(JSON.stringify(got)).toContain('<file path=\\"trail notes.md\\">');
  // The heading is drawn when the view arrives, with its references once their script has loaded: wait for it.
  const heading = "Review these index.html and trail notes.md Trail map interactions";
  await until(
    () =>
      page
        .getByRole("heading", { level: 2 })
        .last()
        .innerText()
        .catch(() => ""),
    (shown) => shown === heading,
  );
  expect(await coloured(page)).toEqual([]);
});

test("while a question waits, nothing is coloured or completed: what is sent is the answer, which names nothing", async () => {
  await using engine = await start();
  const { thread } = await setUp(engine);
  engine.provider.script(
    { chunks: [], tool: { name: "ask_user", args: { question: "Which?", options: [{ title: "A" }, { title: "B" }] } } },
    { chunks: ["Done."] },
  );
  await engine.sync.send(thread.id, "Ask me");
  await engine.row(thread, (row) => row.state === "waiting");
  const page = await link(browser, engine, {}, `/thread/${thread.id}`);
  await page.locator('[data-question="waiting"]').waitFor();
  const asked = scripts(page);
  await field(page).click();
  await page.keyboard.type("/summarize @index.html");
  await until(
    () => asked,
    (paths) => paths.some((path) => path.includes("completion-")),
  );
  await page.waitForTimeout(300);
  expect(await coloured(page)).toEqual([]);
  expect(await list(page).count()).toBe(0);
  await page.keyboard.press("Enter");
  await engine.row(thread, (row) => row.state === "idle");
  expect(JSON.stringify(engine.requests().at(-1)!.messages.at(-1)!.content)).toContain("/summarize @index.html");
});

test("on the phone the list is as wide as the field's box, says what each choice is, and a tap chooses", async () => {
  await using engine = await start();
  const { thread } = await setUp(engine);
  await engine.ask(thread, "Look at @index.html", "One.");
  const page = await link(browser, engine, { viewport: phone, hasTouch: true, isMobile: true }, `/thread/${thread.id}`);
  await field(page).tap();
  await page.keyboard.type("Look at @");
  await options(page).filter({ hasText: "index.html" }).waitFor();
  const box = (await field(page).locator("xpath=..").boundingBox())!;
  const listed = (await list(page).boundingBox())!;
  expect([Math.round(listed.x), Math.round(listed.width)]).toEqual([Math.round(box.x), Math.round(box.width)]);
  expect(listed.y + listed.height).toBeLessThanOrEqual(box.y);
  expect((await options(page).filter({ hasText: "index.html" }).innerText()).replace(/\s+/g, " ").trim()).toBe(
    "index.html File",
  );
  // The return key adds a line, as it does on the phone; a tap chooses.
  await options(page).filter({ hasText: "Trail map interactions" }).tap();
  expect(await text(page)).toMatch(/^Look at @thread:\d+ $/);
  // The return key adds a line, where a name is coloured too, and the list's icons are in the ink of a reference.
  await page.keyboard.press("Enter");
  await page.keyboard.type("and @index.html");
  const icon = options(page).filter({ hasText: "index.html" }).locator("svg").first();
  expect(await inPage<string>(icon, "return getComputedStyle(element).color")).toBe(
    await inPage<string>(
      page.getByRole("heading", { level: 1 }).locator("span").first(),
      "return getComputedStyle(element).color",
    ),
  );
  expect(await coloured(page)).toEqual([expect.stringMatching(/^@thread:\d+$/), "@index.html"]);
});
