// What the agent does with its tools, as a thread shows it, in the installed Google Chrome, against the host as it is
// built: the line while a call is under way, the line that counts the calls, the list it opens, a command's output
// while it runs, and the reader's place through all of it. The fake provider makes the calls, and every command runs
// in the folder of its test's host.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright-core";
import type { Thread } from "../host/contract.ts";
import { fits, inPage, launch, signedIn as link, newPage, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";
import type { Reply } from "./provider.ts";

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
const title = (page: Page, level: 1 | 2, name: string) => page.getByRole("heading", { level, name, exact: true });
const replies = (page: Page) => page.locator("[data-reply]");
/** The lines of tool calls, the button of each, which is all of a line that is closed, and what the line says. */
const lines = (page: Page) => page.locator(".activity");
const line = (page: Page) => lines(page).locator("> button");
const said = (page: Page) => line(page).locator("> .truncate");
/** The rows of the calls in the lines that are open: of each call what it is, and what it came to. */
const rows = (page: Page) => lines(page).locator(".calls > div");
const style = (element: Locator, property: string) =>
  inPage<string>(element, `return getComputedStyle(element)[${JSON.stringify(property)}]`);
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

/** A reply that is a call of a tool, after `text`. */
const call = (name: string, args: Record<string, unknown>, text = ""): Reply => ({
  chunks: text === "" ? [] : [text],
  tool: { name, args },
});
const paragraphs = (name: string, count: number) =>
  Array.from({ length: count }, (_, at) => `${name}, paragraph ${at + 1}. ${"The trail goes on. ".repeat(12)}`).join(
    "\n\n",
  );

/** A project named Ridgeline with a thread, and some files of the design's example in its folder. */
async function ridgeline(engine: Engine) {
  const project = await engine.project("Ridgeline", { allowAll: true });
  writeFileSync(join(project.folder, "journal.css"), ".hero {\n  aspect-ratio: 9 / 5;\n}\n");
  writeFileSync(
    join(project.folder, "scene.ts"),
    'const scenes = ["morning", "daylight", "sunset"];\n\nexport function sceneAt(hour: number) {\n  return "sunset";\n}\n',
  );
  return { project, thread: await engine.thread(project) };
}
/**
 * A command that prints a line for every step it is told to take: it waits for the file `step<n>` before the n-th.
 * `take` has it take the steps up to `n`. After the last it ends with the code `exit`.
 */
function steps(folder: string, count: number, exit = 0) {
  const numbers = Array.from({ length: count }, (_, index) => index + 1).join(" ");
  writeFileSync(
    join(folder, "steps.sh"),
    `for i in ${numbers}; do while [ ! -e step$i ]; do sleep 0.02; done; echo "step $i of ${count}"; done; exit ${exit}\n`,
  );
  let taken = 0;
  return {
    reply: call("bash", { command: "sh steps.sh", description: "For the test." }),
    take(upTo: number) {
      while (taken < upTo) writeFileSync(join(folder, `step${++taken}`), "");
    },
  };
}
/** Sends a prompt that the provider answers with `replies`, one for each request, and waits for the end of the work. */
async function run(engine: Engine, thread: Thread, prompt: string, ...replies: Reply[]) {
  engine.provider.script(...replies);
  await engine.sync.send(thread.id, prompt);
  return engine.row(thread, (row) => row.state !== "working");
}
/** The edit of the design's example, which makes three lines of one. */
const edit = call("edit", {
  path: "scene.ts",
  edits: [
    {
      oldText: '  return "sunset";',
      newText:
        '  if (hour >= 5 && hour < 11) return "morning";\n  if (hour >= 11) return "daylight";\n  return "night";',
    },
  ],
});

/**
 * Has the page note what React renders again of a reply's content: the text of every block of prose, and the id of
 * the call of every component that is given one, which are a call's row and a command's output. As in
 * test/thread.test.ts: React tells its developer tools of every commit and of the components it ran for it, in
 * production too. Set before the page's scripts run.
 */
const countRenders = `
  window.renders = [];
  function visit(fiber, mounted) {
    for (; fiber; fiber = fiber.sibling) {
      const before = mounted ? null : fiber.alternate;
      const props = fiber.memoizedProps;
      if (!before || fiber.flags & 1) {
        if (typeof props?.source === "string") window.renders.push(props.source);
        else if (typeof props?.call?.id === "string") window.renders.push("call " + props.call.id);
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

test("while the agent uses its tools one line names the call beside a spinner, and after them it counts what happened", async () => {
  await using engine = await start();
  const { project, thread } = await ridgeline(engine);
  const page = await signedIn(engine, undefined, `/thread/${thread.id}`);
  await page.getByRole("textbox", { name: "Message" }).waitFor();
  const command = steps(project.folder, 1);
  const next = Promise.withResolvers<void>();
  engine.provider.script(call("read", { path: "journal.css" }, "I’ll look at the styles first."), command.reply, {
    chunks: [next.promise, "The hero keeps its shape.\n\nNothing to change."],
  });
  await engine.sync.send(thread.id, "Speed up the journal on mobile.");

  // The command runs: the line says so, with the design's spinner, and the composer can stop it.
  const working = lines(page).and(page.locator('[data-activity="working"]'));
  await working.getByText("Running sh steps.sh", { exact: true }).waitFor();
  expect(await lines(page).count()).toBe(1);
  expect(await style(working.locator(".spin"), "width")).toBe("19px");
  expect(await style(working.locator(".spin line").first(), "animationName")).toBe("cadence-top");
  expect(await style(working.locator(".spin line").last(), "animationName")).toBe("cadence-bot");
  expect(await line(page).getAttribute("aria-expanded")).toBe("false");
  expect(await rows(page).count()).toBe(0);
  await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
  // What the model wrote before the calls is prose above the line, and nothing is a bubble or a card.
  expect(
    await replies(page)
      .locator(".prose > *")
      .evaluateAll((all) => all.map((one) => one.tagName)),
  ).toEqual(["P", "DIV"]);
  expect(await replies(page).locator("p").allTextContents()).toEqual(["I’ll look at the styles first."]);

  // The command has ended and the model is asked what to do next.
  command.take(1);
  await working.getByText("Thinking…", { exact: true }).waitFor();
  expect(await working.locator(".spin").count()).toBe(1);

  // The reply's text ends the run of calls: the line counts them, muted, without a spinner.
  next.resolve();
  await engine.row(thread, (row) => row.state === "idle");
  const done = lines(page).and(page.locator('[data-activity="done"]'));
  await done.waitFor();
  expect(await said(page).textContent()).toMatch(/^Read 1 file, ran 1 command( · \d+(\.\d)?s)?$/);
  expect(await done.locator(".spin").count()).toBe(0);
  expect(await style(line(page), "fontSize")).toBe("12.5px");
  expect(await style(line(page), "borderTopWidth")).toBe("1px");
  const pill = (await line(page).boundingBox())!;
  expect(pill.height).toBeGreaterThanOrEqual(25);
  expect(pill.height).toBeLessThanOrEqual(32);
  expect(
    await replies(page)
      .locator(".prose > *")
      .evaluateAll((all) => all.map((one) => one.tagName)),
  ).toEqual(["P", "DIV", "P", "P"]);
  expect(await replies(page).getAttribute("data-reply")).toBe("done");
  await fits(page);
});

test("a text between two calls stays prose in its place, and calls without one between them are one line", async () => {
  await using engine = await start();
  const { thread } = await ridgeline(engine);
  await run(
    engine,
    thread,
    "Can the mountains change with the time of day?",
    call("read", { path: "journal.css" }),
    call("read", { path: "scene.ts" }),
    { ...edit, chunks: ["The scene is fixed. I’ll choose it by the hour."] },
    call("bash", { command: "echo 6 pass", description: "For the test." }),
    call("bash", { command: "echo 6 pass; true", description: "For the test." }, "Now the tests."),
    { chunks: ["## Choosing a scene\n\nThe page picks a sky by the hour."] },
  );
  const page = await signedIn(engine);
  await title(page, 1, "Can the mountains change with the time of day?").waitFor();
  const shown = await replies(page)
    .locator(".prose > *")
    .evaluateAll((all) => all.map((one) => `${one.tagName} ${(one.textContent ?? "").trim().replace(/ · .*/, "")}`));
  expect(shown).toEqual([
    "DIV Read 2 files",
    "P The scene is fixed. I’ll choose it by the hour.",
    "DIV Edited 1 file, ran 1 command",
    "P Now the tests.",
    "DIV Ran 1 command",
    "H3 Choosing a scene",
    "P The page picks a sky by the hour.",
  ]);
  // The space around a line is the design's: 18 px under a paragraph, 12 px over one and 23 px over a heading. The
  // last is the space between a heading and its paragraph, which is not a line's.
  const edges = await replies(page)
    .locator(".prose > *")
    .evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map((box) => [box.top, box.bottom]));
  const gaps = edges.slice(1).map(([top], index) => Math.round(top! - edges[index]![1]!));
  expect(gaps).toEqual([12, 18, 12, 18, 23, 6]);
});

test("the line opens the list of its calls, and a call opens what it did: an edit its diff, a command its output, a failed call why", async () => {
  await using engine = await start();
  const { thread } = await ridgeline(engine);
  await run(
    engine,
    thread,
    "Can the mountains change with the time of day?",
    call("read", { path: "journal.css" }),
    edit,
    call("write", { path: "notes/scene.md", content: "# Scenes\n\nBy the hour.\n" }),
    call("bash", { command: "echo '6 pass'; echo '0 fail'", description: "For the test." }),
    call("read", { path: "missing.css" }),
    call("bash", { command: "echo broken >&2; exit 3", description: "For the test." }),
    { chunks: ["The cover now changes with the hour."] },
  );
  const page = await signedIn(engine);
  await line(page).waitFor();
  // A call that failed is counted as that.
  expect(await said(page).textContent()).toMatch(/^Explored 1 file, made 2 changes, ran 1 command, 2 failed/);
  expect(await rows(page).count()).toBe(0);

  await line(page).click();
  expect(await line(page).getAttribute("aria-expanded")).toBe("true");
  await rows(page).first().waitFor();
  const listed = async () =>
    Promise.all(
      (await rows(page).all()).map(async (row) => [
        await row.locator(".truncate:not(.why)").textContent(),
        (await row.locator(".detail").textContent())!.replace(/^\d+ ms$/, "took"),
        await row.getAttribute("data-call"),
      ]),
    );
  expect(await listed()).toEqual([
    ["Read journal.css", "3 lines", "done"],
    ["Edited scene.ts", "+3 −1", "done"],
    ["Wrote scene.md", "+3", "done"],
    ["Ran echo '6 pass'; echo '0 fail'", "took", "done"],
    ["Read missing.css", "Failed", "failed"],
    ["Ran echo broken >&2; exit 3", "Exit 3", "failed"],
  ]);
  // Inset grouped card of tool calls: hairline border, full column width, ≥ 36 px rows.
  const list = lines(page).locator(".calls");
  expect(await style(list, "borderLeftWidth")).toBe("1px");
  for (const row of await rows(page).locator("> :is(button, .row)").all()) {
    const measured = (await row.boundingBox())!;
    expect(measured.width).toBe(710);
    expect(measured.height).toBeGreaterThanOrEqual(36);
  }
  expect(await style(rows(page).nth(4).locator(".detail"), "color")).toBe("rgb(189, 85, 77)");
  // A read that worked opens nothing.
  expect(await rows(page).nth(0).getByRole("button").count()).toBe(0);
  expect(await rows(page).getByRole("button").count()).toBe(5);

  // An edit: the lines of its diff with their numbers before and after, as the design's "Diffs" draws them.
  const row = (name: string) => rows(page).filter({ hasText: name });
  await row("Edited scene.ts").getByRole("button").click();
  const diff = row("Edited scene.ts").getByRole("region", { name: "Changes of scene.ts" });
  await diff.locator(".new").first().waitFor();
  const diffLines = diff.locator("> div > div");
  expect(
    await diffLines.evaluateAll((all) =>
      all.map((one) => [one.className, ...[...one.children].map((cell) => cell.textContent)]),
    ),
  ).toEqual([
    ["", "1", "1", " ", 'const scenes = ["morning", "daylight", "sunset"];'],
    ["", "2", "2", " ", ""],
    ["", "3", "3", " ", "export function sceneAt(hour: number) {"],
    ["old", "4", "", "-", '  return "sunset";'],
    ["new", "", "4", "+", '  if (hour >= 5 && hour < 11) return "morning";'],
    ["new", "", "5", "+", '  if (hour >= 11) return "daylight";'],
    ["new", "", "6", "+", '  return "night";'],
    ["", "5", "7", " ", "}"],
  ]);
  expect(await style(diff, "fontFamily")).toStartWith("ui-monospace");
  expect(await style(diff.locator(".new").first(), "backgroundColor")).not.toBe("rgba(0, 0, 0, 0)");
  expect(await style(diff.locator(".old"), "backgroundColor")).not.toBe(
    await style(diff.locator(".new").first(), "backgroundColor"),
  );
  // In the colours of the file's language, once its grammar is there.
  await diff.locator(".tok-keyword").first().waitFor();
  expect(await diff.locator(".tok-keyword").allTextContents()).toContain("return");
  expect(await style(diff.locator(".tok-keyword").first(), "color")).toBe("rgb(159, 73, 114)");

  // A file that was written: all of its lines are new.
  await row("Wrote scene.md").getByRole("button").click();
  const written = row("Wrote scene.md").getByRole("region");
  expect(await written.locator("> div > div").evaluateAll((all) => all.map((one) => one.className))).toEqual([
    "new",
    "new",
    "new",
  ]);
  expect(await written.locator("code").allTextContents()).toEqual(["# Scenes", "", "By the hour."]);

  // A command: what it was, and its output, in the design's box.
  await row("Ran echo '6 pass'").getByRole("button").click();
  const output = row("Ran echo '6 pass'").locator(".output");
  expect(await output.textContent()).toBe("echo '6 pass'; echo '0 fail'\n6 pass\n0 fail\n");
  expect(await style(output, "fontFamily")).toStartWith("ui-monospace");
  expect(await style(list, "backgroundColor")).toBe("rgb(247, 247, 245)");
  expect(await style(output, "backgroundColor")).toBe("rgb(255, 255, 255)");
  expect(await style(output, "borderRadius")).toBe("10px");

  // Calls that failed say why, as the model was told.
  await row("Read missing.css").getByRole("button").click();
  expect(await row("Read missing.css").locator(".output").textContent()).toContain("ENOENT: no such file or directory");
  await row("Ran echo broken").getByRole("button").click();
  expect(await row("Ran echo broken").locator(".output").textContent()).toBe(
    "echo broken >&2; exit 3\nbroken\nCommand exited with code 3\n",
  );
  await fits(page, ".diff");

  // A row closes again, and so does the line.
  await row("Ran echo broken").getByRole("button").click();
  expect(await row("Ran echo broken").locator(".output").count()).toBe(0);
  await line(page).click();
  expect(await rows(page).count()).toBe(0);
  expect(await line(page).getAttribute("aria-expanded")).toBe("false");
});

test("a search and a page read from the web open what the provider answered", async () => {
  await using engine = await start();
  const { thread } = await ridgeline(engine);
  await run(
    engine,
    thread,
    "Which Zig is the newest?",
    call("web_search", { query: "zig latest release" }),
    { chunks: ["Zig 0.17.1.\n- Download: https://ziglang.org/download/"] },
    call("web_fetch", { url: "https://ziglang.org/download/" }),
    { chunks: ["0.17.1, of 2026-11-02."] },
    { chunks: ["Zig 0.17.1."] },
  );
  const page = await signedIn(engine);
  await line(page).waitFor();
  expect(await said(page).textContent()).toMatch(/^Searched the web 1 time, read 1 page/);
  await line(page).click();
  const row = (name: string) => rows(page).filter({ hasText: name });
  await row("Searched the web for zig latest release").getByRole("button").click();
  expect(await row("Searched the web").locator(".output").textContent()).toBe(
    "Zig 0.17.1.\n- Download: https://ziglang.org/download/",
  );
  await row("Read ziglang.org/download/").getByRole("button").click();
  expect(await row("Read ziglang.org").locator(".output").textContent()).toBe("0.17.1, of 2026-11-02.");
});

test("the output of a command appears while the command runs, in the open line, and nothing else is rendered for it", async () => {
  await using engine = await start();
  const { project, thread } = await ridgeline(engine);
  await run(engine, thread, "An earlier prompt", { chunks: ["An earlier reply."] });
  const page = await newPage(browser);
  await page.addInitScript(countRenders);
  await page.goto(`${engine.url}/#token=${engine.token}`);
  await replies(page).getByText("An earlier reply.").waitFor();
  const renders = () => page.evaluate("window.renders") as Promise<string[]>;

  const command = steps(project.folder, 40, 3);
  const next = Promise.withResolvers<void>();
  engine.provider.script(call("read", { path: "journal.css" }, "First the styles."), command.reply, {
    chunks: [next.promise, "All built."],
  });
  await engine.sync.send(thread.id, "Build the entries");
  await line(page).getByText("Running sh steps.sh").waitFor();
  // Opened while the command runs: the command's row shows its output without being asked.
  await line(page).click();
  const row = rows(page).nth(1);
  const output = row.locator(".output");
  await output.waitFor();
  expect(await rows(page).locator(".truncate:not(.why)").allTextContents()).toEqual([
    "Read journal.css",
    "Running sh steps.sh",
  ]);
  expect(await row.locator(".spin").count()).toBe(1);
  expect(await style(row.locator(".spin"), "width")).toBe("15px");
  expect(await output.textContent()).toBe("sh steps.sh\n");
  command.take(2);
  await output.getByText("step 2 of 40").waitFor();
  expect(await output.textContent()).toBe("sh steps.sh\nstep 1 of 40\nstep 2 of 40\n");

  // It grows step by step. All that React renders for it of the reply's content is the command's row and output.
  const before = await renders();
  for (const upTo of [5, 9, 14, 20, 30]) {
    command.take(upTo);
    await output.getByText(`step ${upTo} of 40`).waitFor();
  }
  const grown = (await renders()).slice(before.length);
  expect(grown.length).toBeGreaterThanOrEqual(5);
  // The provider numbers its replies: the command is the call of the third.
  expect(new Set(grown)).toEqual(new Set(["call call_3"]));
  // The box holds 320 px of it and scrolls, and stays at its end while the output grows there.
  expect(await output.boundingBox()).toMatchObject({ height: 320 });
  const boxEnd = () => inPage<number>(output, "return element.scrollHeight - element.scrollTop - element.clientHeight");
  expect(await boxEnd()).toBeLessThan(2);
  // A reader who scrolled the box up keeps the place there.
  await inPage(output, "element.scrollTop = 40");
  await until(boxEnd, (rest) => rest > 2);
  command.take(34);
  await output.getByText("step 34 of 40").waitFor({ state: "attached" });
  expect(await inPage<number>(output, "return element.scrollTop")).toBe(40);

  // Back at the box's end, the reader sees how the command ended there: its last line, and why it failed.
  await inPage(output, "element.scrollTop = element.scrollHeight");
  await until(boxEnd, (rest) => rest < 2);
  command.take(40);
  await line(page).getByText("Thinking…").waitFor();
  expect(await output.textContent()).toEndWith("step 40 of 40\nCommand exited with code 3\n");
  expect(await boxEnd()).toBeLessThan(2);
  // Its row keeps what it showed.
  expect(await row.locator(".truncate:not(.why)").textContent()).toBe("Ran sh steps.sh");
  expect(await row.locator(".detail").textContent()).toBe("Exit 3");
  expect(await row.locator(".spin").count()).toBe(0);
  next.resolve();
  await engine.row(thread, (row) => row.state === "idle");
  await replies(page).getByText("All built.").waitFor();
  // The line is still open, and now counts.
  expect(await said(page).textContent()).toMatch(/^Read 1 file, 1 failed/);
  expect(await rows(page).count()).toBe(2);
  // No block of the document was rendered again for any of it.
  const all = await renders();
  expect(all.filter((source) => !source.startsWith("call "))).toEqual([
    "An earlier reply.",
    "First the styles.",
    "All built.",
  ]);
}, 20_000);

