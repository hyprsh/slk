// A thread as a document, in the installed Google Chrome, against the host as it is built: prompts as headings and
// replies as prose, Markdown, a reply that streams, the reader's place, the reply's actions, the prompt rail, the
// title's list, long threads, and the states of a reply. Nothing in the page sends a prompt yet: the tests send
// through their own client.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright-core";
import { desktop, drawnText, fits, focused, inPage, launch, signedIn as link, newPage, phone, test } from "./chrome.ts";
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
/** A project with a thread. */
async function threadOf(engine: Engine) {
  const project = await engine.project("Ridgeline");
  return engine.thread(project);
}
/** A reply long enough that a few of them are more than a window holds. */
const long = (name: string) =>
  Array.from({ length: 8 }, (_, line) => `${name}, paragraph ${line + 1}. ${"The trail goes on. ".repeat(12)}`).join(
    "\n\n",
  );

const title = (page: Page, level: 1 | 2, name: string) => page.getByRole("heading", { level, name, exact: true });
const replies = (page: Page) => page.locator("[data-reply]");
/** Where the view is: how far it is scrolled, and how far that is from its end. */
const place = (page: Page) =>
  page.evaluate(`(() => {
    const view = document.querySelector("[data-view]");
    return { scrolled: view.scrollTop, fromEnd: view.scrollHeight - view.scrollTop - view.clientHeight };
  })()`) as Promise<{ scrolled: number; fromEnd: number }>;
const atEnd = (page: Page) =>
  until(
    () => place(page),
    ({ fromEnd }) => fromEnd < 2,
  );
/** How far below the top of the view an element is. Not while the view slides in, when that is a fraction of a pixel off. */
const below = (element: Locator) =>
  inPage<number>(
    element,
    `const view = document.querySelector("[data-view]");
    return Promise.all(view.getAnimations().map((one) => one.finished)).then(
      () => element.getBoundingClientRect().top - view.getBoundingClientRect().top,
    )`,
  );
/** Scrolls the view as a wheel does, and waits until the page has heard of it. */
async function scrollBy(page: Page, distance: number) {
  await page.evaluate(`new Promise((done) => {
    const view = document.querySelector("[data-view]");
    view.addEventListener("scroll", () => requestAnimationFrame(done), { once: true });
    view.scrollTop += ${distance};
  })`);
}
const style = (element: Locator, property: string, pseudo = "") =>
  inPage<string>(element, `return getComputedStyle(element, ${JSON.stringify(pseudo)})[${JSON.stringify(property)}]`);

test("a thread is a document: the first prompt is its title, later prompts are headings, and replies are prose", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  await engine.ask(thread, "Build a landing page for Ridgeline.", "I put the journal entries below the landscape.");
  await engine.ask(thread, "Can the mountains change?", "I kept the ridgelines fixed.\n\nOnly the light changes.");
  const page = await signedIn(engine);
  const first = title(page, 1, "Build a landing page for Ridgeline.");
  const second = title(page, 2, "Can the mountains change?");
  await second.waitFor();
  expect(await page.getByRole("heading").allTextContents()).toEqual([
    "Build a landing page for Ridgeline.",
    "Can the mountains change?",
  ]);
  for (const heading of [first, second]) expect(await style(heading, "fontFamily")).toStartWith("ui-serif");
  expect(parseFloat(await style(first, "fontSize"))).toBeGreaterThan(parseFloat(await style(second, "fontSize")));

  // Each reply is under its prompt, as paragraphs in the page's own face, without a bubble and without a picture.
  expect(await replies(page).locator("p").allTextContents()).toEqual([
    "I put the journal entries below the landscape.",
    "I kept the ridgelines fixed.",
    "Only the light changes.",
  ]);
  const reply = replies(page).first();
  expect(await style(reply, "backgroundColor")).toBe("rgba(0, 0, 0, 0)");
  expect(await style(reply.locator("p"), "fontFamily")).toStartWith("-apple-system");
  expect(await page.getByRole("main").locator("img, svg:not(button svg)").count()).toBe(0);
  expect((await second.boundingBox())!.y).toBeGreaterThan((await reply.boundingBox())!.y);

  // The column is the design's: 712 px wide, in the middle.
  const column = (await page.locator("article").boundingBox())!;
  expect(column.width).toBe(712);
  expect(column.x + column.width / 2).toBe(desktop.width / 2);
  await fits(page);
});

test("a thread has an address, the start is the thread that was last active, and an unknown thread is said to be none", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const one = await engine.thread(project);
  await engine.ask(one, "The first thread", "One.");
  const two = await engine.thread(project);
  await engine.ask(two, "The second thread", "Two.");
  const empty = await engine.thread(project);
  await engine.sync.updateThread(empty.id, { archived: true });

  const page = await signedIn(engine);
  await title(page, 1, "The second thread").waitFor();
  await page.goto(`${engine.url}/thread/${one.id}`);
  await title(page, 1, "The first thread").waitFor();
  expect(await page.getByRole("banner").getByRole("button", { name: "The first thread" }).count()).toBe(1);
  expect(await replies(page).allTextContents()).toEqual([expect.stringContaining("One.")]);

  // A thread without a prompt shows nothing yet.
  await page.goto(`${engine.url}/thread/${empty.id}`);
  await page.getByRole("banner").getByRole("button", { name: "New thread" }).waitFor();
  await page.locator("article").waitFor({ state: "attached" });
  expect(await page.getByRole("main").textContent()).toBe("");

  await page.goto(`${engine.url}/thread/nowhere`);
  await page.getByRole("main").getByText("No such thread.").waitFor();
  expect(await page.getByRole("heading").count()).toBe(0);
});

test("the page has fetched the thread's script by the time it asks for it, once, and a thread opens at its end", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  for (const name of ["One", "Two", "Three"]) await engine.ask(thread, `Prompt ${name}`, long(name));
  const page = await newPage(browser);
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await page.goto(`${engine.url}/#token=${engine.token}`);
  await title(page, 2, "Prompt Three").waitFor();
  // It was asked for with the page, before the page's own script had run and asked the host anything.
  const script = asked.findIndex((path) => /^\/assets\/thread-/.test(path));
  expect(script).toBeGreaterThanOrEqual(0);
  expect(script).toBeLessThan(asked.findIndex((path) => path.startsWith("/api/")));
  expect(asked.filter((path) => /^\/assets\/thread-/.test(path)).length).toBe(1);

  await atEnd(page);
  await page.getByText("Three, paragraph 8.").waitFor();
  expect(await page.getByText("Three, paragraph 8.").isVisible()).toBe(true);
  expect(await below(title(page, 1, "Prompt One"))).toBeLessThan(0);
});

