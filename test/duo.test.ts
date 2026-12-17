// The Duo's layouts (Apple Designing for iPhone Duo HIG, #62, #73) in Google Chrome as the foldable iPhone (touch)
// against the built host:
// - Wide open Duo (951×669): 2-pane split (Hub on left with top controls, Thread on right), trailing Changes split
//   pane auto-collapsing Hub, anchored menus clear of the fold, no centered modal sheets.
// - Upright open Duo (669×869 / 669×951): single focused column, the app's rail in the clock's band (#57), staying
//   in mobile frame even when the keyboard shrinks viewport height to 435 px (#62).
// - Native vertical rail bridge (web/rail.ts): Back/Sidebar + Changes/New/Actions capsule, zero competing horizontal
//   header buttons, non-duplicated `…` overflow menu, keyboard state bridged cleanly.
// - Folding and unfolding preserves scroll position, draft, and DOM without a desktop flash.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import type { Browser, Locator, Page } from "playwright-core";
import type { Project } from "../host/contract.ts";
import { duoClosed, duoOpen, fits, inPage, launch, newPage, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
type Insets = { top?: number; right?: number; bottom?: number; left?: number };
type Size = { width: number; height: number };

async function open(engine: Engine, path: string, size: Size, insets: Insets, setup?: (page: Page) => Promise<void>) {
  const page = await newPage(browser, { viewport: size, hasTouch: true, isMobile: true });
  await setup?.(page);
  const cdp = await page.context().newCDPSession(page);
  const inset = ({ top = 0, right = 0, bottom = 0, left = 0 }: Insets) =>
    cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top, right, bottom, left } } as never);
  await inset(insets);
  await page.goto(`${engine.url}${path}#token=${engine.token}`);
  await page.locator('[data-slot="dropdown-menu-trigger"]').first().waitFor({ state: "attached" });
  return { page, inset };
}

const path = (page: Page) => new URL(page.url()).pathname;
const header = (page: Page) => page.getByRole("banner");
const logo = (page: Page) => header(page).getByRole("button", { name: /^slk menu/ });
const more = (page: Page) => header(page).getByRole("button", { name: "Actions" });
const menu = (page: Page, name: string) => page.getByRole("menu", { name });
const hub = (page: Page) => page.getByRole("dialog", { name: "Threads" });
const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
/** The Hub leading pane beside the thread (wide open Duo). */
const pane = (page: Page) => page.locator("aside").filter({ has: page.getByRole("navigation", { name: "Threads" }) });
/** The trailing Changes split pane (wide open Duo). */
const changesPane = (page: Page) => page.getByRole("complementary", { name: "Changes" });
const box = async (element: Locator) => (await element.boundingBox())!;
/** Whether the frame is the desktop's: only its header has the side panel's button. */
const desktopLook = (page: Page) => header(page).getByRole("button", { name: "Open side panel" }).isVisible();

async function replied(engine: Engine, project: Project, ...prompts: string[]) {
  const thread = await engine.thread(project);
  for (const prompt of prompts) await engine.ask(thread, prompt, `Done: ${prompt}`);
  await engine.sync.updateThread(thread.id, { unread: false });
  return thread;
}

async function world(engine: Engine) {
  const ridgeline = await engine.project("Ridgeline");
  const atlas = await engine.project("Atlas");
  const read = await replied(engine, atlas, "Simplify sign-in", "Add a passkey");
  const asks = await engine.thread(ridgeline);
  engine.provider.script({
    chunks: ["The map could open two ways."],
    tool: {
      name: "ask_user",
      args: {
        question: "Where should the map open?",
        options: [
          { title: "Full pushed view", description: "" },
          { title: "Below the image", description: "" },
        ],
      },
    },
  });
  await engine.sync.send(asks.id, "Journal landing page");
  await engine.row(asks, (row) => row.state === "waiting");
  return { ridgeline, atlas, read, asks };
}

