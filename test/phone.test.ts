// The iPhone layout (v2 Apple HIG, zero drawers), in Google Chrome as an iPhone (390×844, touch) against the built
// host: compact header (`< [● N]`, project over title with anchored Your prompts dropdown, quiet Changes icon when
// diffs exist, anchored `…` menu), full-parity Threads Hub (`Inbox ▾` scope dropdown, top search, filter pills +
// Mark read, row actions), touch Model & effort menu, safe areas, 44 px hit targets, narrowest phone, and Android PWA.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright-core";
import type { Project } from "../host/contract.ts";
import { fits, inPage, launch, signedIn as link, newPage, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
const iPhone = { viewport: phone, hasTouch: true, isMobile: true };
/** A page of an iPhone that is signed in at `path`, once the menus' script is there. */
async function signedIn(engine: Engine, path: string, options: BrowserContextOptions = iPhone) {
  const page = await link(browser, engine, options, path);
  await page.locator('[data-slot="dropdown-menu-trigger"]').first().waitFor();
  return page;
}
const path = (page: Page) => new URL(page.url()).pathname;
const header = (page: Page) => page.getByRole("banner");
const logo = (page: Page) => header(page).getByRole("button", { name: /^slk menu/ });
const more = (page: Page) => header(page).getByRole("button", { name: "Actions" });
const hub = (page: Page) => page.getByRole("dialog", { name: "Threads" });
const menu = (page: Page, name: string) => page.getByRole("menu", { name });
/** The titles of the rows of a part of the Threads Hub, in order. */
const titles = (part: Locator) => part.locator("[data-row] strong").allTextContents();
const box = async (element: Locator) => (await element.boundingBox())!;

/** A thread with prompts and their replies, read. */
async function replied(engine: Engine, project: Project, ...prompts: string[]) {
  const thread = await engine.thread(project);
  for (const prompt of prompts) await engine.ask(thread, prompt, `Done: ${prompt}`);
  await engine.sync.updateThread(thread.id, { unread: false });
  return thread;
}

/** Two projects, and threads that are read, unread, waiting on a question and archived. */
async function world(engine: Engine) {
  const ridgeline = await engine.project("Ridgeline");
  const atlas = await engine.project("Atlas");
  const old = await replied(engine, atlas, "Old export");
  await engine.sync.updateThread(old.id, { archived: true });
  const read = await replied(engine, atlas, "Simplify sign-in", "Add a passkey");
  const unread = await engine.thread(ridgeline);
  await engine.ask(unread, "Trail map interactions", "Keep the map still while scrolling");
  const asks = await engine.thread(ridgeline);
  engine.provider.script({
    chunks: ["The map could open two ways."],
    tool: {
      name: "ask_user",
      args: {
        question: "Where should the map open?",
        options: [
          { title: "Full-screen pushed view", description: "" },
          { title: "Below the image", description: "" },
        ],
      },
    },
  });
  await engine.sync.send(asks.id, "Journal landing page");
  await engine.row(asks, (row) => row.state === "waiting");
  return { ridgeline, atlas, old, read, unread, asks };
}

/**
 * Expects that a finger reaches the element across at least 44 px, in width and in height, through its centre: its
 * target is as large as Apple asks, however small it is drawn.
 */
async function reaches(element: Locator) {
  const target = await inPage<number[]>(
    element,
    `const box = element.getBoundingClientRect();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const at = (dx, dy) => element.contains(document.elementFromPoint(x + dx, y + dy));
    const reach = (dx, dy) => {
      let steps = 0;
      while (at(dx * (steps + 1), dy * (steps + 1))) steps++;
      return steps;
    };
    return [reach(-1, 0) + 1 + reach(1, 0), reach(0, -1) + 1 + reach(0, 1)];`,
  );
  expect([await element.getAttribute("aria-label"), ...target.map((side) => side >= 44)]).toEqual([
    await element.getAttribute("aria-label"),
    true,
    true,
  ]);
}

/** A colour as the page computes it, `rgb(…)`, from how a token writes it. */
const toRgb = (page: Page) => (color: unknown) =>
  page.evaluate<string>(`(() => {
    const probe = document.createElement("i");
    probe.style.color = ${JSON.stringify(String(color).trim())};
    document.body.append(probe);
    const rgb = getComputedStyle(probe).color;
    probe.remove();
    return rgb;
  })()`);

test("the phone header has `< [● N]`, project over title with anchored Your prompts menu, and anchored `…`", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  const page = await signedIn(engine, `/thread/${read.id}`);
  const title = header(page).getByRole("button", { name: "Atlas Simplify sign-in" });
  await title.waitFor();
  // Leading Hub button shows urgent amber dot & count 1 (one waiting thread).
  expect(await logo(page).innerText()).toBe("1");
  const dots = await inPage<string[]>(
    logo(page),
    `return [...element.querySelectorAll("span")].filter((part) => part.checkVisibility()).map((part) => getComputedStyle(part).backgroundColor).filter((color) => color !== "rgba(0, 0, 0, 0)")`,
  );
  expect(dots).toContain(
    await toRgb(page)(await page.evaluate(`getComputedStyle(document.body).getPropertyValue("--wait")`)),
  );
  expect(await header(page).getByRole("button", { name: "Open side panel" }).isHidden()).toBe(true);
  // No Changes header button when thread has no diffs.
  expect(await header(page).getByRole("button", { name: "Review changes" }).count()).toBe(0);
  // Overscroll behavior prevents window rubber-banding.
  expect(
    await page.evaluate(
      `[document.documentElement, document.body].map((element) => getComputedStyle(element).overscrollBehavior)`,
    ),
  ).toEqual(["none", "none"]);
  // Project over title, centered.
  const [project, name] = [await box(title.locator("small")), await box(title.locator("strong"))];
  expect(project.y + project.height).toBeLessThanOrEqual(name.y + 1);
  expect(Math.abs(project.x + project.width / 2 - phone.width / 2)).toBeLessThan(8);
  expect(await box(more(page))).toMatchObject({ width: 38, height: 38 });
  const size = (element: Locator) => inPage<string>(element, "return getComputedStyle(element).fontSize");
  expect(await size(page.getByRole("heading", { level: 1, name: "Simplify sign-in" }))).toBe("28px");
  expect(await size(page.getByRole("main").locator("article"))).toBe("17px");
  await fits(page);

  // Title opens an anchored pull-down menu (not a bottom-sheet drawer) and jumps to a prompt.
  await title.tap();
  const prompts = menu(page, "Your prompts");
  await prompts.waitFor();
  const dropped = await box(prompts);
  // Anchored near the header, NOT rising from the bottom of the screen.
  expect(dropped.y).toBeLessThan(120);
  expect(dropped.y + dropped.height).toBeLessThan(phone.height - 100);
  await fits(page);
  await prompts.getByRole("menuitem", { name: "1 Simplify sign-in" }).tap();
  await prompts.waitFor({ state: "detached" });
  const first = page.getByRole("heading", { level: 1, name: "Simplify sign-in" });
  await until(
    () => box(first),
    (heading) => heading.y >= 48 && heading.y < 200,
  );
});