const markdown = `# A title

## Choosing a scene

### A detail

I kept the *ridgelines* fixed and changed **only the light**, with \`sceneAt(hour)\`.
See [the notes](https://example.com/notes "Trail notes") or https://example.com/bare.

- one
- two
  - nested

1. first
2. second

> A quote from the trail.

---

Hard to follow: [a script](javascript:window.followed=1), [a file](./index.html) and [mail](mailto:user@example.com).

| Image | Local time |
| --- | --- |
| morning.webp | 05:00 |

- [ ] a task
- [x] a task that is done

A note[^1] and a ~~struck~~ word.

[^1]: The footnote.
`;

test("a reply's Markdown is headings, emphasis, lists, links, quotes and code, and what is richer does not break it", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  await engine.ask(thread, "Show me everything", markdown);
  const page = await signedIn(engine);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const reply = replies(page);
  await reply.getByRole("button", { name: "Source 1" }).waitFor();

  // The prompt is the document's only title: a reply's headings begin at the third level.
  expect(await page.getByRole("heading", { level: 1 }).allTextContents()).toEqual(["Show me everything"]);
  expect(await page.getByRole("heading", { level: 2 }).count()).toBe(0);
  // The parser's heading over the footnotes is not there: they are chips and sources.
  expect(await reply.locator("h3").allTextContents()).toEqual(["A title", "Choosing a scene"]);
  expect(await reply.locator("h4").allTextContents()).toEqual(["A detail"]);
  expect(await style(reply.locator("h3").first(), "fontSize")).toBe("18px");

  expect(await reply.locator("em").allTextContents()).toEqual(["ridgelines"]);
  expect(await reply.locator("strong").allTextContents()).toEqual(["only the light"]);
  expect(await reply.locator("p code").allTextContents()).toEqual(["sceneAt(hour)"]);
  expect(await style(reply.locator("p code"), "fontFamily")).toStartWith("ui-monospace");
  expect(await reply.locator("ul:not(ul ul) > li").count()).toBe(4);
  expect(await reply.locator("ul ul > li").allTextContents()).toEqual(["nested"]);
  expect(await style(reply.locator("ul").first(), "listStyleType")).toBe("disc");
  expect(await reply.locator(".prose > ol > li").allTextContents()).toEqual(["first", "second"]);
  expect(await style(reply.locator("ol").first(), "listStyleType")).toBe("decimal");
  expect(await reply.locator("blockquote").allTextContents()).toEqual(["A quote from the trail."]);
  expect(await style(reply.locator("blockquote"), "fontStyle")).toBe("italic");
  expect(await reply.locator("hr").count()).toBe(1);

  // A link opens in a new tab that knows nothing of this page, and only one to the web or to mail is a link at all.
  const links = await inPage<string[][]>(
    reply.locator("a"),
    `return elements.map((a) => [a.textContent, a.getAttribute("href"), a.target, a.rel, a.title])`,
    true,
  );
  expect(links).toEqual([
    ["the notes", "https://example.com/notes", "_blank", "noreferrer noopener", "Trail notes"],
    ["https://example.com/bare", "https://example.com/bare", "_blank", "noreferrer noopener", ""],
    ["mail", "mailto:user@example.com", "_blank", "noreferrer noopener", ""],
  ]);
  await reply.getByText("Hard to follow: a script, a file and mail.").waitFor();

  // What the rich content draws (test/rich-page.test.ts) does not break the rest.
  expect(await reply.locator("td").allTextContents()).toEqual(["morning.webp", "05:00"]);
  expect(await reply.locator("input[type=checkbox]").count()).toBe(2);
  expect(await reply.locator("del").allTextContents()).toEqual(["struck"]);
  expect(await page.evaluate("window.followed")).toBeUndefined();
  expect(errors).toEqual([]);
  await fits(page);
});

test("raw HTML in a reply is shown as text and does nothing", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const html = [
    'Inline <script>window.ran = 1</script> and <img src=x onerror="window.ran = 2"> and <b onmouseover="window.ran = 3">bold</b>.',
    '<div onclick="window.ran = 4">\n<script>window.ran = 5</script>\n<style>main { display: none }</style>\n</div>',
    '<iframe src="https://frames.example/"></iframe>',
    '<a href="javascript:window.ran = 6">a link</a>',
    '<svg onload="window.ran = 7"></svg> &lt;script&gt;window.ran = 8&lt;/script&gt;',
  ];
  await engine.ask(thread, "Try to run something", html.join("\n\n"));
  const page = await signedIn(engine);
  const reply = replies(page);
  await reply.getByText("a link").waitFor();
  const text = (await drawnText(reply.locator(".prose"))).replace(/\s+/g, " ");
  for (const tag of [
    "<script>window.ran = 1</script>",
    '<img src=x onerror="window.ran = 2">',
    '<b onmouseover="window.ran = 3">bold</b>',
    '<div onclick="window.ran = 4">',
    "<style>main { display: none }</style>",
    '<iframe src="https://frames.example/"></iframe>',
    '<a href="javascript:window.ran = 6">a link</a>',
    '<svg onload="window.ran = 7"></svg>',
  ]) {
    expect(text).toContain(tag);
  }
  // None of it is an element: the reply holds paragraphs of text alone, and one link, which is the address that is
  // written out in one of them.
  expect(
    await inPage(reply.locator(".prose :not(p)"), "return elements.map((element) => element.outerHTML)", true),
  ).toEqual([
    '<a href="https://frames.example/" target="_blank" rel="noreferrer noopener">https://frames.example/</a>',
  ]);
  await reply.getByText("bold").hover();
  await reply.getByText("a link").click();
  expect(await page.evaluate("window.ran")).toBeUndefined();
  expect(await page.getByRole("main").isVisible()).toBe(true);
});

test("an image of the web is a link and is not loaded, and any other is asked of the host alone, which shows its description when it has no picture", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const reply = [
    "![The morning scene](https://images.example/morning.webp?thread=secret)",
    "![](http://images.example/unnamed.png)",
    "![A chart](./charts/day.png) ![Inline](data:image/gif;base64,R0lGODlhAQABAAAAACw=) ![Other host](//images.example/x.png)",
  ];
  await engine.ask(thread, "Show me the scenes", reply.join("\n\n"));
  const page = await newPage(browser);
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto(`${engine.url}/#token=${engine.token}`);
  await replies(page).getByText("A chart").waitFor();
  const links = await inPage<string[][]>(
    replies(page).locator("a"),
    `return elements.map((a) => [a.textContent, a.getAttribute("href"), a.target, a.rel])`,
    true,
  );
  expect(links).toEqual([
    ["The morning scene", "https://images.example/morning.webp?thread=secret", "_blank", "noreferrer noopener"],
    ["http://images.example/unnamed.png", "http://images.example/unnamed.png", "_blank", "noreferrer noopener"],
  ]);
  await replies(page).getByText("A chart Inline Other host").waitFor();
  expect(await page.locator("main img, main picture, main [style*=url]").count()).toBe(0);
  // Everything the page asked for is the host's own: the paths as pictures of the thread's folder, which it has
  // none of. The parser drops the `data:` address.
  await page.waitForTimeout(200);
  expect(requests.filter((url) => !url.startsWith(engine.url))).toEqual([]);
  expect(
    requests.flatMap((url) =>
      url.includes("/api/file?") ? [new URL(url).searchParams.get("path")] : /\.(png|webp|gif)/.test(url) ? [url] : [],
    ),
  ).toEqual(["./charts/day.png", "//images.example/x.png"]);
});