test("open wide (951×669): 2-pane split beside the inset, trailing Changes inspector auto-collapses Hub, and menus stay clear of the fold", async () => {
  await using engine = await start();
  const { read, asks } = await world(engine);
  const { page } = await open(engine, `/thread/${read.id}`, duoOpen, { right: 84, bottom: 34 });
  const list = pane(page);
  await list.waitFor();
  expect(await box(list)).toEqual({ x: 0, y: 0, width: 312, height: duoOpen.height });
  const frame = await box(header(page));
  expect([frame.x, frame.width]).toEqual([312, duoOpen.width - 84 - 312]);
  expect(await desktopLook(page)).toBe(false);
  expect(await list.getByRole("button", { name: "Close" }).count()).toBe(0);
  expect(await list.locator('[data-row][aria-current="page"] strong').textContent()).toBe("Simplify sign-in");
  expect(await header(page).getByText("/", { exact: true }).isVisible()).toBe(false);
  const composer = await box(field(page).locator(".."));
  expect([composer.x, composer.width]).toEqual([312 + 12, frame.width - 24]);
  expect(await page.getByRole("main").getByRole("navigation", { name: "Your prompts" }).isVisible()).toBe(false);
  await fits(page);

  // Leading button toggles the Hub pane cleanly.
  await logo(page).tap();
  await list.waitFor({ state: "detached" });
  expect((await box(header(page))).x).toBe(0);
  await logo(page).tap();
  await list.waitFor();

  // Opening a thread from the leading pane keeps the Hub open.
  await list.locator("[data-row]").filter({ hasText: "Journal landing page" }).tap();
  await until(
    () => path(page),
    (now) => now === `/thread/${asks.id}`,
  );
  await page.locator('[data-question="waiting"]').waitFor();
  expect(await list.isVisible()).toBe(true);
  await page.getByRole("button", { name: /^Jump to question/ }).waitFor();

  // Anchored `…` menu stays beside the trigger and inside the safe area (never centered on the fold).
  await more(page).tap();
  const actions = menu(page, "Actions");
  await actions.waitFor();
  const menuBox = await box(actions);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(duoOpen.width - 84);
  expect(menuBox.y).toBeLessThan(120);

  // Review changes opens as a trailing split pane and auto-collapses the leading Hub pane.
  await actions.getByRole("menuitem", { name: "Review changes" }).tap();
  await changesPane(page).waitFor();
  await list.waitFor({ state: "detached" });
  const cBox = await box(changesPane(page));
  expect(cBox.x + cBox.width).toBeLessThanOrEqual(duoOpen.width - 84);
  expect(cBox.x).toBeGreaterThan(300);
  await fits(page);

  // Toggling Threads back closes Changes and restores the Hub pane.
  await logo(page).tap();
  await list.waitFor();
  await changesPane(page).waitFor({ state: "detached" });
}, 20_000);

test("open upright (669×869): single focused column with horizontal bar, staying mobile when keyboard shrinks height (#62)", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  const upright = { width: 669, height: 869 };
  const { page } = await open(engine, `/thread/${read.id}`, upright, { bottom: 34 });
  // Apple Duo HIG: upright inner display uses horizontal bars and single column (no cramped 2-pane split).
  expect(await pane(page).count()).toBe(0);
  expect(await desktopLook(page)).toBe(false);
  const frame = await box(header(page));
  expect([frame.x, frame.width]).toEqual([0, upright.width]);
  await fits(page);

  // Leading button opens the full Hub view; anchored `…` opens beside trigger.
  await logo(page).tap();
  await hub(page).waitFor();
  await hub(page).getByRole("button", { name: "Close" }).tap();
  await hub(page).waitFor({ state: "detached" });

  // Keyboard up shrinks usable height to 435 px: must stay in mobile frame, NOT fall back to desktop (#62).
  await page.evaluate("window.slkApp.keyboard(true)");
  await page.setViewportSize({ width: 669, height: 435 });
  expect(await desktopLook(page)).toBe(false);
  expect(await pane(page).count()).toBe(0);
  await fits(page);
  await page.evaluate("window.slkApp.keyboard(false)");
  await page.setViewportSize(upright);
}, 20_000);

test("folding and unfolding keeps scroll position, draft and DOM, with no desktop flash", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const long = await replied(
    engine,
    project,
    ...Array.from({ length: 14 }, (_, index) => `Step ${index + 1} of the trail map, written out`),
  );
  const { page, inset } = await open(engine, `/thread/${long.id}`, duoClosed, { right: 84, bottom: 34 });
  await more(page).tap();
  await menu(page, "Actions").getByRole("menuitem", { name: "Your prompts" }).tap();
  await menu(page, "Your prompts")
    .getByRole("menuitem", { name: /^7 Step 7/ })
    .tap();
  await menu(page, "Your prompts").waitFor({ state: "detached" });
  const heading = page.getByRole("heading", { name: "Step 7 of the trail map, written out" });
  const before = (await box(heading)).y;
  const moved = async () => Math.abs((await box(heading)).y - before);
  await field(page).tap();
  await page.keyboard.type("Keep the map still");
  await field(page).blur();
  await inPage(page.locator("[data-view]"), "element.dataset.kept = 'yes'");
  await page.evaluate(`window.looks = [];
    const look = () => {
      window.looks.push(document.querySelector('[aria-label="Open side panel"]')?.checkVisibility() === true);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);`);
  const looked = () => page.evaluate("window.looks.length") as Promise<number>;
  const frames = async () => {
    const now = await looked();
    await until(looked, (count) => count > now + 3);
  };

  // Unfold to wide open Duo (951×669): inset arrives ~350 ms later.
  await inset({ bottom: 34 });
  await page.setViewportSize(duoOpen);
  await pane(page).waitFor();
  await frames();
  await inset({ right: 84, bottom: 34 });
  await until(
    async () => (await box(header(page))).width,
    (width) => width === duoOpen.width - 84 - 312,
  );
  await frames();
  expect(await moved()).toBeLessThanOrEqual(1);

  // Fold back to closed Duo (466×678).
  await page.setViewportSize(duoClosed);
  await pane(page).waitFor({ state: "detached" });
  await frames();
  expect(await moved()).toBeLessThanOrEqual(1);

  expect(await page.evaluate("window.looks.some(Boolean)")).toBe(false);
  expect(await inPage(page.locator("[data-view]"), "return element.dataset.kept")).toBe("yes");
  expect(await field(page).textContent()).toBe("Keep the map still");
}, 20_000);