test("the Hub has scope switching (Inbox, Projects, Archive, Add project), filters, Mark read, search, and row actions", async () => {
  await using engine = await start();
  const { ridgeline, read, unread } = await world(engine);
  const page = await signedIn(engine, `/thread/${read.id}`);
  await logo(page).tap();
  const threads = hub(page);
  await threads.waitFor();
  expect(await box(threads)).toEqual({ x: 0, y: 0, width: phone.width, height: phone.height });
  expect(await titles(threads.getByRole("region", { name: "Needs you" }))).toEqual(["Journal landing page"]);
  expect(await titles(threads.getByRole("region", { name: "Unread" }))).toEqual(["Trail map interactions"]);
  expect(await titles(threads.getByRole("region", { name: "Recent" }))).toEqual(["Simplify sign-in"]);
  // Keyboard does not auto-open when opening the Hub.
  expect(await page.evaluate(`document.activeElement.tagName`)).not.toBe("INPUT");
  await fits(page);

  // Filter pills filter the list inline.
  await threads.getByRole("button", { name: "Needs you" }).tap();
  expect(await titles(threads)).toEqual(["Journal landing page"]);
  await threads.getByRole("button", { name: "Unread" }).tap();
  expect(await titles(threads)).toEqual(["Trail map interactions"]);
  await threads.getByRole("button", { name: "All" }).tap();

  // Scope dropdown switches to a project or Archive.
  await threads.getByRole("button", { name: "Scope: Inbox" }).tap();
  const scopeMenu = page.getByRole("menu");
  await scopeMenu.getByRole("menuitem", { name: /^Atlas/ }).tap();
  await threads.getByRole("button", { name: "Scope: Atlas" }).waitFor();
  expect(await titles(threads)).toEqual(["Simplify sign-in"]);

  await threads.getByRole("button", { name: "Scope: Atlas" }).tap();
  await page
    .getByRole("menu")
    .getByRole("menuitem", { name: /^Archive/ })
    .tap();
  await threads.getByRole("button", { name: "Scope: Archive" }).waitFor();
  expect(await titles(threads)).toEqual(["Old export"]);

  await threads.getByRole("button", { name: "Scope: Archive" }).tap();
  await page
    .getByRole("menu")
    .getByRole("menuitem", { name: /^Inbox/ })
    .tap();
  await threads.getByRole("button", { name: "Scope: Inbox" }).waitFor();

  // Search finds threads across every project and the archive.
  const search = threads.getByRole("textbox", { name: "Search threads" });
  await search.tap();
  await search.fill("atlas");
  await until(
    () => titles(threads.getByRole("region", { name: "Results" })),
    (found) => found.join() === "Simplify sign-in,Old export",
  );
  await search.fill("nothing like it");
  await threads.getByText("No matching threads").waitFor();
  await search.fill("");
  await threads.getByRole("region", { name: "Unread" }).waitFor();

  // Row context menu supports pin/archive/mark read.
  const targetRow = threads.locator("[data-row]").filter({ hasText: "Trail map interactions" });
  await targetRow.click({ button: "right" });
  const ctxMenu = page.getByRole("menu");
  await ctxMenu.getByRole("menuitem", { name: "Pin thread" }).tap();
  await ctxMenu.waitFor({ state: "detached" });

  // Mark read clears unread threads.
  await threads.getByRole("button", { name: "Mark read" }).tap();
  await threads.getByRole("region", { name: "Unread" }).waitFor({ state: "detached" });

  // Selecting a thread closes the Hub and navigates.
  await threads.locator("[data-row]").filter({ hasText: "Trail map interactions" }).tap();
  await threads.waitFor({ state: "detached" });
  expect(path(page)).toBe(`/thread/${unread.id}`);

  // New thread starts in the active project.
  await logo(page).tap();
  await threads.getByRole("button", { name: "New thread" }).tap();
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(page)).toBe(`/project/${ridgeline.id}/new`);
});