const scene = `export function sceneAt(hour: number) {
  if (hour >= 5 && hour < 11) return "morning";
  return "sunset"; // the rest of the day
}`;

test("a code block is a card with the file's name, the colours of its language and a button that copies it", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const wide = `const line = "${"a very long line ".repeat(20)}";`;
  await engine.ask(
    thread,
    "Show me the code",
    `The scene:\n\n\`\`\`ts scene.ts\n${scene}\n\`\`\`\n\nAnd:\n\n\`\`\`elixir\nIO.puts("hi")\n\`\`\`\n\n\`\`\`\n${wide}\n\`\`\``,
  );
  const page = await newPage(browser, { permissions: ["clipboard-read", "clipboard-write"] });
  const scripts: string[] = [];
  page.on("request", (request) => scripts.push(new URL(request.url()).pathname));
  await page.goto(`${engine.url}/#token=${engine.token}`);
  const cards = replies(page).locator("figure");
  await cards.nth(2).waitFor();
  const card = cards.first();
  expect(await drawnText(card.locator("figcaption"))).toBe("scene.ts");
  expect(await card.locator("pre").innerText()).toBe(scene);
  expect(await style(card.locator("code"), "fontFamily")).toStartWith("ui-monospace");

  // The grammar of the one language that is shown and has one is loaded, and then the code has its colours.
  await card.locator("code span").first().waitFor();
  const colours = await inPage<string[][]>(
    card.locator("code span"),
    `return elements.map((token) => [token.textContent, getComputedStyle(token).color])`,
    true,
  );
  const [keyword, fn, type, string, comment] = [
    "rgb(159, 73, 114)",
    "rgb(54, 92, 154)",
    "rgb(175, 88, 35)",
    "rgb(34, 116, 83)",
    "rgb(135, 135, 131)",
  ];
  expect(colours.slice(0, 5)).toEqual([
    ["export", keyword],
    ["function", keyword],
    ["sceneAt", fn],
    ["number", type],
    ["if", keyword],
  ]);
  expect(colours.slice(-3)).toEqual([
    ["return", keyword],
    ['"sunset"', string],
    ["// the rest of the day", comment],
  ]);
  expect(scripts.filter((path) => /^\/assets\/(ts|python|js|shell)-/.test(path))).toEqual([
    expect.stringMatching(/^\/assets\/ts-/),
  ]);

  // A language without a grammar is named, and its code is plain. A block that names nothing has the button alone.
  expect(await cards.nth(1).locator("figcaption").innerText()).toBe("elixir");
  expect(await cards.nth(1).locator("code span").count()).toBe(0);
  expect(await cards.nth(2).locator("figcaption").innerText()).toBe("");
  // A line that is longer than the card scrolls inside it.
  expect(await inPage(cards.nth(2).locator("pre"), "return element.scrollWidth > element.clientWidth")).toBe(true);
  await fits(page, "pre");

  const copy = card.getByRole("button", { name: "Copy code" });
  await copy.click();
  await card.getByRole("button", { name: "Copied" }).waitFor();
  expect(await page.evaluate("navigator.clipboard.readText()")).toBe(scene);
  // It is the button to copy again a moment later.
  await copy.waitFor();
}, 10_000);

/**
 * Counts in `window.renders` what React renders of a reply's blocks: the text of every block that is rendered, each
 * time it is. React tells its developer tools of every commit, and of which components it ran for it (the flag
 * `PerformedWork`), in production too. Set before the page's scripts run.
 */
const countRenders = `
  window.renders = [];
  const performedWork = 1;
  function visit(fiber, mounted) {
    for (; fiber; fiber = fiber.sibling) {
      const before = mounted ? null : fiber.alternate;
      if ((!before || fiber.flags & performedWork) && typeof fiber.memoizedProps?.source === "string") {
        window.renders.push(fiber.memoizedProps.source);
      }
      // A component that was not touched has the children it had.
      if (!before) visit(fiber.child, true);
      else if (fiber.child !== before.child) visit(fiber.child, false);
    }
  }
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: (id, root) => visit(root.current, false),
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
`;

test("a reply appears as it arrives, and a block that is finished is not rendered again", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  await engine.ask(thread, "An earlier prompt", "An earlier reply.\n\nIn two blocks.");
  const page = await newPage(browser);
  await page.addInitScript(countRenders);
  await page.goto(`${engine.url}/#token=${engine.token}`);
  await replies(page).getByText("In two blocks.").waitFor();
  const renders = () => page.evaluate("window.renders") as Promise<string[]>;
  // What is there when the page opens is rendered once.
  expect(await renders()).toEqual(["An earlier reply.", "In two blocks."]);

  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const words = "the light changes with the hour of the day and the ridgelines stay where they are".split(" ");
  engine.provider.script({
    everyMs: 40,
    chunks: [
      "The first ",
      "paragraph.\n\n",
      "- one\n",
      "- two\n\n",
      "Then ",
      gates[0]!.promise,
      // A paragraph that grows by a word at a time, after two blocks that are finished.
      ...words.map((word) => `${word} `),
      gates[1]!.promise,
      "\n\n```ts\nlet a = 1;\n",
      "let b = 2;\n",
      gates[2]!.promise,
      "```\n\nThe end.",
    ],
  });
  await engine.sync.send(thread.id, "Write slowly");
  await title(page, 2, "Write slowly").waitFor();
  const reply = replies(page).last();
  const paragraphs = reply.locator(".prose > p");

  // The text is there before the reply has ended, with the caret of a reply that is being written after it.
  await paragraphs.getByText("Then").waitFor();
  expect(await reply.getAttribute("data-reply")).toBe("writing");
  expect(await paragraphs.allTextContents()).toEqual(["The first paragraph.", "Then"]);
  expect(await reply.locator("li").allTextContents()).toEqual(["one", "two"]);
  expect(await style(paragraphs.last(), "animationName", "::after")).toBe("caret");
  // The elements of the finished blocks are marked, to see that they stay the same ones.
  await inPage(
    reply.locator(".prose > :is(p, ul)"),
    "for (const block of elements.slice(0, 2)) block.kept = true",
    true,
  );
  const before = await renders();

  gates[0]!.resolve();
  await paragraphs.getByText("where they are").waitFor();
  expect(await paragraphs.last().textContent()).toBe(`Then ${words.join(" ")}`);
  const grown = (await renders()).slice(before.length);
  // Every render since was of the paragraph that grew, and of nothing before it. It was rendered more than a few
  // times, so the count is of something, and never more than once for a chunk.
  expect(grown.length).toBeGreaterThan(5);
  expect(grown.length).toBeLessThanOrEqual(words.length);
  for (const source of grown) expect(source).toStartWith("Then ");

  gates[1]!.resolve();
  await reply.locator("figure").getByText("let b = 2;").waitFor();
  expect(await reply.getAttribute("data-reply")).toBe("writing");
  gates[2]!.resolve();
  await paragraphs.getByText("The end.").waitFor();
  await engine.row(thread, (row) => row.state === "idle");
  await page.locator('[data-reply="done"]').nth(1).waitFor();
  expect(await style(paragraphs.last(), "content", "::after")).toBe("none");

  // No block was rendered twice with the same text: one that is finished was never rendered again.
  const all = await renders();
  expect(new Set(all).size).toBe(all.length);
  expect(all.filter((source) => /^(An earlier|In two|The first paragraph\.$|- one\n- two$)/.test(source))).toEqual([
    "An earlier reply.",
    "In two blocks.",
    "The first paragraph.",
    "- one\n- two",
  ]);
  expect(
    await inPage(reply.locator(".prose > *"), "return elements.map((block) => block.kept === true)", true),
  ).toEqual([true, true, false, false, false]);
}, 20_000);