test("the reader's place holds: under output that grows, at a line that is opened, and at the thread's end", async () => {
  await using engine = await start();
  const { project, thread } = await ridgeline(engine);
  // A long reply with a line of calls in its middle, and a second prompt close under the line.
  await run(
    engine,
    thread,
    "Prompt One",
    call("read", { path: "journal.css" }, paragraphs("One", 8)),
    { ...edit, chunks: [] },
    { chunks: ["A last word."] },
  );
  await run(engine, thread, "Prompt Two", { chunks: [paragraphs("Two", 8)] });
  const page = await signedIn(engine);
  await title(page, 2, "Prompt Two").waitFor();
  await atEnd(page);
  // The document has come in: until then Playwright scrolls to what it clicks, which moves under its pointer.
  await inPage(page.locator("[data-view]"), "return Promise.all(element.getAnimations().map((one) => one.finished))");

  // A line that is opened stays where it is, though the view was keeping the place of the heading under it.
  const first = line(page).first();
  await inPage(first, `element.scrollIntoView({ block: "start" })`);
  await scrollBy(page, -120);
  const heading = title(page, 2, "Prompt Two");
  expect(await below(heading)).toBeGreaterThan(0);
  expect(await below(heading)).toBeLessThan(600);
  const at = await below(first);
  await first.click();
  await rows(page).first().waitFor();
  expect(Math.abs((await below(first)) - at)).toBeLessThan(1);
  await rows(page).filter({ hasText: "Edited scene.ts" }).getByRole("button").click();
  await page.locator(".diff").waitFor();
  expect(Math.abs((await below(first)) - at)).toBeLessThan(1);
  // And closed again.
  await first.click();
  await page.locator(".calls").waitFor({ state: "detached" });
  expect(Math.abs((await below(first)) - at)).toBeLessThan(1);

  // A command runs at the thread's end. The view is there, and stays there while the line is closed.
  const command = steps(project.folder, 60);
  const next = Promise.withResolvers<void>();
  engine.provider.script(command.reply, { chunks: [next.promise, "Built."] });
  await page.getByRole("button", { name: "Jump to latest" }).click();
  await engine.sync.send(thread.id, "Prompt Three");
  const running = line(page).last();
  await running.getByText("Running sh steps.sh").waitFor();
  await atEnd(page);
  // Opened there, the line stays under the pointer, and its output grows under it.
  const top = await below(running);
  await running.click();
  const output = page.locator(".output");
  await output.waitFor();
  command.take(30);
  await output.getByText("step 30 of 60").waitFor();
  expect(Math.abs((await below(running)) - top)).toBeLessThan(1);

  // Away from the end, what is read stays where it is while the output grows under it.
  await scrollBy(page, -900);
  const read = page.getByText("Two, paragraph 5.");
  const [was, { scrolled }] = [await below(read), await place(page)];
  command.take(60);
  await running.getByText("Thinking…").waitFor();
  expect(await below(read)).toBe(was);
  expect((await place(page)).scrolled).toBe(scrolled);
  next.resolve();
  await engine.row(thread, (row) => row.state === "idle");
  await page.getByText("Built.").waitFor({ state: "attached" });
  expect(await below(read)).toBe(was);
}, 20_000);