test("`…` is an anchored pull-down menu, and Model & effort is a touch pop-up menu (zero bottom drawers)", async () => {
  await using engine = await start();
  const { atlas, read } = await world(engine);
  const page = await signedIn(engine, `/thread/${read.id}`);
  await more(page).tap();
  const actions = menu(page, "Actions");
  await actions.waitFor();
  const itemTexts = await actions.getByRole("menuitem").allTextContents();
  expect(itemTexts).toEqual([
    "Review changes",
    "Your prompts",
    "Pin thread",
    "Rename thread",
    "New thread",
    "Issues",
    "Project settings",
    "Dark appearance",
    "Settings",
  ]);
  const anchored = await box(actions);
  // Anchored near the top-right trigger, NOT a bottom sheet.
  expect(anchored.y).toBeLessThan(120);
  expect(anchored.y + anchored.height).toBeLessThan(phone.height - 100);
  await fits(page);

  // Your prompts from `…` opens the anchored prompts menu.
  await actions.getByRole("menuitem", { name: "Your prompts" }).tap();
  const prompts = menu(page, "Your prompts");
  await prompts.getByRole("menuitem", { name: "2 Add a passkey" }).waitFor();
  await page.keyboard.press("Escape");
  await prompts.waitFor({ state: "detached" });

  // Touch Model & effort menu opens above the composer with segmented Effort buttons.
  const modelButton = page.getByRole("button", { name: "Choose model" });
  await modelButton.tap();
  const modelMenu = menu(page, "Model and effort");
  await modelMenu.waitFor();
  await modelMenu.getByRole("group", { name: "Effort" }).waitFor();
  const modelBox = await box(modelMenu);
  expect(modelBox.width).toBeLessThanOrEqual(296);
  await fits(page);
  await page.keyboard.press("Escape");
  await modelMenu.waitFor({ state: "detached" });

  // What a key opens takes the menu's place.
  await more(page).tap();
  await actions.waitFor();
  await page.keyboard.press("ControlOrMeta+K");
  await page.getByRole("dialog", { name: "Commands" }).waitFor();
  await actions.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Commands" }).waitFor({ state: "detached" });

  // Appearance toggles dark mode and theme-color meta tags.
  const bars = () =>
    page.evaluate(`[...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => meta.content)`);
  expect(await bars()).toEqual(["#fefefd", "#fefefd"]);
  await more(page).tap();
  await actions.getByRole("menuitem", { name: "Dark appearance" }).tap();
  await actions.waitFor({ state: "detached" });
  expect(await page.evaluate(`document.documentElement.classList.contains("dark")`)).toBe(true);
  expect(await bars()).toEqual(["#191a1a", "#191a1a"]);
  await page.reload();
  expect(await bars()).toEqual(["#191a1a", "#191a1a"]);

  // Settings and Project settings push cleanly under the phone header with `< Back`.
  await more(page).tap();
  for (const [entry, at] of [
    ["Settings", "/settings"],
    ["Project settings", `/project/${atlas.id}/settings`],
  ] as const) {
    await actions.getByRole("menuitem", { name: entry, exact: true }).tap();
    await page.getByRole("main").getByRole("heading", { level: 1, name: entry }).waitFor();
    expect(path(page)).toBe(at);
    expect(await page.getByRole("dialog").count()).toBe(0);
    const main = await box(page.getByRole("main"));
    expect([main.x, main.y, main.width]).toEqual([0, (await box(header(page))).height, phone.width]);
    await fits(page);
    await reaches(header(page).getByRole("button", { name: "Back", exact: true }));
    await header(page).getByRole("button", { name: "Back", exact: true }).tap();
    await until(
      () => path(page),
      (now) => now === `/thread/${read.id}`,
    );
    await more(page).tap();
  }
  await actions.getByRole("menuitem", { name: "New thread" }).tap();
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(page)).toBe(`/project/${atlas.id}/new`);

  // No orphan leading separator in `…` when no thread is active (`/project/:id/new`).
  await more(page).tap();
  await actions.waitFor();
  expect(
    await inPage<string | null>(actions, "return element.firstElementChild?.getAttribute('role') ?? null"),
  ).not.toBe("separator");
  await page.keyboard.press("Escape");
  await actions.waitFor({ state: "detached" });
});