test("new text does not move what is read: at the end the view follows, anywhere else it stays, and Jump to latest goes back", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  for (const name of ["One", "Two"]) await engine.ask(thread, `Prompt ${name}`, long(name));
  const page = await signedIn(engine);
  await title(page, 2, "Prompt Two").waitFor();
  await atEnd(page);
  const jump = page.getByRole("button", { name: "Jump to latest" });
  expect(await jump.count()).toBe(0);

  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const part = (name: string) =>
    Array.from({ length: 12 }, (_, line) => `${name} ${line + 1}. ${"It goes on. ".repeat(20)}\n\n`);
  engine.provider.script({
    everyMs: 10,
    chunks: [
      ...part("Start"),
      gates[0]!.promise,
      ...part("Middle"),
      gates[1]!.promise,
      ...part("End"),
      gates[2]!.promise,
      "Done.",
    ],
  });
  await engine.sync.send(thread.id, "Prompt Three");

  // At the end: the view follows the reply, whose newest text is in it.
  await page.getByText("Start 12.").waitFor();
  await atEnd(page);
  expect(await page.getByText("Start 12.").isVisible()).toBe(true);
  expect(await jump.count()).toBe(0);

  // Scrolled away: what is read stays where it is while the reply grows under it.
  await scrollBy(page, -700);
  const read = page.getByText("Start 3.");
  const [at, { scrolled }] = [await below(read), await place(page)];
  expect(at).toBeGreaterThan(0);
  await jump.waitFor();
  gates[0]!.resolve();
  await page.getByText("Middle 12.").waitFor({ state: "attached" });
  expect(await below(read)).toBe(at);
  expect((await place(page)).scrolled).toBe(scrolled);
  expect((await place(page)).fromEnd).toBeGreaterThan(1500);

  // The design's button: 29 px square, with an arrow. It goes to the end, where the view follows again.
  expect(await jump.boundingBox()).toMatchObject({ width: 29, height: 29 });
  await jump.click();
  await atEnd(page);
  await jump.waitFor({ state: "detached" });
  gates[1]!.resolve();
  await page.getByText("End 12.").waitFor();
  await atEnd(page);
  expect(await page.getByText("End 12.").isVisible()).toBe(true);

  // A little away from the end is away too, without the button: the view does not go back by itself.
  await scrollBy(page, -40);
  gates[2]!.resolve();
  await engine.row(thread, (row) => row.state === "idle");
  await page.getByText("Done.").waitFor({ state: "attached" });
  expect((await place(page)).fromEnd).toBeGreaterThan(30);
  expect(await jump.count()).toBe(0);
}, 20_000);

test("the view stays at the end when the browser moves it, as it does when the keyboard closes while a prompt arrives", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  for (const name of ["One", "Two"]) await engine.ask(thread, `Prompt ${name}`, long(name));
  const page = await newPage(browser);
  // The slide of a thread that opens, slowed down so that it is under way until the test ends it.
  await page.addInitScript(`
    const slow = new CSSStyleSheet();
    slow.replaceSync("[data-view], [data-view] * { animation-duration: 60s !important }");
    document.adoptedStyleSheets = [slow];
  `);
  await page.goto(`${engine.url}/thread/${thread.id}#token=${engine.token}`);
  await title(page, 2, "Prompt Two").waitFor();
  await atEnd(page);
  /** Runs `change`, which moves the view, and lets the thread grow before the page hears of that scroll. */
  const moved = async (change: string) => {
    await page.evaluate(`new Promise((done) => {
      const view = document.querySelector("[data-view]");
      const last = view.querySelector("article").lastElementChild;
      ${change};
      view.scrollTop;
      last.style.minHeight = last.offsetHeight + 500 + "px";
      requestAnimationFrame(() => requestAnimationFrame(done));
    })`);
    expect((await place(page)).fromEnd).toBeLessThan(2);
  };
  await moved("for (const slide of document.getAnimations()) slide.finish()");
  // The height that the on-screen keyboard leaves (web/composer.tsx), and then all of it.
  await page.evaluate(`document.documentElement.style.setProperty("--view-height", "400px")`);
  await atEnd(page);
  await moved(`document.documentElement.style.removeProperty("--view-height")`);
  // The reader's own scroll ends it, also when the view gets taller and the thread grows at that moment.
  await page.evaluate(`document.documentElement.style.setProperty("--view-height", "500px")`);
  await atEnd(page);
  await page.evaluate(`new Promise((done) => {
    const view = document.querySelector("[data-view]");
    document.documentElement.style.setProperty("--view-height", "520px");
    view.scrollTop -= 300;
    view.querySelector("article").lastElementChild.style.minHeight = "3000px";
    requestAnimationFrame(() => requestAnimationFrame(done));
  })`);
  expect((await place(page)).fromEnd).toBeGreaterThan(300);
  await page.getByRole("button", { name: "Jump to latest" }).waitFor();
  // Back at the end after the thread got shorter, the reader can leave it again.
  await page.evaluate(`document.querySelector("article").lastElementChild.style.minHeight = ""`);
  await scrollBy(page, 10_000);
  await atEnd(page);
  await scrollBy(page, -300);
  expect((await place(page)).fromEnd).toBeGreaterThan(290);
});