test("a thread that is loaded again shows the same lines, and a call that was stopped is one that failed", async () => {
  await using engine = await start();
  const { project, thread } = await ridgeline(engine);
  await run(
    engine,
    thread,
    "Read the styles",
    call("read", { path: "journal.css" }),
    call("read", { path: "scene.ts" }),
    { chunks: ["Two files."] },
  );
  const command = steps(project.folder, 3);
  engine.provider.script(command.reply);
  await engine.sync.send(thread.id, "Build the entries");
  const page = await signedIn(engine);
  await line(page).getByText("Running sh steps.sh").waitFor();
  command.take(1);
  await line(page).last().click();
  await page.locator(".output").getByText("step 1 of 3").waitFor();

  // Stopped while the command runs: the line counts it as failed, and the reply says that it was stopped.
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.locator('[data-reply="stopped"]').waitFor();
  expect(await replies(page).last().getByText("Stopped", { exact: true }).count()).toBe(1);
  expect(await said(page).allTextContents()).toEqual([
    expect.stringMatching(/^Read 2 files/),
    expect.stringMatching(/^1 call failed/),
  ]);
  expect(await page.locator(".spin").count()).toBe(0);
  expect(await page.locator(".output").textContent()).toBe("sh steps.sh\nstep 1 of 3\nTool bash was aborted\n");

  // Loaded again, the lines are as they were, closed, and open the same calls.
  const before = await said(page).allTextContents();
  await page.reload();
  await line(page).last().waitFor();
  expect(await said(page).allTextContents()).toEqual(before);
  expect(await rows(page).count()).toBe(0);
  await line(page).first().click();
  await line(page).last().click();
  expect(await rows(page).locator(".truncate:not(.why)").allTextContents()).toEqual([
    "Read journal.css",
    "Read scene.ts",
    "Ran sh steps.sh",
  ]);
  expect(await rows(page).locator(".detail").allTextContents()).toEqual(["3 lines", "5 lines", "Failed"]);
});