test("closed Duo: anchored menus stay clear of the right safe-area inset", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  const { page } = await open(engine, `/thread/${read.id}`, duoClosed, { right: 84, bottom: 34 });
  await more(page).tap();
  const actions = menu(page, "Actions");
  await actions.waitFor();
  const drawn = await box(actions);
  expect(drawn.x).toBeGreaterThanOrEqual(0);
  expect(drawn.x + drawn.width).toBeLessThanOrEqual(duoClosed.width - 84);
}, 20_000);

test("native iOS Duo rail: hides competing header buttons, omits duplicated overflow items, and handles all rail actions", async () => {
  await using engine = await start();
  const { atlas, read } = await world(engine);
  type RailMsg = {
    rail: {
      sub: boolean;
      panes: boolean;
      hubOpen: boolean;
      changesOpen: boolean;
      hasThread: boolean;
      hasDiffs: boolean;
      moreOpen: boolean;
      needsYou: number;
      unread: number;
    };
    appearance: string;
  };
  const { page } = await open(engine, `/thread/${read.id}`, duoOpen, { right: 84, bottom: 34 }, async (page) => {
    await page.addInitScript(`
      (window.slkAppState ??= {}).rail = "right";
      window.railed = [];
      window.webkit = { messageHandlers: { slk: { postMessage: (message) => window.railed.push(message) } } };
    `);
  });
  const said = () => page.evaluate<RailMsg | undefined>("window.railed.at(-1)");
  const ask = (action: string) => page.evaluate(`window.slkApp.railAction(${JSON.stringify(action)})`);

  await until(said, (message) => message?.rail.needsYou === 1);
  expect(await desktopLook(page)).toBe(false);
  // Zero competing horizontal header buttons beside the native vertical rail.
  expect(await logo(page).isVisible()).toBe(false);
  expect(await more(page).isVisible()).toBe(false);
  expect((await said())!.rail).toMatchObject({
    sub: false,
    panes: true,
    hubOpen: true,
    changesOpen: false,
    hasThread: true,
    moreOpen: false,
  });

  // `…` overflow menu opens beside the rail and omits items already promoted to the rail capsule.
  await ask("more");
  const actions = menu(page, "Actions");
  await actions.waitFor();
  await until(said, (message) => message?.rail.moreOpen === true);
  expect(await actions.getByRole("menuitem").allTextContents()).toEqual([
    "Your prompts",
    "Pin thread",
    "Rename thread",
    "Issues",
    "Project settings",
    "Dark appearance",
    "Settings",
  ]);
  const anchored = await box(actions);
  expect(anchored.x + anchored.width).toBeLessThanOrEqual(duoOpen.width - 84);
  // Beside the capsule, whose foot is the composer's: 44 px above the window's.
  expect(anchored.y + anchored.height).toBeGreaterThan(duoOpen.height - 60);
  expect(anchored.y + anchored.height).toBeLessThanOrEqual(duoOpen.height - 44);
  await ask("more");
  await actions.waitFor({ state: "detached" });

  // Changes from the rail opens trailing inspector and auto-collapses the Hub pane.
  await ask("changes");
  await changesPane(page).waitFor();
  await pane(page).waitFor({ state: "detached" });
  await until(said, (message) => message?.rail.changesOpen === true && message.rail.hubOpen === false);

  // Threads from the rail closes Changes and restores the Hub pane.
  await ask("menu");
  await pane(page).waitFor();
  await changesPane(page).waitFor({ state: "detached" });
  await until(said, (message) => message?.rail.changesOpen === false && message.rail.hubOpen === true);

  // The app's own parts take the appearance that was chosen: the system's, until there is one.
  expect((await said())!.appearance).toBe("system");
  await ask("more");
  await actions.getByRole("menuitem", { name: "Dark appearance" }).click();
  await until(said, (message) => message?.appearance === "dark");

  // New thread from the rail starts a thread in the active project.
  await ask("new");
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(page)).toBe(`/project/${atlas.id}/new`);

  // When the app removes the rail (no inset for it), horizontal header controls return cleanly.
  await page.evaluate("window.slkApp.railSide(null)");
  await logo(page).waitFor();
}, 20_000);