test("under a reply, the pointer or the keyboard shows a button that copies its Markdown, the time, and how long it took", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const source = "I kept the **ridgelines** fixed.\n\n- and changed `the light`";
  engine.provider.script({
    chunks: ["I kept the **ridgelines** fixed.\n\n", "- and changed `the light`"],
    everyMs: 1200,
  });
  await engine.sync.send(thread.id, "Can the mountains change?");
  await engine.row(thread, (row) => row.state === "idle");
  const options = { permissions: ["clipboard-read", "clipboard-write"], locale: "en-GB", timezoneId: "Europe/Berlin" };
  const page = await signedIn(engine, options);
  const reply = replies(page);
  const copy = reply.getByRole("button", { name: "Copy reply" });
  await copy.waitFor();
  const actions = reply.locator("time").locator("xpath=../../..");
  const shown = (opacity: string) =>
    until(
      () => style(actions, "opacity"),
      (now) => now === opacity,
    );
  await page.mouse.move(5, 5);
  await shown("0");

  await reply.hover();
  await shown("1");
  // The time the reply ended, to the minute, and what the design calls how long it took: over a second here.
  expect(await actions.innerText()).toMatch(/^Copy\n\d\d:\d\d\n·\nTook 1\.\ds$/);
  const time = actions.locator("time");
  expect(await time.getAttribute("title")).toMatch(/^\d\d? \w{3} · \d\d:\d\d:\d\d$/);
  const ended = Date.parse((await time.getAttribute("datetime"))!);
  expect(Math.abs(Date.now() - ended)).toBeLessThan(60_000);
  expect(await copy.getAttribute("aria-description")).toMatch(/^Completed \d\d? \w{3} · \d\d:\d\d:\d\d · Took 1\.\ds$/);
  await copy.click();
  await reply.getByRole("button", { name: "Copied" }).waitFor();
  expect(await actions.innerText()).toStartWith("Copied");
  expect(await page.evaluate("navigator.clipboard.readText()")).toBe(source);

  // By the keyboard: the button is reached with Tab, and is shown while the keyboard is at it.
  await page.mouse.move(5, 5);
  await page.evaluate("document.activeElement.blur()");
  await shown("0");
  await page.evaluate(`navigator.clipboard.writeText("")`);
  for (let presses = 0; presses < 20 && !(await inPage(copy, "return element === document.activeElement")); presses++) {
    await page.keyboard.press("Tab");
  }
  await focused(copy);
  await shown("1");
  await page.keyboard.press("Enter");
  await until(
    () => page.evaluate("navigator.clipboard.readText()"),
    (text) => text === source,
  );

  // Where nothing hovers, the line is there.
  const touch = await signedIn(engine, { viewport: phone, hasTouch: true, isMobile: true });
  const line = replies(touch).locator("time").locator("xpath=../../..");
  await line.waitFor();
  expect(await style(line, "opacity")).toBe("1");
  await fits(touch);
}, 20_000);

test("the prompt rail has a dot for every prompt, shows a prompt and its time, and goes to it", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  for (const name of ["One", "Two", "Three"]) await engine.ask(thread, `Prompt ${name}`, long(name));
  const page = await signedIn(engine, { locale: "en-GB", timezoneId: "Europe/Berlin" });
  const rail = page.getByRole("navigation", { name: "Your prompts" });
  const dots = rail.getByRole("button");
  await dots.nth(2).waitFor();
  expect(await inPage(dots, `return elements.map((dot) => dot.getAttribute("aria-label"))`, true)).toEqual([
    "Go to prompt 1: Prompt One",
    "Go to prompt 2: Prompt Two",
    "Go to prompt 3: Prompt Three",
  ]);
  // At the left edge, in the middle of the window's height. The dot of the prompt in view is the darker one.
  const box = (await rail.boundingBox())!;
  expect(box.x).toBe(22);
  expect(box.y + box.height / 2).toBeCloseTo(desktop.height / 2, 0);
  const current = () =>
    inPage<(string | null)[]>(dots, `return elements.map((dot) => dot.getAttribute("aria-current"))`, true);
  const colours = () =>
    inPage<string[]>(dots.locator("span"), `return elements.map((dot) => getComputedStyle(dot).backgroundColor)`, true);
  await atEnd(page);
  await until(current, (now) => now[2] === "location");
  expect(await current()).toEqual([null, null, "location"]);
  await until(colours, (now) => now[2] === "rgb(115, 115, 112)");
  expect(new Set((await colours()).slice(0, 2)).size).toBe(1);
  expect((await colours())[0]).not.toBe("rgb(115, 115, 112)");

  // Under the pointer: the prompt, and when it was sent.
  const label = page.locator("[data-slot=tooltip-content]");
  await dots.nth(1).hover();
  await label.waitFor();
  expect(await label.innerText()).toMatch(/^\d\d? \w{3} · \d\d:\d\d:\d\d\n+Prompt Two$/);
  expect((await label.boundingBox())!.x).toBeGreaterThan(box.x + box.width);
  await fits(page);
  await page.mouse.move(600, 300);
  await label.waitFor({ state: "detached" });

  // A press goes to the prompt: it is at the top of the view, under the space the design leaves there.
  await dots.nth(1).click();
  await until(
    () => below(title(page, 2, "Prompt Two")),
    (top) => Math.abs(top - 30) < 2,
  );
  await until(current, (now) => now[1] === "location");
  expect(await current()).toEqual([null, "location", null]);

  // By the keyboard: the dot's label shows while the keyboard is at it, and Enter goes to its prompt.
  await page.mouse.move(600, 300);
  await label.waitFor({ state: "detached" });
  await page.keyboard.press("Shift+Tab");
  await focused(dots.nth(0));
  await label.getByText("Prompt One").waitFor();
  await page.keyboard.press("Enter");
  await until(
    () => place(page),
    ({ scrolled }) => scrolled === 0,
  );
  await until(current, (now) => now[0] === "location");

  // Without room for it, there is no rail.
  await page.setViewportSize(phone);
  await rail.waitFor({ state: "hidden" });
  await fits(page);
}, 20_000);