test("nothing of a line, its list, a diff or an output is wider than a phone", async () => {
  await using engine = await start();
  const { thread } = await ridgeline(engine);
  const long = "a very long line of code ".repeat(12);
  await run(
    engine,
    thread,
    "A prompt",
    call("read", { path: `${"folder/".repeat(20)}journal-with-a-very-long-name-that-goes-on-and-on.css` }),
    call("write", { path: "wide.ts", content: `const line = "${long}";\n` }),
    edit,
    call("bash", {
      command: `echo ${long}${long}; echo ${"unbroken".repeat(40)}; exit 1`,
      description: "For the test.",
    }),
    { chunks: ["Done."] },
  );
  const page = await signedIn(engine, { viewport: phone, hasTouch: true, isMobile: true });
  await line(page).waitFor();
  await fits(page);
  await line(page).tap();
  await rows(page).first().waitFor();
  await fits(page);
  for (const button of await rows(page).getByRole("button").all()) await button.tap();
  await page.locator(".output").first().waitFor();
  expect(await page.locator(".diff").count()).toBe(2);
  // A diff scrolls in its own box, and an output breaks its lines.
  await fits(page, ".diff");
  const output = page.locator(".output.terminal");
  expect(await inPage<boolean>(output, "return element.scrollWidth <= element.clientWidth")).toBe(true);
  // On a phone a row says only that its call failed, as the design leaves out the details there.
  expect(
    await rows(page)
      .locator(".detail")
      .evaluateAll((all) => all.map((one) => one.checkVisibility())),
  ).toEqual([true, false, false, true]);
});

test("a reply of more calls than a view holds is shown, with the call that is under way", async () => {
  await using engine = await start();
  const { project, thread } = await ridgeline(engine);
  // 30 rounds of one call are more than 60 entries, and a client that opens a thread gets its newest 50.
  const command = steps(project.folder, 1);
  engine.provider.script(
    ...Array.from({ length: 30 }, (_, index) => call("read", { path: index % 2 ? "scene.ts" : "journal.css" })),
    command.reply,
    { chunks: ["Read them all."] },
  );
  await engine.sync.send(thread.id, "Read the files over and over");
  await until(
    () => engine.requests().length,
    (count) => count === 31,
  );
  const page = await signedIn(engine);
  // The prompt is among the entries before the view. They are loaded, and the reply is under it.
  await title(page, 1, "Read the files over and over").waitFor();
  await line(page).getByText("Running sh steps.sh", { exact: true }).waitFor();
  expect(await lines(page).count()).toBe(1);
  command.take(1);
  await replies(page).getByText("Read them all.").waitFor();
  expect(await said(page).textContent()).toMatch(/^Read 2 files, ran 1 command/);
  await line(page).click();
  expect(await rows(page).count()).toBe(31);
});