test("a waiting question has the composer's Question pill, which goes to it", async () => {
  await using engine = await start();
  const { asks } = await world(engine);
  const page = await signedIn(engine, `/thread/${asks.id}`);
  const pill = page.getByRole("button", { name: /^Jump to question/ });
  await pill.waitFor();
  expect(await pill.innerText()).toBe("Question");
  const card = page.locator('[data-question="waiting"]');
  await card.waitFor();
  await pill.tap();
  await until(
    () => box(card),
    (place) => place.y < phone.height && place.y + place.height > 0,
  );
  await fits(page);
});

test("what matters stays inside the safe areas, on every side", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  const page = await signedIn(engine, `/thread/${read.id}`);
  const cdp = await page.context().newCDPSession(page);
  const insets = (top: number, right: number, bottom: number, left: number) =>
    cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top, right, bottom, left } } as never);
  // Upright, as an iPhone with the island: status bar at top, home indicator at foot.
  await insets(47, 0, 34, 0);
  await until(
    () => box(header(page)),
    (banner) => banner.y === 47,
  );
  const composer = await box(page.getByRole("textbox", { name: "Message" }).locator(".."));
  expect(composer.y + composer.height).toBe(phone.height - 34 - 10);
  await logo(page).tap();
  const threads = hub(page);
  await threads.waitFor();
  expect((await box(threads.getByRole("button", { name: "Scope: Inbox" }))).y).toBeGreaterThanOrEqual(47 + 4);
  expect(
    await inPage(
      threads.getByRole("navigation", { name: "Threads" }),
      "return getComputedStyle(element).paddingBottom",
    ),
  ).toBe(`${34 + 18}px`);
  await threads.getByRole("button", { name: "Close" }).tap();
  await more(page).tap();
  await menu(page, "Actions").getByRole("menuitem", { name: "Settings", exact: true }).tap();
  const settings = page.getByRole("main");
  await settings.getByRole("region", { name: "About" }).waitFor();
  expect((await box(header(page))).y).toBe(47);
  const about = settings.getByRole("region", { name: "About" });
  await inPage(settings.locator("> *"), "element.scrollTop = element.scrollHeight");
  expect((await box(about)).y + (await box(about)).height).toBeLessThanOrEqual(phone.height - 34);
  await page.goBack();
  await page.getByRole("textbox", { name: "Message" }).waitFor();

  // Turned landscape: island and corners at the sides.
  await page.setViewportSize({ width: phone.height, height: phone.width });
  await insets(0, 47, 21, 47);
  await until(
    () => box(header(page)),
    (banner) => banner.x === 47 && banner.width === phone.height - 2 * 47,
  );
  const turned = await box(page.getByRole("textbox", { name: "Message" }).locator(".."));
  expect(turned.y + turned.height).toBeLessThanOrEqual(phone.width - 21);
  await fits(page);
});