test("the title lists the thread's prompts, and goes to one", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const names = ["One", "Two", "Three"];
  for (const name of names)
    await engine.ask(thread, `Prompt ${name} ${"with many words ".repeat(name === "Two" ? 12 : 0)}`.trim(), long(name));
  const page = await signedIn(engine);
  await title(page, 2, "Prompt Three").waitFor();
  await atEnd(page);
  const button = page.getByRole("banner").getByRole("button", { name: "Prompt One" });
  await button.click();
  const items = page.getByRole("menuitem");
  await items.nth(2).waitFor();
  expect((await items.allInnerTexts()).map((text) => text.replace(/\s+/g, " "))).toEqual([
    "1 Prompt One",
    `2 Prompt Two ${"with many words ".repeat(12).trim()}`,
    "3 Prompt Three",
  ]);
  // A long prompt is cut short in the list, which is under the title, in the middle.
  const menu = (await page.getByRole("menu").boundingBox())!;
  expect(menu.width).toBeLessThanOrEqual(340);
  const under = (await button.boundingBox())!;
  expect(menu.y).toBeGreaterThan(under.y + under.height);
  expect(menu.x + menu.width / 2).toBeCloseTo(under.x + under.width / 2, 0);
  expect(await inPage(items.nth(1).locator("span").last(), "return element.scrollWidth > element.clientWidth")).toBe(
    true,
  );
  await fits(page);

  await items.nth(1).click();
  await page.getByRole("menu").waitFor({ state: "detached" });
  await until(
    () => below(page.getByRole("heading", { level: 2, name: /^Prompt Two/ })),
    (top) => Math.abs(top - 30) < 2,
  );

  // By the keyboard: the button is at the keyboard again, Enter opens the list at the first prompt, which Enter goes to.
  await focused(page.getByRole("banner").getByRole("button", { name: "Prompt One" }));
  await page.keyboard.press("Enter");
  await focused(items.first());
  await page.keyboard.press("Enter");
  await until(
    () => place(page),
    ({ scrolled }) => scrolled === 0,
  );
}, 20_000);

test("a long thread holds the newest entries and loads the earlier ones near the top, where what is read stays in place", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const prompts = Array.from({ length: 60 }, (_, index) => `Prompt ${index + 1}`);
  for (const prompt of prompts) {
    // New instructions are an entry of their own. After it the newest 50 entries begin with a reply, not with a prompt.
    if (prompt === "Prompt 60") writeFileSync(join(thread.folder, "AGENTS.md"), "Answer briefly.");
    await engine.ask(thread, prompt, `${prompt} is answered. ${"The trail goes on. ".repeat(30)}`);
  }
  const page = await signedIn(engine);
  await title(page, 2, "Prompt 60").waitFor();
  await atEnd(page);
  const headings = page.getByRole("heading");
  // The host sends the newest 50 entries, which are the newest 25 prompts with their replies.
  const held = await headings.allTextContents();
  expect(held).toEqual(prompts.slice(-held.length));
  expect(held.length).toBeLessThan(30);
  // A reply whose prompt is not loaded is not shown: every reply is under its prompt.
  expect(await replies(page).count()).toBe(held.length);
  expect(await page.locator("article > :nth-child(2)").textContent()).toBe(held[0]!);
  // The rail has more dots than it has room for, and has the dot of the prompt in view in its own view.
  const rail = page.getByRole("navigation", { name: "Your prompts" });
  const dot = rail.locator("[aria-current]");
  await dot.waitFor();
  const [railBox, dotBox] = [(await rail.boundingBox())!, (await dot.boundingBox())!];
  expect(await inPage(rail, "return element.scrollHeight > element.clientHeight")).toBe(true);
  expect(dotBox.y + dotBox.height).toBeLessThanOrEqual(railBox.y + railBox.height + 0.5);
  expect(await dot.getAttribute("aria-label")).toBe("Go to prompt 24: Prompt 60");
  expect(await page.getByRole("heading", { level: 1 }).count()).toBe(0);
  const more = page.getByRole("button", { name: "Load earlier" });
  expect(await more.count()).toBe(1);
  // What is off screen is left to the browser to draw when it comes near.
  expect(await style(replies(page).first(), "contentVisibility")).toBe("auto");
  expect(await style(replies(page).first(), "containIntrinsicSize")).toBe("auto 240px");

  // At the top, the earlier entries arrive, and the prompt that is read does not move while they do.
  const oldest = title(page, 2, held[0]!);
  // Once the view has slid in (`below`): where it is as the view gets there, and not a moment later: each time entries take their height it is put back to
  // the nearest whole pixel, so that two such places can be more than a pixel apart (#72).
  await below(oldest);
  const at = await inPage<number>(
    oldest,
    `const view = document.querySelector("[data-view]");
    view.scrollTop = 0;
    return element.getBoundingClientRect().top - view.getBoundingClientRect().top;`,
  );
  expect(at).toBeGreaterThan(0);
  await until(
    () => headings.count(),
    (count) => count > held.length,
  );
  await page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
  expect(Math.abs((await below(oldest)) - at)).toBeLessThan(1);
  expect((await place(page)).scrolled).toBeGreaterThan(1000);

  // On to the very top, by the wheel: each turn moves what is read down by what it scrolls, and by nothing else,
  // whatever is loaded and whatever takes its height above. Then everything is there, in order, and the first prompt
  // is the document's title.
  await page.mouse.move(640, 400);
  for (let turn = 0; turn < 80 && (await page.getByRole("heading", { level: 1 }).count()) === 0; turn++) {
    const before = (await place(page)).scrolled;
    if (before === 0) {
      await until(
        async () => (await place(page)).scrolled > 0 || (await page.getByRole("heading", { level: 1 }).count()) > 0,
        Boolean,
      );
      continue;
    }
    const read = (await page.evaluate(`(() => {
      const top = document.querySelector("[data-view]").getBoundingClientRect().top;
      const heading = [...document.querySelectorAll("[data-prompt]")].find((heading) => heading.getBoundingClientRect().top >= top);
      return { id: heading.id, top: heading.getBoundingClientRect().top };
    })()`)) as { id: string; top: number };
    const scrolled = page.evaluate(
      `new Promise((done) => {
        const view = document.querySelector("[data-view]");
        view.addEventListener("scroll", () => requestAnimationFrame(() => requestAnimationFrame(() => done(true))), { once: true });
      })`,
    );
    await page.mouse.wheel(0, -500);
    await scrolled;
    await page.waitForTimeout(100);
    const moved =
      ((await page.evaluate(`document.getElementById("${read.id}").getBoundingClientRect().top`)) as number) - read.top;
    if (before >= 500 && (await place(page)).scrolled > 0) expect(Math.abs(moved - 500)).toBeLessThan(2);
  }
  await title(page, 1, "Prompt 1").waitFor();
  expect(await headings.allTextContents()).toEqual(prompts);
  expect(await replies(page).count()).toBe(prompts.length);
  await more.waitFor({ state: "detached" });
}, 40_000);

