// The rich content in the installed Google Chrome, against the host as it is built: a table
// sorted by its headers, footnotes as chips and a list of sources, boxes ticked on one device and seen on another,
// entities, paths and threads as references, a gallery that opens large with the previous and the next picture, a reply
// with definitions that streams in blocks, and the scripts each loads.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import type { Ticked } from "../host/contract.ts";
import { desktop, fits, inPage, launch, signedIn as link, newPage, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";
import { png } from "./png.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
const signedIn = (engine: Engine, path = "/", options = {}) => link(browser, engine, options, path);
const replies = (page: Page) => page.locator("[data-reply]");
const rows = (table: Locator) => table.locator("tbody tr").evaluateAll((rows) => rows.map((row) => row.textContent));

/** A property of an element's computed style. */
const style = (element: Locator, property: string) =>
  inPage<string>(element, `return getComputedStyle(element)[${JSON.stringify(property)}]`);
const lines = (...text: string[]) => text.join("\n");
const reply = (thread: string) =>
  lines(
    "We left Cedar Hollow in the fog[^1]. At Juniper Pass, the lake[^pass] &amp; the pines &mdash; &#x1F332;.",
    "",
    "> “We thought it was sky until a trout jumped.”[^pass]",
    "",
    "| Image | Size | Note |",
    "| --- | ---: | --- |",
    "| `morning.webp` | 556 kB | mist |",
    "| daylight.webp | 1,200 kB | sand |",
    "| sunset.webp | 34 kB | umber |",
    "",
    "### Before publishing",
    "",
    "- [x] Include the route sketch",
    "- [ ] Add the photo from Juniper Pass",
    "- [ ] Ask Mara about her notebook",
    "",
    `See src/scene.ts, \`notes/hike.md\`, missing.ts, e.g. this, [a link to src/scene.ts](https://example.com), and @thread:${thread}.`,
    "",
    "![Morning](morning.png)",
    "![Daylight](daylight.png)",
    "![Sunset](sunset.png)",
    "",
    "[^1]: Cedar Hollow, June 8, 7:10 am.",
    "[^pass]: Juniper Pass, *June 8*.",
  );

/** A project with the files the reply names. */
async function ridgeline(engine: Engine) {
  const project = await engine.project("Ridgeline");
  mkdirSync(join(project.folder, "src"));
  mkdirSync(join(project.folder, "notes"));
  writeFileSync(join(project.folder, "src/scene.ts"), "");
  writeFileSync(join(project.folder, "notes/hike.md"), "");
  for (const [name, width] of [
    ["morning.png", 160],
    ["daylight.png", 180],
    ["sunset.png", 200],
  ] as const)
    writeFileSync(join(project.folder, name), png(width, 90));
  return project;
}

async function rich(engine: Engine) {
  const project = await ridgeline(engine);
  const other = await engine.thread(project);
  await engine.ask(other, "Plan the trail map", "Done.");
  await engine.sync.updateThread(other.id, { title: "Trail map interactions" });
  const thread = await engine.thread(project);
  await engine.ask(thread, "Write up Sunday’s hike", reply(other.id));
  return thread.id;
}

test("a reply's table sorts, its footnotes are chips and sources, and its entities, paths and threads are drawn", async () => {
  await using engine = await start();
  const thread = await rich(engine);
  const page = await signedIn(engine, `/thread/${thread}`);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const prose = replies(page).last().locator(".prose");

  // Entities are decoded; no heading of the parser's over the footnotes.
  await prose.getByText("the lake").waitFor();
  expect(await inPage(prose.locator("p").first(), "return element.innerText")).toBe(
    "We left Cedar Hollow in the fog1. At Juniper Pass, the lake2 & the pines — 🌲.",
  );
  expect(await prose.locator(":is(h1, h2, h3, h4, h5, h6)").allTextContents()).toEqual(["Before publishing"]);
  expect(await prose.locator("[id^=user-content]").count()).toBe(0);

  // The table sorts by a column up, then down, then as it was written: numbers by their value.
  const table = prose.locator("table");
  const size = table.getByRole("button", { name: "Sort by Size" });
  await size.click();
  expect(await rows(table)).toEqual(["sunset.webp34 kBumber", "morning.webp556 kBmist", "daylight.webp1,200 kBsand"]);
  expect(await table.locator("th").nth(1).getAttribute("aria-sort")).toBe("ascending");
  await size.click();
  expect(await rows(table)).toEqual(["daylight.webp1,200 kBsand", "morning.webp556 kBmist", "sunset.webp34 kBumber"]);
  expect(await table.locator("th").nth(1).getAttribute("aria-sort")).toBe("descending");
  await size.click();
  expect(await rows(table)).toEqual(["morning.webp556 kBmist", "daylight.webp1,200 kBsand", "sunset.webp34 kBumber"]);
  expect(await table.locator("[aria-sort]").count()).toBe(0);
  await table.getByRole("button", { name: "Sort by Note" }).click();
  expect(await rows(table)).toEqual(["morning.webp556 kBmist", "daylight.webp1,200 kBsand", "sunset.webp34 kBumber"]);
  // The parser's alignment stays.
  expect(await style(table.locator("td").nth(1), "textAlign")).toBe("right");

  // A footnote is a chip numbered as it is defined, which opens it; the sources are under the text, closed.
  const chips = prose.getByRole("button", { name: /^Source / });
  expect(await chips.allTextContents()).toEqual(["1", "2", "2"]);
  await chips.nth(1).click();
  const note = page.getByRole("note");
  await note.getByText("Juniper Pass, June 8.").waitFor();
  expect(await note.locator("em").textContent()).toBe("June 8");
  // Over the text, beside its chip.
  const [chip, opened] = [(await chips.nth(1).boundingBox())!, (await note.boundingBox())!];
  expect(opened.y + opened.height).toBeLessThanOrEqual(chip.y);
  expect(Math.abs(opened.x + opened.width / 2 - (chip.x + chip.width / 2))).toBeLessThan(2);
  await page.keyboard.press("Escape");
  await note.waitFor({ state: "hidden" });
  const sources = prose.locator("details");
  expect(await sources.locator("summary").textContent()).toBe("2 sources");
  expect(await sources.locator("li").first().isVisible()).toBe(false);
  await sources.locator("summary").click();
  expect(await sources.locator("li").allTextContents()).toEqual([
    "Cedar Hollow, June 8, 7:10 am.",
    "Juniper Pass, June 8.",
  ]);

  // A quote is in the serif italic, with its chip upright.
  expect(await style(prose.locator("blockquote"), "fontStyle")).toBe("italic");
  expect(await style(prose.locator("blockquote .cite"), "fontStyle")).toBe("normal");

  // A file of the folder and a thread are references; what leads to nothing, and the words of a link, are text.
  const line = prose.locator("p", { hasText: "See " });
  await until(
    () => line.locator("span").allTextContents(),
    (found) => found.length === 3,
  );
  expect(await line.locator("span").allTextContents()).toEqual([
    "src/scene.ts",
    "notes/hike.md",
    "Trail map interactions",
  ]);
  expect(await line.locator("span code").textContent()).toBe("notes/hike.md");
  const colour = (element: Locator) => style(element, "color");
  expect(await colour(line.locator("span").first())).toBe(await colour(line.locator("a")));
  expect(await colour(line.locator("span code"))).toBe(await colour(line.locator("a")));
  expect(await colour(line)).not.toBe(await colour(line.locator("a")));
  expect(await line.textContent()).toBe(
    "See src/scene.ts, notes/hike.md, missing.ts, e.g. this, a link to src/scene.ts, and Trail map interactions.",
  );
  expect(errors).toEqual([]);
  await fits(page);
});

test("a gallery opens large, goes to the previous and the next picture, and is closed by Escape", async () => {
  await using engine = await start();
  const page = await signedIn(engine, `/thread/${await rich(engine)}`);
  const gallery = replies(page).last().locator(".gallery");
  for (const name of ["Morning", "Daylight", "Sunset"]) await gallery.getByRole("img", { name }).waitFor();
  expect(await gallery.getByRole("button").allTextContents()).toEqual(["Morning", "Daylight", "Sunset"]);
  // Three in a row.
  const boxes = await gallery
    .getByRole("button")
    .evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
  expect(new Set(boxes).size).toBe(1);

  await gallery.getByRole("button", { name: "Enlarge Daylight" }).click();
  const dialog = page.getByRole("dialog", { name: "Daylight" });
  await dialog.waitFor();
  const shown = () => page.getByRole("dialog").getByRole("img").getAttribute("src");
  expect(await shown()).toContain("daylight.png");
  expect(await dialog.getByText("2 of 3").count()).toBe(1);
  await page.getByRole("button", { name: "Next image" }).click();
  await page.getByRole("dialog", { name: "Sunset" }).waitFor();
  expect(await page.getByRole("dialog").getByText("3 of 3").count()).toBe(1);
  await page.keyboard.press("ArrowRight");
  await page.getByRole("dialog", { name: "Morning" }).waitFor();
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("dialog", { name: "Sunset" }).waitFor();
  await page.getByRole("button", { name: "Previous image" }).click();
  await page.getByRole("dialog", { name: "Daylight" }).waitFor();
  // Bottom thumbnail scrubber switches directly to a chosen image.
  await page.getByRole("dialog").getByRole("button", { name: "Morning", exact: true }).click();
  await page.getByRole("dialog", { name: "Morning" }).waitFor();
  expect(await page.getByRole("dialog").getByText("1 of 3").count()).toBe(1);
  await page.getByRole("button", { name: "Next image" }).click();
  await page.getByRole("dialog", { name: "Daylight" }).waitFor();
  // A swipe to the left is the next one.
  const picture = (await page.getByRole("dialog").getByRole("img").boundingBox())!;
  await page.mouse.move(picture.x + picture.width / 2 + 100, picture.y + 50);
  await page.mouse.down();
  await page.mouse.move(picture.x + picture.width / 2 - 100, picture.y + 50, { steps: 5 });
  await page.mouse.up();
  await page.getByRole("dialog", { name: "Sunset" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
});

test("a box is ticked on one device and every device shows it, as the thread keeps it, but not while its reply is written", async () => {
  await using engine = await start();
  const thread = await rich(engine);
  const [one, other] = [await signedIn(engine, `/thread/${thread}`), await signedIn(engine, `/thread/${thread}`)];
  const boxes = (page: Page) => replies(page).last().getByRole("checkbox");
  const ticked = (page: Page) => inPage<boolean[]>(boxes(page), "return elements.map((box) => box.checked)", true);
  await until(
    () => boxes(one).count(),
    (count) => count === 3,
  );
  expect(await ticked(one)).toEqual([true, false, false]);
  expect(await boxes(one).nth(1).getAttribute("aria-label")).toBe("Add the photo from Juniper Pass");

  await boxes(one).nth(1).click();
  await boxes(one).nth(0).click();
  await until(
    () => ticked(other),
    (now) => now.join() === "false,true,false",
  );
  expect(await ticked(one)).toEqual([false, true, false]);
  // A ticked item is struck through.
  expect(await inPage(boxes(one).nth(1), "return getComputedStyle(element.parentElement).textDecorationLine")).toBe(
    "line-through",
  );
  const watched = await engine.watch(thread);
  const ticks = watched.view.items.flatMap((item) =>
    item.kind === "entry" && item.entry.kind === "slk.ticked" ? [item.entry.data as unknown as Ticked] : [],
  );
  expect(ticks.map(({ box, ticked }) => [box, ticked])).toEqual([
    [1, true],
    [0, false],
  ]);
  await other.reload();
  await until(
    () => ticked(other),
    (now) => now.join() === "false,true,false",
  );

  // A reply that is written has boxes that cannot be ticked until it ends.
  const gate = Promise.withResolvers<void>();
  engine.provider.script({ chunks: ["- [ ] One more\n- [ ] And another", gate.promise, "\n\nDone."] });
  await engine.sync.send(thread, "And then?");
  const writing = replies(one).filter({ hasText: "One more" });
  await writing.getByRole("checkbox").nth(1).waitFor();
  expect(await writing.getByRole("checkbox").first().isDisabled()).toBe(true);
  gate.resolve();
  await replies(one).last().getByText("Done.").waitFor();
  await until(
    () => writing.getByRole("checkbox").first().isDisabled(),
    (disabled) => !disabled,
  );
  await writing.getByRole("checkbox").first().click();
  await until(
    () => ticked(other),
    (now) => now.join() === "true,false",
  );
});

test("a task item longer than a line wraps under its text, ticked or not, on a desktop and a phone", async () => {
  await using engine = await start();
  const thread = await engine.thread(await engine.project("Ridgeline"));
  const long = "Ask Mara about her notebook, the one with the sketches of the ridge and the lake, and copy them";
  await engine.ask(
    thread,
    "Plan",
    lines("Before publishing:", "", `- [x] ${long} ${long}`, `- [ ] ${long} ${long}`, "", "After."),
  );
  for (const options of [{ viewport: desktop }, { viewport: phone, isMobile: true, hasTouch: true }]) {
    const page = await signedIn(engine, `/thread/${thread.id}`, options);
    const items = replies(page).last().locator("li");
    await items.getByRole("checkbox").nth(1).waitFor();
    // The left edge of each line of an item's text, from its first word (a line may be drawn in more than one box),
    // and the left edges of its box and of the paragraph before the list.
    const drawn = await inPage<{ ticked: boolean; lines: number[]; box: number; paragraph: number }[]>(
      items,
      `return elements.map((item) => {
        const box = item.querySelector("input");
        let word = box.nextSibling;
        while (!word.textContent.trim()) word = word.nextSibling;
        const text = document.createRange();
        text.setStartBefore(word);
        text.setEndAfter(item.lastChild);
        const lines = new Map();
        for (const line of text.getClientRects()) {
          const top = Math.round(line.top);
          lines.set(top, Math.min(lines.get(top) ?? Infinity, line.left));
        }
        return {
          ticked: box.checked,
          lines: [...lines.values()],
          box: box.getBoundingClientRect().left,
          paragraph: item.closest(".prose").querySelector("p").getBoundingClientRect().left,
        };
      })`,
      true,
    );
    expect(drawn.map(({ ticked }) => ticked)).toEqual([true, false]);
    for (const { lines, box, paragraph } of drawn) {
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines.slice(1)) expect(line).toBeCloseTo(lines[0]!, 0);
      // As on one line: the box at the paragraph's edge, the text after the box and its gap.
      expect(box).toBeCloseTo(paragraph, 0);
      expect(lines[0]).toBeGreaterThanOrEqual(box + 26);
    }
    await fits(page);
  }
});

test("a footnote that refers to itself or to another opens its text once, without their chips", async () => {
  await using engine = await start();
  const thread = await engine.thread(await engine.project("Ridgeline"));
  await engine.ask(thread, "Loop", "A claim[^a] and another[^b].\n\n[^a]: See [^b].\n[^b]: See [^a] and [^b].");
  const page = await signedIn(engine, `/thread/${thread.id}`);
  await replies(page).getByRole("button", { name: "Source 1" }).click();
  await page.getByRole("note").getByText("See [^b].").waitFor();
  expect(await page.getByRole("note").getByRole("button").count()).toBe(0);
  await page.keyboard.press("Escape");
  await replies(page).locator("details summary").click();
  expect(await replies(page).locator("details li").allTextContents()).toEqual(["See [^b].", "See [^a] and [^b]."]);
});

test("a reply with definitions streams in blocks: a block that is finished is parsed again only when a definition it may use ends", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const thread = await engine.thread(project);
  const page = await newPage(browser);
  await page.addInitScript(countRenders);
  await page.goto(`${engine.url}/thread/${thread.id}#token=${engine.token}`);
  const gate = Promise.withResolvers<void>();
  const words = "the light changes with the hour of the day".split(" ");
  engine.provider.script({
    everyMs: 20,
    chunks: [
      "A claim[^1].\n\n",
      "Plain words.\n\n",
      ...words.map((word) => `${word} `),
      "\n\n[^1]: The ",
      "source, ",
      "June 8.\n",
      "[^2]: Another.",
      gate.promise,
    ],
  });
  await engine.sync.send(thread.id, "Write slowly");
  const reply = replies(page).last();
  await reply.getByRole("button", { name: "Source 1" }).waitFor();
  const all = (await page.evaluate("window.renders")) as string[];
  // The paragraph without a reference was rendered once, the one with it once without the definition and once with it.
  expect(all.filter((source) => source === "Plain words.")).toHaveLength(1);
  expect(all.filter((source) => source === "A claim[^1].")).toHaveLength(2);
  gate.resolve();
  await engine.row(thread, (row) => row.state === "idle");
});

test("the rich content's scripts load with the first of what needs them, and a phone draws it within its width", async () => {
  await using engine = await start();
  const thread = await engine.thread(await ridgeline(engine));
  await engine.ask(thread, "Say something", "Plain words alone.");
  const page = await newPage(browser, { viewport: phone, isMobile: true, hasTouch: true });
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await page.goto(`${engine.url}/thread/${thread.id}#token=${engine.token}`);
  await replies(page).getByText("Plain words alone.").waitFor();
  const rich = /^\/assets\/(table|gallery|cite|ticks|mentions)-/;
  expect(asked.filter((path) => rich.test(path))).toEqual([]);
  await engine.ask(thread, "Now everything", reply(thread.id));
  await replies(page).last().getByRole("button", { name: "Enlarge Sunset" }).waitFor();
  await replies(page).last().getByRole("button", { name: "Source 1" }).waitFor();
  expect(
    asked
      .filter((path) => rich.test(path))
      .map((path) => path.split("-")[0])
      .sort(),
  ).toEqual(["/assets/cite", "/assets/gallery", "/assets/mentions", "/assets/table", "/assets/ticks"]);
  await fits(page);
});

/** Notes in `window.renders` the source of every block React renders (as test/thread.test.ts does). */
const countRenders = `
  window.renders = [];
  const performedWork = 1;
  function visit(fiber, mounted) {
    for (; fiber; fiber = fiber.sibling) {
      const before = mounted ? null : fiber.alternate;
      if ((!before || fiber.flags & performedWork) && typeof fiber.memoizedProps?.source === "string") {
        window.renders.push(fiber.memoizedProps.source);
      }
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
