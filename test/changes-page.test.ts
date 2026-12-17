// Changes, as a thread shows them in the installed Google Chrome, against the host as
// it is built: the card under a reply that changed files, with its diffs and the reviewed marks every device shares,
// and the side panel's Changes tab, on the desktop and as the phone's sheet. Each test makes its own repository in its
// own folder.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright-core";
import type { Thread } from "../host/contract.ts";
import { drawnText, duoClosed, launch, signedIn as link, newPage, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import type { Reply } from "./provider.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
const signedIn = (engine: Engine, path: string, options?: BrowserContextOptions) =>
  link(browser, engine, options, path);

/** Runs git in `folder` as the user, with no configuration of the machine's. */
function gitIn(engine: Engine, folder: string) {
  return (...args: string[]) => {
    const run = Bun.spawnSync(["git", ...args], {
      cwd: folder,
      stdin: "ignore",
      env: {
        ...process.env,
        HOME: engine.folder,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "T",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  };
}

const scene = 'export function sceneAt(hour: number) {\n  return "sunset";\n}\n';
/** The project Ridgeline with a thread, its folder holding the design's example, in git on a branch when `git`. */
async function ridgeline(engine: Engine, git = true) {
  const project = await engine.project("Ridgeline", { allowAll: true });
  writeFileSync(join(project.folder, "scene.ts"), scene);
  writeFileSync(join(project.folder, "hero.css"), ".hero {\n  color: red;\n}\n");
  if (git) {
    const run = gitIn(engine, project.folder);
    run("init", "-q", "-b", "main");
    run("add", ".");
    run("commit", "-q", "-m", "first");
    run("checkout", "-q", "-b", "scene-by-hour");
  }
  return { project, thread: await engine.thread(project) };
}

const call = (name: string, args: Record<string, unknown>): Reply => ({ chunks: [], tool: { name, args } });
const edit = (path: string, oldText: string, newText: string) => call("edit", { path, edits: [{ oldText, newText }] });
/** The edit of the design's "Diffs": three lines in place of one. */
const sceneEdit = edit(
  "scene.ts",
  '  return "sunset";',
  '  if (hour >= 5 && hour < 11) return "morning";\n  if (hour >= 11 && hour < 17) return "daylight";\n  return "sunset";',
);
const testWrite = call("write", {
  path: "scene.test.ts",
  content:
    'import { sceneAt } from "./scene";\n\ntest("evening", () => {\n  expect(sceneAt(17)).toBe("sunset");\n});\n',
});
/** Sends a prompt that the provider answers with `replies`, and waits for the end of the work. */
async function run(engine: Engine, thread: Thread, prompt: string, ...replies: Reply[]) {
  engine.provider.script(...replies, { chunks: ["The cover now changes with the hour."] });
  await engine.sync.send(thread.id, prompt);
  return engine.row(thread, (row) => row.state !== "working");
}

const cards = (page: Page) => page.getByRole("group", { name: "What this reply changed" });
const file = (within: Locator, path: string) => within.locator(`[data-file="${path}"]`);
/** A file's button, which opens its diff. */
const opener = (within: Locator, path: string) => file(within, path).locator("button[aria-expanded]");
const mark = (within: Locator, path: string) => file(within, path).locator("button[aria-pressed]");
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const header = (page: Page) => page.getByRole("banner");

test("the Changes tab follows what is changed outside of slk, in its list and in a diff that is open", async () => {
  await using engine = await start();
  const { project, thread } = await ridgeline(engine);
  writeFileSync(join(project.folder, "scene.ts"), scene.replace("sunset", "morning"));
  const page = await signedIn(engine, `/thread/${thread.id}`);
  await header(page).getByRole("button", { name: "Open side panel" }).click();
  const tab = panel(page);
  await opener(tab, "scene.ts").click();
  await tab.getByText('return "morning";').waitFor();

  // As another program saves them: nothing is pressed, and the page was shown all the time.
  writeFileSync(join(project.folder, "scene.ts"), scene.replace("sunset", "daylight"));
  await tab.getByText('return "daylight";').waitFor();
  writeFileSync(join(project.folder, "notes.md"), "# Notes\n");
  await file(tab, "notes.md").waitFor();
  gitIn(engine, project.folder)("add", ".");
  gitIn(engine, project.folder)("commit", "-q", "-m", "second");
  await tab.getByText("Nothing changed since the last commit.").waitFor();
});

test("a reply that changed files has a card: the branch, the files and their lines, each file's diff, and marks every device shares", async () => {
  await using engine = await start();
  const { thread } = await ridgeline(engine);
  await run(engine, thread, "Review the journal", sceneEdit, testWrite);
  const page = await signedIn(engine, `/thread/${thread.id}`);
  const card = cards(page).first();
  // The branch comes with the host's answer.
  await card.getByText("scene-by-hour").waitFor();
  expect(await drawnText(card.locator("[data-summary]"))).toBe("scene-by-hour\n·\n2 files\n+7\n0 / 2 reviewed");
  expect(
    await card.locator("[data-file]").evaluateAll((files) => files.map((file) => file.getAttribute("data-file"))),
  ).toEqual(["scene.ts", "scene.test.ts"]);
  expect(await opener(card, "scene.ts").innerText()).toBe("scene.ts\n+2");
  expect(await opener(card, "scene.test.ts").innerText()).toBe("scene.test.ts\n+5");

  // A file opens to its diff, with its lines numbered.
  expect(await opener(card, "scene.ts").getAttribute("aria-expanded")).toBe("false");
  await opener(card, "scene.ts").click();
  const diff = card.getByRole("region", { name: "Changes of scene.ts" });
  await diff.waitFor();
  expect(await diff.innerText()).toContain('if (hour >= 5 && hour < 11) return "morning";');
  expect(await diff.locator(".new").count()).toBe(2);

  // Marked, it closes and the first file that is not reviewed opens, as the design's "Diffs" does.
  expect(await mark(card, "scene.ts").innerText()).toBe("Mark reviewed");
  expect(await mark(card, "scene.ts").getAttribute("aria-label")).toBe("Mark scene.ts reviewed");
  await mark(card, "scene.ts").click();
  await card.getByText("1 / 2 reviewed").waitFor();
  await file(card, "scene.test.ts").locator('button[aria-expanded="true"]').waitFor();
  expect(await mark(card, "scene.ts").getAttribute("aria-pressed")).toBe("true");
  expect(await mark(card, "scene.ts").innerText()).toBe("Reviewed");
  expect(await mark(card, "scene.ts").getAttribute("aria-label")).toBe("Unmark scene.ts reviewed");
  expect(await opener(card, "scene.ts").getAttribute("aria-expanded")).toBe("false");

  // Another device has the mark, and takes it back.
  const other = await signedIn(engine, `/thread/${thread.id}`);
  await cards(other).getByText("1 / 2 reviewed").waitFor();
  expect(await mark(cards(other), "scene.ts").getAttribute("aria-pressed")).toBe("true");
  await mark(cards(other), "scene.ts").click();
  await card.getByText("0 / 2 reviewed").waitFor();
  await mark(card, "scene.ts").click();
  await mark(card, "scene.test.ts").click();
  await card.getByText("2 / 2 reviewed").waitFor();

  // A later change of a file makes it unreviewed, in the first card too; the new reply has a card of its own.
  await run(engine, thread, "Make the evening later", edit("scene.ts", "hour < 17", "hour < 18"));
  await cards(page).nth(1).waitFor();
  await card.getByText("1 / 2 reviewed").waitFor();
  expect(await mark(card, "scene.ts").getAttribute("aria-pressed")).toBe("false");
  const later = cards(page).nth(1);
  expect(await later.locator("[data-summary]").innerText()).toBe("scene-by-hour\n·\n1 file\n+1 −1\n0 / 1 reviewed");
  await mark(later, "scene.ts").click();
  await later.getByText("1 / 1 reviewed").waitFor();
  await card.getByText("2 / 2 reviewed").waitFor();
});

test("the Changes tab lists the folder's change since the last commit, opens each file's diff, and asks again when it may have changed", async () => {
  await using engine = await start();
  const { project, thread } = await ridgeline(engine);
  await run(
    engine,
    thread,
    "Review the journal",
    sceneEdit,
    call("bash", { command: "echo made > made.txt && printf 'a\\000b' > logo.bin" }),
  );
  const page = await signedIn(engine, `/thread/${thread.id}`);
  // Its name says what it does: "Open side panel", then "Close side panel".
  const button = header(page).getByRole("button", { name: /^(Open|Close) side panel$/ });
  expect(await button.getAttribute("aria-expanded")).toBe("false");
  await button.click();
  const tab = panel(page);
  await tab.waitFor();
  // Balanced trailing inspector: no redundant single-tab bar.
  expect(await tab.getByRole("tab").count()).toBe(0);
  // What a command made is in the inspector, and not in the reply's card.
  const rows = tab.locator("[data-file]");
  const listed = () => rows.evaluateAll((files) => files.map((file) => file.getAttribute("data-file")));
  await tab.locator('[data-file="scene.ts"]').waitFor();
  expect(await listed()).toEqual(["logo.bin", "made.txt", "scene.ts"]);
  expect(await tab.getByRole("heading", { name: "Changes" }).innerText()).toBe("Changes\n3 files");
  expect(await tab.locator('[data-file="scene.ts"] button').innerText()).toBe("scene.ts\n+2");
  expect(await tab.locator('[data-file="made.txt"] button').innerText()).toBe("made.txt\nNew\n+1");
  expect(await tab.locator('[data-file="logo.bin"] button').innerText()).toBe("logo.bin\nNew\nBinary");
  expect(await cards(page).locator("[data-file]").count()).toBe(1);

  // A file's diff is asked for when it is opened; a binary file says so.
  await tab.locator('[data-file="scene.ts"] button').click();
  const diff = tab.getByRole("region", { name: "Changes of scene.ts" });
  await diff.waitFor();
  expect(await diff.locator(".new").count()).toBe(2);
  await tab.locator('[data-file="logo.bin"] button').click();
  await tab.getByText("A binary file of 3 bytes: not shown.").waitFor();

  // A write of any thread in the folder has the tab ask again, and so does the page when it is shown again.
  const second = await engine.thread(project);
  await run(engine, second, "Add notes", call("write", { path: "notes.md", content: "One\n" }));
  await tab.locator('[data-file="notes.md"]').waitFor();
  writeFileSync(join(project.folder, "hero.css"), ".hero {\n  color: blue;\n}\n");
  await page.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
  await tab.locator('[data-file="hero.css"]').waitFor();
  // The open diff is asked for again with the list.
  writeFileSync(join(project.folder, "scene.ts"), "export const none = 1;\n");
  await page.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
  await diff.getByText("export const none = 1;").waitFor();

  // Closed by its button and the header's, and opened by Review changes in `…` and in the palette.
  expect(await button.getAttribute("aria-expanded")).toBe("true");
  expect(await button.getAttribute("aria-label")).toBe("Close side panel");
  await tab.getByRole("button", { name: "Close side panel" }).click();
  await tab.waitFor({ state: "detached" });
  await header(page).getByRole("button", { name: "Actions" }).click();
  const first = page.getByRole("menuitem").first();
  expect(await first.innerText()).toBe("Review changes");
  await first.click();
  await tab.waitFor();
  await header(page).getByRole("button", { name: "Close side panel" }).click();
  await tab.waitFor({ state: "detached" });
  await page.keyboard.press("ControlOrMeta+K");
  await page.keyboard.type("Review");
  await page.keyboard.press("Enter");
  await tab.waitFor();
}, 30_000);

test("without git the Changes tab shows the thread's own writes and edits", async () => {
  await using engine = await start();
  const { thread } = await ridgeline(engine, false);
  await run(engine, thread, "Review the journal", sceneEdit, call("bash", { command: "echo made > made.txt" }));
  const page = await signedIn(engine, `/thread/${thread.id}`);
  // Without git the card has no branch.
  expect(await drawnText(cards(page).locator("[data-summary]"))).toBe("1 file\n+2\n0 / 1 reviewed");
  await header(page).getByRole("button", { name: "Open side panel" }).click();
  const tab = panel(page);
  await tab.getByText("No git here: the changes are this thread's own writes and edits.").waitFor();
  expect(
    await tab.locator("[data-file]").evaluateAll((files) => files.map((file) => file.getAttribute("data-file"))),
  ).toEqual(["scene.ts"]);
});

test("on the phone, Review changes opens a full pushed Changes view (from header button or `…` menu) clear of side insets", async () => {
  await using engine = await start();
  const { thread } = await ridgeline(engine);
  await run(engine, thread, "Review the journal", sceneEdit);
  const page = await signedIn(engine, `/thread/${thread.id}`, { viewport: phone, hasTouch: true, isMobile: true });
  await cards(page).waitFor();
  // Quiet header Changes icon appears automatically once the thread has diffs.
  await header(page).getByRole("button", { name: "Review changes" }).click();
  const pushed = page.getByRole("dialog", { name: "Changes" });
  await pushed.locator('[data-file="scene.ts"]').waitFor();
  expect(await pushed.boundingBox()).toEqual({ x: 0, y: 0, ...phone });
  await pushed.getByRole("button", { name: "Back" }).click();
  await pushed.waitFor({ state: "detached" });

  // Also reachable from the anchored `…` menu.
  await header(page).getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menu", { name: "Actions" }).getByRole("menuitem", { name: "Review changes" }).click();
  await pushed.locator('[data-file="scene.ts"]').waitFor();
  await pushed.getByRole("button", { name: "Back" }).click();
  await pushed.waitFor({ state: "detached" });

  // Where a side has a safe area, as the closed Duo's in the app, the pushed Changes view leaves it clear.
  const duo = await newPage(browser, { viewport: duoClosed, hasTouch: true, isMobile: true });
  const cdp = await duo.context().newCDPSession(duo);
  await cdp.send(
    "Emulation.setSafeAreaInsetsOverride" as never,
    { insets: { top: 0, right: 84, bottom: 34, left: 0 } } as never,
  );
  await duo.goto(`${engine.url}/thread/${thread.id}#token=${engine.token}`);
  await header(duo).getByRole("button", { name: "Actions" }).click();
  await duo.getByRole("menu", { name: "Actions" }).getByRole("menuitem", { name: "Review changes" }).click();
  const beside = duo.getByRole("dialog", { name: "Changes" });
  await beside.locator('[data-file="scene.ts"]').waitFor();
  const box = (await beside.boundingBox())!;
  expect([box.x, box.width]).toEqual([0, duoClosed.width - 84]);
  await beside.getByRole("button", { name: "Back" }).click();
  await beside.waitFor({ state: "detached" });
});