test("after a dropped connection, a marker stands where entries were missed, and loads them", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  await engine.ask(thread, "Prompt 1", "Reply 1.");
  const page = await newPage(browser);
  // The page's connection goes through the test, which can cut it and keep it cut.
  let reachable = true;
  const sockets: { close(): Promise<void> }[] = [];
  await page.routeWebSocket(/\/api\/ws$/, (socket) => {
    if (!reachable) return void socket.close();
    socket.connectToServer();
    sockets.push(socket);
  });
  await page.goto(`${engine.url}/#token=${engine.token}`);
  await title(page, 1, "Prompt 1").waitFor();

  reachable = false;
  await sockets.at(-1)!.close();
  await page.getByRole("status").getByText("Reconnecting…").waitFor();
  // More than a view holds is written meanwhile.
  const prompts = Array.from({ length: 56 }, (_, index) => `Prompt ${index + 1}`);
  for (const prompt of prompts.slice(1))
    await engine.ask(thread, prompt, `Reply ${prompt.slice(7)}. ${"It goes on. ".repeat(40)}`);
  reachable = true;
  await page.evaluate(`dispatchEvent(new Event("online"))`);
  await title(page, 2, "Prompt 56").waitFor();
  await page.getByRole("status").getByText("Reconnecting…").waitFor({ state: "detached" });

  // What the page had is there, then the marker, then the newest entries, where the view is.
  const marker = page.getByRole("button", { name: "Load what was missed" });
  await marker.waitFor({ state: "attached" });
  const headings = page.getByRole("heading");
  const now = await headings.allTextContents();
  expect(now[0]).toBe("Prompt 1");
  expect(now.slice(1)).toEqual(prompts.slice(-(now.length - 1)));
  expect(now.length).toBeLessThan(30);
  expect(
    await inPage(
      marker,
      `return element.compareDocumentPosition(document.querySelector("h2")) === Node.DOCUMENT_POSITION_FOLLOWING`,
    ),
  ).toBe(true);

  // A press of the marker loads the next of what was missed. It is far from the view, so nothing else loads it.
  await inPage(marker, "element.click()");
  const some = await until(
    () => headings.count(),
    (count) => count > now.length,
  );
  expect(some).toBeLessThan(prompts.length);
  expect(await headings.allTextContents()).toEqual([...prompts.slice(0, some - now.length + 1), ...now.slice(1)]);
  // In view, it loads by itself until nothing is missing.
  await marker.scrollIntoViewIfNeeded();
  await until(
    () => headings.count(),
    (count) => count === prompts.length,
  );
  expect(await headings.allTextContents()).toEqual(prompts);
  await marker.waitFor({ state: "detached" });
}, 40_000);

test("an unread thread that is on screen is read, but not while the page is hidden", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const other = await engine.thread(project);
  await engine.ask(other, "Another thread", "Done.");
  const thread = await engine.thread(project);
  await engine.ask(thread, "Prompt One", "Reply One.");
  expect(engine.threads().map((row) => row.unread)).toEqual([true, true]);

  // A page that cannot show the thread, because its script does not arrive, leaves it unread.
  const blank = await newPage(browser);
  await blank.route(/\/assets\/thread-/, (route) => route.abort());
  await blank.goto(`${engine.url}/#token=${engine.token}`);
  await blank.getByRole("banner").getByRole("button", { name: "Prompt One" }).waitFor();
  await blank.waitForTimeout(300);
  expect(engine.threads().map((row) => row.unread)).toEqual([true, true]);
  await blank.context().close();

  const page = await signedIn(engine);
  await title(page, 1, "Prompt One").waitFor();
  expect(await engine.row(thread, (row) => !row.unread)).toMatchObject({ unread: false });
  // Only the thread that is on screen.
  expect(engine.threads().find((row) => row.id === other.id)!.unread).toBe(true);

  // The page is hidden, as a tab in the background is: a reply that ends then stays unread.
  const visibility = (state: string) =>
    page.evaluate(`
      Object.defineProperty(document, "visibilityState", { get: () => "${state}", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    `);
  await visibility("hidden");
  await engine.ask(thread, "Prompt Two", "Reply Two.");
  await replies(page).getByText("Reply Two.").waitFor({ state: "attached" });
  await page.waitForTimeout(300);
  expect(engine.threads().find((row) => row.id === thread.id)!.unread).toBe(true);
  // Back in front, it is read.
  await visibility("visible");
  expect(await engine.row(thread, (row) => !row.unread)).toMatchObject({ unread: false });
});

test("a reply that failed keeps its text and shows its card, also after the page is loaded again", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  await engine.ask(thread, "Prompt One", "Reply One.");
  const page = await signedIn(engine);
  await title(page, 1, "Prompt One").waitFor();
  const gate = Promise.withResolvers<void>();
  engine.provider.script({ chunks: ["Half a **reply**, ", "and then", gate.promise], fail: "The prompt is too long" });
  await engine.sync.send(thread.id, "Prompt Two");
  const reply = replies(page).last();
  await reply.getByText("and then").waitFor();
  expect(await reply.getAttribute("data-reply")).toBe("writing");
  gate.resolve();
  await engine.row(thread, (row) => row.state === "failed");

  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await page.locator('[data-reply="failed"]').waitFor();
    expect(await drawnText(reply.locator(".prose > p"))).toBe("Half a reply, and then");
    expect(await reply.locator(".prose > p strong").count()).toBe(1);
    // Its card, under the text, and no caret: nothing is being written.
    await reply.getByRole("region", { name: "Out of context" }).waitFor();
    expect(await style(reply.locator(".prose > p"), "content", "::after")).toBe("none");
    // The text there is can be copied.
    expect(await reply.getByRole("button", { name: "Copy reply" }).count()).toBe(1);
    expect(await replies(page).first().getAttribute("data-reply")).toBe("done");
  }

  // The next reply is written under the next prompt, and the failed one still says that it failed, and no more.
  await engine.ask(thread, "Prompt Three", "Reply Three.");
  await replies(page).getByText("Reply Three.").waitFor();
  expect(await inPage(replies(page), `return elements.map((reply) => reply.dataset.reply)`, true)).toEqual([
    "done",
    "failed",
    "done",
  ]);
  const failed = replies(page).nth(1);
  await failed.getByRole("region", { name: "This reply failed" }).waitFor();
  expect(await failed.getByRole("button", { name: "Retry" }).count()).toBe(0);
  await failed.getByRole("button", { name: "Details" }).click();
  expect(await failed.getByRole("region", { name: "The provider's message" }).innerText()).toBe(
    "The prompt is too long",
  );
}, 10_000);