test("upright open Duo: the app's rail is in the clock's band, the header under it has the title alone, and `…` opens under the band", async () => {
  await using engine = await start();
  const { atlas, read } = await world(engine);
  const upright = { width: duoOpen.height, height: duoOpen.width };
  const { page } = await open(engine, `/thread/${read.id}`, upright, { top: 82, bottom: 34 }, async (page) => {
    await page.addInitScript(`
      (window.slkAppState ??= {}).rail = "top";
      window.webkit = { messageHandlers: { slk: { postMessage() {} } } };
    `);
  });
  const ask = (action: string) => page.evaluate(`window.slkApp.railAction(${JSON.stringify(action)})`);
  await page.waitForFunction("window.slkApp?.railAction");
  expect(await logo(page).isVisible()).toBe(false);
  expect(await more(page).isVisible()).toBe(false);
  expect((await box(header(page))).y).toBe(82);
  expect(await pane(page).count()).toBe(0);

  await ask("more");
  const actions = menu(page, "Actions");
  await actions.waitFor();
  expect(await actions.getByRole("menuitem", { name: "New thread" }).count()).toBe(0);
  const anchored = await box(actions);
  expect(anchored.y).toBeGreaterThanOrEqual(74);
  expect(anchored.y).toBeLessThan(100);
  expect(anchored.x).toBeGreaterThanOrEqual(0);
  // Left of the middle, under the rail.
  expect(anchored.x).toBeLessThan(upright.width / 2);
  await ask("more");
  await actions.waitFor({ state: "detached" });

  await ask("new");
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(page)).toBe(`/project/${atlas.id}/new`);
}, 20_000);

test("unfolding from closed Duo hands off modal Hub and collapses Hub when Changes is open", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  const { page } = await open(engine, `/thread/${read.id}`, duoClosed, { right: 84, bottom: 34 });

  // Open compact Hub modal, then unfold to wide Duo: modal dismisses cleanly into the leading pane.
  await logo(page).tap();
  await hub(page).waitFor();
  await page.setViewportSize(duoOpen);
  await pane(page).waitFor();
  await hub(page).waitFor({ state: "detached" });

  // Fold back, open full-screen Changes, then unfold: trailing Changes stays open and Hub pane auto-collapses.
  await page.setViewportSize(duoClosed);
  await pane(page).waitFor({ state: "detached" });
  await more(page).tap();
  await menu(page, "Actions").getByRole("menuitem", { name: "Review changes" }).tap();
  await page.getByRole("dialog", { name: "Changes" }).waitFor();
  await page.setViewportSize(duoOpen);
  await changesPane(page).waitFor();
  await page.getByRole("dialog", { name: "Changes" }).waitFor({ state: "detached" });
  expect(await pane(page).count()).toBe(0);
  await fits(page);
}, 20_000);

test("without an inset, as in a Safari tab, closed Duo has the iPhone layout", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  const { page } = await open(engine, `/thread/${read.id}`, duoClosed, {});
  await logo(page).waitFor();
  await more(page).waitFor();
  expect(await pane(page).count()).toBe(0);
  expect((await box(header(page))).width).toBe(duoClosed.width);
}, 20_000);

test("turned landscape without rail or keyboard, phone keeps desktop layout beside side insets", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  for (const [size, upright, turned] of [
    [duoClosed, { right: 84, bottom: 34 }, { left: 84, bottom: 34 }],
    [phone, { top: 47, bottom: 34 }, { right: 47, left: 47, bottom: 21 }],
  ] as const) {
    const { page, inset } = await open(engine, `/thread/${read.id}`, size, upright);
    await inset(turned);
    await page.setViewportSize({ width: size.height, height: size.width });
    await until(() => desktopLook(page), Boolean);
    expect(await pane(page).count()).toBe(0);
    const right = "right" in turned ? turned.right : 0;
    const frame = await box(header(page));
    expect([frame.x, frame.width]).toEqual([turned.left, size.height - turned.left - right]);
  }
}, 20_000);