test("everything a finger taps on the phone is at least 44 px to it", async () => {
  await using engine = await start();
  const { asks } = await world(engine);
  const page = await signedIn(engine, `/thread/${asks.id}`);
  await page.getByRole("button", { name: /^Jump to question/ }).waitFor();
  for (const element of [
    logo(page),
    header(page).getByRole("button", { name: /^Ridgeline / }),
    more(page),
    page.getByRole("button", { name: "Attach" }),
    page.getByRole("button", { name: /^Jump to question/ }),
    page.getByRole("button", { name: "Choose model" }),
    page.getByRole("button", { name: "Stop" }),
  ])
    await reaches(element);

  await logo(page).tap();
  const threads = hub(page);
  await threads.waitFor();
  // In the frame it opens, the browser has not drawn its rows yet (`content-visibility`), and a finger's point misses them.
  await page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
  for (const element of [
    threads.getByRole("button", { name: "Scope: Inbox" }),
    threads.getByRole("button", { name: "New thread" }),
    threads.getByRole("button", { name: "Settings" }),
    threads.getByRole("button", { name: "Close" }),
    threads.locator("label").filter({ has: page.getByRole("textbox", { name: "Search threads" }) }),
    ...(await threads.locator("[data-row]").all()),
  ])
    await reaches(element);
  await threads.getByRole("button", { name: "Close" }).tap();

  await more(page).tap();
  const actions = menu(page, "Actions");
  await actions.waitFor();
  for (const element of await actions.getByRole("menuitem").all()) await reaches(element);
  await actions.getByRole("menuitem", { name: "Your prompts" }).tap();
  const prompts = menu(page, "Your prompts");
  await prompts.waitFor();
  for (const element of await prompts.getByRole("menuitem").all()) await reaches(element);
});

test("nothing is wider than the narrowest phone, with long names and titles", async () => {
  await using engine = await start();
  const { read, atlas } = await world(engine);
  await engine.sync.updateProject(atlas.id, { name: "A project whose name is longer than a phone is wide" });
  await engine.sync.updateThread(read.id, {
    title: "A thread whose title is much longer than a phone is wide, and more",
  });
  for (const width of [390, 320]) {
    const page = await signedIn(engine, `/thread/${read.id}`, { ...iPhone, viewport: { width, height: 568 } });
    await header(page)
      .getByRole("button", { name: /^A project whose name/ })
      .waitFor();
    await fits(page);
    await logo(page).tap();
    await hub(page).waitFor();
    await fits(page);
    await hub(page).getByRole("button", { name: "Close" }).tap();
    await more(page).tap();
    await menu(page, "Actions").waitFor();
    await fits(page);
    await menu(page, "Actions").getByRole("menuitem", { name: "Your prompts" }).tap();
    await menu(page, "Your prompts").waitFor();
    await fits(page);
    await page.context().close();
  }
});

test("slk is an app of Android's Home Screen: its manifest, icons and tags, and the token is pasted once", async () => {
  await using engine = await start();
  const page = await newPage(browser, iPhone);
  await page.goto(`${engine.url}/`);
  await page.getByLabel("Token").fill(engine.token);
  await page.getByRole("button", { name: "Sign in" }).tap();
  await page.getByRole("heading", { name: "Where should we start?" }).waitFor();
  await fits(page);
  await page.reload();
  await page.getByRole("heading", { name: "Where should we start?" }).waitFor();

  const tags = await page.evaluate(`Object.fromEntries(
    [...document.querySelectorAll("meta[name]")].map((meta) => [meta.name + (meta.media ? " " + meta.media : ""), meta.content]),
  )`);
  expect(tags).toMatchObject({
    viewport: "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content",
    "mobile-web-app-capable": "yes",
    "theme-color (prefers-color-scheme: light)": "#fefefd",
    "theme-color (prefers-color-scheme: dark)": "#fefefd",
  });
  expect(await toRgb(page)("#fefefd")).toBe(await page.evaluate(`getComputedStyle(document.body).backgroundColor`));
  const cdp = await page.context().newCDPSession(page);
  const { errors, data } = (await cdp.send("Page.getAppManifest")) as { errors: unknown[]; data: string };
  expect(errors).toEqual([]);
  expect(JSON.parse(data)).toMatchObject({ name: "slk", display: "standalone" });
  expect(
    ((await cdp.send("Page.getInstallabilityErrors")) as { installabilityErrors: unknown[] }).installabilityErrors,
  ).toEqual([{ errorId: "in-incognito", errorArguments: [] }]);
  expect(await page.locator('meta[name^="apple-"]').count()).toBe(0);
});