test("a stopped reply says how long it ran, also after a reload, and the last one is resumed by Resume", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  await engine.ask(thread, "Prompt One", "Reply One.");
  const page = await signedIn(engine);
  await title(page, 1, "Prompt One").waitFor();
  const stopAt = async (text: string) => {
    const gate = Promise.withResolvers<void>();
    engine.provider.script({ chunks: [text, gate.promise] });
    return gate;
  };
  const resume = (reply: Locator) => reply.getByRole("button", { name: "Resume" });
  const ran = (reply: Locator) => reply.locator(".ran");

  // Stopped, and then a prompt: the stopped reply says so, and offers nothing.
  let gate = await stopAt("Half of two");
  await engine.sync.send(thread.id, "Prompt Two");
  await replies(page).getByText("Half of two").waitFor();
  expect(await resume(replies(page).last()).count()).toBe(0);
  await engine.sync.stopThread(thread.id);
  gate.resolve();
  const two = replies(page).nth(1);
  await resume(two).waitFor();
  await engine.ask(thread, "Prompt Three", "Reply Three.");
  await replies(page).getByText("Reply Three.").waitFor();
  expect(await two.getAttribute("data-reply")).toBe("stopped");
  expect(await two.getByText("Stopped", { exact: true }).count()).toBe(1);
  expect(await resume(two).count()).toBe(0);

  // The last reply, stopped with a follow-up queued.
  gate = await stopAt("Half of four");
  await engine.sync.send(thread.id, "Prompt Four");
  await engine.sync.send(thread.id, "Prompt Five");
  await replies(page).getByText("Half of four").waitFor();
  await page.waitForTimeout(1100);
  await engine.sync.stopThread(thread.id);
  gate.resolve();
  const four = replies(page).nth(3);
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await resume(four).waitFor();
    expect(await four.getAttribute("data-reply")).toBe("stopped");
    expect(await drawnText(four.locator(".prose"))).toBe("Half of four");
    // How long it ran: from its prompt to the stop, more than the second it was held, in the line and in the actions.
    await ran(four).waitFor();
    expect(await ran(four).innerText()).toMatch(/^\d+(\.\d)?s$/);
    expect(parseFloat(await ran(four).innerText())).toBeGreaterThanOrEqual(1.1);
    expect(await four.getByRole("button", { name: "Copy reply" }).getAttribute("aria-description")).toEndWith(
      `· Took ${await ran(four).innerText()}`,
    );
    expect(await style(four.getByText("Stopped", { exact: true }), "color")).toBe("rgb(115, 115, 112)");
    expect(await resume(two).count()).toBe(0);
  }

  // Resume writes the reply anew, under its prompt, and the follow-up is answered after it.
  const again = Promise.withResolvers<void>();
  engine.provider.script({ chunks: ["The whole of four", again.promise, "."] }, { chunks: ["Reply Five."] });
  await resume(four).click();
  await four.getByText("The whole of four").waitFor();
  expect(await four.getAttribute("data-reply")).toBe("writing");
  expect(await resume(four).count()).toBe(0);
  expect(await four.getByText("Half of four").count()).toBe(0);
  again.resolve();
  await replies(page).getByText("Reply Five.").waitFor();
  expect(await four.getAttribute("data-reply")).toBe("done");
  expect(await four.locator(".prose").innerText()).toBe("The whole of four.");
  expect(await page.getByRole("heading").allTextContents()).toEqual([
    "Prompt One",
    "Prompt Two",
    "Prompt Three",
    "Prompt Four",
    "Prompt Five",
  ]);
  expect(await page.getByRole("button", { name: "Resume" }).count()).toBe(0);
}, 15_000);

test("Resume says why it was refused", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const gate = Promise.withResolvers<void>();
  engine.provider.script({ chunks: ["Half", gate.promise] });
  await engine.sync.send(thread.id, "Prompt One");
  const page = await signedIn(engine);
  await replies(page).getByText("Half").waitFor();
  await engine.sync.stopThread(thread.id);
  gate.resolve();
  const resume = page.getByRole("button", { name: "Resume" });
  await resume.waitFor();
  // The thread's folder is gone meanwhile.
  rmSync(thread.folder, { recursive: true });
  await resume.click();
  await page.getByRole("alert").getByText(`This thread's folder is missing: ${thread.folder}`).waitFor();
  expect(await resume.count()).toBe(1);
});

test("nothing of a thread is wider than a phone", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const word = "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen".repeat(3);
  await engine.ask(
    thread,
    `A prompt with a long word, ${word}, and an address: https://example.com/${"path/".repeat(30)}`,
    [
      `A reply with the word ${word} and https://example.com/${"path/".repeat(30)} and \`${"code".repeat(40)}\`.`,
      `- an item with ${word}`,
      `> a quote with ${word}`,
      `\`\`\`ts ${"folder/".repeat(12)}scene.ts\nconst line = "${"a very long line ".repeat(20)}";\n\`\`\``,
      `| ${Array.from({ length: 12 }, (_, column) => `Column ${column}`).join(" | ")} |\n|${" --- |".repeat(12)}\n| ${Array.from({ length: 12 }, () => "a cell of the table").join(" | ")} |`,
      "## A heading that is long enough to need more than one line of a phone's width, by far",
    ].join("\n\n"),
  );
  await engine.ask(thread, "A second prompt", "Done.");
  const page = await signedIn(engine, { viewport: phone, hasTouch: true, isMobile: true });
  await title(page, 2, "A second prompt").waitFor();
  await replies(page).locator("figure span").first().waitFor();
  // Code and a table that are wider scroll in a box of their own.
  await fits(page, "pre, .matrix");
  expect(await page.getByRole("navigation", { name: "Your prompts" }).isVisible()).toBe(false);
  await scrollBy(page, -2000);
  await fits(page, "pre, .matrix");
  await page.getByRole("button", { name: "Jump to latest" }).waitFor();
  await fits(page, "pre, .matrix");
  // The phone's title names the project over the thread, and lists the prompts in an anchored menu (test/phone.test.ts).
  await page
    .getByRole("banner")
    .getByRole("button", { name: /A prompt with a long word/ })
    .tap();
  await page.getByRole("menu", { name: "Your prompts" }).getByRole("menuitem", { name: /^1 / }).waitFor();
  await fits(page, "pre, .matrix");
  await page.keyboard.press("Escape");
  // Apple HIG iOS Body (17px) on phone, scaling cleanly with Dynamic Type (--type-scale).
  expect(await style(replies(page).last().locator("p"), "fontSize")).toBe("17px");
  await page.evaluate("window.slkApp.typeScale(1.2)");
  expect(parseFloat(await style(replies(page).last().locator("p"), "fontSize"))).toBeCloseTo(20.4, 1);
  await fits(page, "pre, .matrix");
});
