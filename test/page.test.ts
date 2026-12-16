// The client in the installed Google Chrome, against the host as it is built: the sign-in, the empty state, the
// project's form, the header, the appearance and the lost connection.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { desktop, fits, focused, launch, signedIn as link, newPage as page, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { startHost, until } from "./host.ts";

let host: Awaited<ReturnType<typeof startHost>>;
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
  // Without Chrome no test of this file runs, and none needs the host.
  if (browser) host = await startHost();
});
afterAll(() => Promise.all([host?.stop(), browser?.close()]));
// Every page has a browser of its own: nothing is signed in, and nothing is chosen.
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

const newPage = (options?: BrowserContextOptions) => page(browser, options);
const signedIn = (at: { url: string; token: string }, options?: BrowserContextOptions) => link(browser, at, options);

const heading = (page: Page, name: string) => page.getByRole("heading", { name });
const light = "rgb(254, 254, 253)";
const dark = "rgb(25, 26, 26)";
/** Whether the page is dark, by its class, and the background that is painted. */
const appearance = (page: Page) =>
  page.evaluate(`({
    dark: document.documentElement.classList.contains("dark"),
    background: getComputedStyle(document.body).backgroundColor,
  })`);
/** Changes the system's appearance to the other one, and waits until the page has heard of it, which is not at once. */
async function system(page: Page, colorScheme: "light" | "dark") {
  // The query is kept, and its listener with it.
  const heard = page.evaluate(`new Promise((resolve) => {
    window.systemAppearance = matchMedia("(prefers-color-scheme: dark)");
    window.systemAppearance.addEventListener("change", resolve, { once: true });
  })`);
  await page.emulateMedia({ colorScheme });
  await heard;
}
test("the printed link signs the browser in, and the token leaves the address", async () => {
  const page = await signedIn(host);
  await heading(page, "Where should we start?").waitFor();
  expect(page.url()).toBe(`${host.url}/`);
  expect(await page.context().cookies()).toMatchObject([{ value: host.token, httpOnly: true, sameSite: "Strict" }]);
  // The cookie keeps the browser signed in.
  await page.goto(`${host.url}/`);
  await heading(page, "Where should we start?").waitFor();
});

test("without the link, the sign-in screen takes a pasted token, and says when it is wrong", async () => {
  const page = await newPage();
  await page.goto(`${host.url}/#token=wrong`);
  await heading(page, "Sign in to slk").waitFor();
  expect(page.url()).toBe(`${host.url}/`);
  const token = page.getByLabel("Token");
  await focused(token);
  await token.fill("wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect(await page.getByRole("alert").textContent()).toBe("That token is wrong.");
  // What was wrong is gone once the token is changed.
  await token.fill(` ${host.token} `);
  expect(await page.getByRole("alert").count()).toBe(0);
  await token.press("Enter");
  await heading(page, "Where should we start?").waitFor();
});

test("a link that is pasted into a tab at the sign-in screen signs in", async () => {
  const page = await newPage();
  await page.goto(`${host.url}/`);
  await heading(page, "Sign in to slk").waitFor();
  // Only what follows the `#` changes, so the browser loads nothing.
  await page.goto(`${host.url}/#token=${host.token}`);
  await heading(page, "Where should we start?").waitFor();
  expect(page.url()).toBe(`${host.url}/`);
});

test("a browser whose token is no longer the host's is back at the sign-in screen", async () => {
  await using first = await startHost();
  const page = await signedIn(first);
  await heading(page, "Where should we start?").waitFor();
  await first.stop({ keep: true });
  rmSync(join(first.home, "token"));
  await using _second = await startHost({ folder: first.folder, env: { SLK_PORT: String(first.port) } });
  await heading(page, "Sign in to slk").waitFor();
  expect(await heading(page, "Where should we start?").count()).toBe(0);
}, 20_000);

test("the empty state leads to the first project, and the form says what the host refuses", async () => {
  await using engine = await start();
  const page = await signedIn(engine);
  await heading(page, "Where should we start?").waitFor();
  await fits(page);
  await page.getByRole("button", { name: "Add your first project" }).click();
  await heading(page, "Add a project").waitFor();
  await fits(page);
  const name = page.getByLabel("Project name");
  const folder = page.getByLabel("Working folder");
  const alert = page.getByRole("alert");
  await focused(name);

  await name.fill("  ");
  await folder.fill("  ");
  await page.getByRole("button", { name: "Create project" }).click();
  await alert.waitFor();
  expect(await alert.textContent()).toBe("Enter a name and working folder.");
  await name.fill("Ridgeline");
  expect(await alert.count()).toBe(0);
  await folder.fill(join(engine.folder, "nowhere"));
  await folder.press("Enter");
  await alert.waitFor();
  expect(await alert.textContent()).toBe("That folder does not exist.");

  // Cancel goes back, and the form starts empty again.
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add your first project" }).click();
  expect(await name.inputValue()).toBe("");
  await name.fill("Ridgeline");
  // A folder of the home folder, which for the host of a test is the folder it runs in.
  mkdirSync(join(engine.folder, "ridgeline"));
  await folder.fill("~/ridgeline");
  await page.getByRole("button", { name: "Create project" }).click();

  // The frame: a thread is started in the project, which is named under the composer, with its folder. The keyboard
  // is in the composer's field (test/composer.test.ts).
  await heading(page, "Start a thread").waitFor();
  await page.getByRole("banner").getByText("New thread").waitFor();
  await page.getByText("Ridgeline", { exact: true }).waitFor();
  expect(await page.getByText(engine.projects()[0]!.folder, { exact: true }).count()).toBe(1);
  await focused(page.getByRole("textbox", { name: "Message" }));
  await fits(page);
});

test("the project's settings page changes the project, and says when its name or folder is another project's", async () => {
  await using engine = await start();
  const one = await engine.project("One");
  const two = await engine.project("Two");
  const page = await signedIn(engine);
  await page.getByText("One", { exact: true }).waitFor();

  const more = page.getByRole("button", { name: "Actions" });
  await more.click();
  await page.getByRole("menuitem", { name: "Project settings" }).click();
  const form = page.getByRole("main");
  await form.getByRole("heading", { name: "Project settings" }).waitFor();
  await fits(page);
  const name = form.getByLabel("Project name");
  const folder = form.getByLabel("Working folder");
  const alert = form.getByRole("alert");
  await focused(name);
  expect([await name.inputValue(), await folder.inputValue()]).toEqual(["One", one.folder]);

  await name.fill("Two");
  await name.press("Enter");
  await alert.waitFor();
  expect(await alert.textContent()).toBe("That project name is already in use.");
  await name.fill("One");
  await folder.fill(two.folder);
  await form.getByRole("button", { name: "Save changes" }).click();
  await alert.waitFor();
  expect(await alert.textContent()).toBe("That folder already belongs to a project.");

  // Leaving the page changes nothing.
  await page.goBack();
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(engine.projects().map((project) => project.name)).toEqual(["One", "Two"]);

  // By the keyboard: Enter opens the menu at its first entry, the fourth is the project's, and Enter opens that.
  await more.focus();
  await page.keyboard.press("Enter");
  await focused(page.getByRole("menuitem", { name: /^Commands/ }));
  for (const name of ["Search threads", "New thread", "Project settings"]) {
    await page.keyboard.press("ArrowDown");
    await focused(page.getByRole("menuitem", { name }));
  }
  await page.keyboard.press("Enter");
  // The keyboard is in the first field; saved, the page goes back to where it was opened from.
  await focused(name);
  expect(await name.inputValue()).toBe("One");
  await name.fill("Atlas");
  await form.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(engine.projects().map((project) => project.name)).toEqual(["Atlas", "Two"]);
});

test("the header shows the project, the thread and how many threads are unread", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const page = await signedIn(engine);
  const header = page.getByRole("banner");
  const logo = header.getByRole("button", { name: /^slk menu/ });
  // Without a thread, one is started: the header says so, and the project is named under the composer.
  await header.getByText("New thread").waitFor();
  expect(await header.getByText("Ridgeline").count()).toBe(0);
  expect(await logo.getAttribute("aria-label")).toBe("slk menu");
  expect(await logo.innerText()).toBe("");
  // Without a thread there is no side panel to open.
  expect(await header.getByRole("button").count()).toBe(2);

  const thread = await engine.thread(project);
  await engine.ask(thread, "Journal landing page", "Done.");
  // The frame stays where it is. The start address shows the thread that was last active.
  await page.goto(`${engine.url}/`);
  await header.getByRole("button", { name: "Journal landing page" }).waitFor();
  await header.getByRole("button", { name: "Open side panel" }).waitFor();

  // That one is on screen, and so it is read (test/thread.test.ts): the count is of the others. The frame does not
  // turn to another thread that is active later.
  const later = await engine.thread(project);
  await engine.ask(later, "Trail map preview", "Done.");
  await until(
    () => logo.getAttribute("aria-label"),
    (label) => label === "slk menu · 0 need you, 1 unread",
  );
  expect(await logo.innerText()).toBe("1");
  expect(await header.getByRole("button", { name: "Journal landing page" }).count()).toBe(1);
  await fits(page);

  // The three parts are on one line, with the title in the middle of the window. The phone's title, which also names
  // the project, is hidden.
  const title = (await header.getByText("Ridgeline").filter({ visible: true }).locator("..").boundingBox())!;
  expect(title.x + title.width / 2).toBeCloseTo(desktop.width / 2, 0);

  await engine.sync.updateThread(later.id, { unread: false });
  await until(
    () => logo.innerText(),
    (text) => text === "",
  );

  // The start is the thread that was last active wherever the lists have it: a pinned one comes first there.
  await engine.sync.updateThread(thread.id, { pinned: true });
  await page.goto(`${engine.url}/`);
  await header.getByRole("button", { name: "Trail map preview" }).waitFor();
});

test("the appearance follows the system until it is switched, and the choice survives a reload", async () => {
  await using engine = await start();
  await engine.project();
  const page = await signedIn(engine, { colorScheme: "dark" });
  const more = page.getByRole("button", { name: "Actions" });
  await more.waitFor();
  expect(await appearance(page)).toEqual({ dark: true, background: dark });
  await system(page, "light");
  expect(await appearance(page)).toEqual({ dark: false, background: light });

  await more.click();
  await page.getByRole("menuitem", { name: "Dark appearance" }).click();
  expect(await appearance(page)).toEqual({ dark: true, background: dark });
  await more.click();
  await page.getByRole("menuitem", { name: "Light appearance" }).waitFor();
  await page.keyboard.press("Escape");

  // The choice stays when the system changes, and when the page is loaded again.
  await system(page, "dark");
  await system(page, "light");
  expect(await appearance(page)).toEqual({ dark: true, background: dark });
  await page.reload();
  await more.waitFor();
  expect(await appearance(page)).toEqual({ dark: true, background: dark });

  await more.click();
  await page.getByRole("menuitem", { name: "Light appearance" }).click();
  await system(page, "dark");
  expect(await appearance(page)).toEqual({ dark: false, background: light });
  await page.reload();
  await more.waitFor();
  expect(await appearance(page)).toEqual({ dark: false, background: light });
});

test("the first paint has the appearance, before a script of the client has run", async () => {
  for (const { system, chosen, expected } of [
    { system: "dark", chosen: null, expected: { dark: true, background: dark } },
    { system: "light", chosen: null, expected: { dark: false, background: light } },
    { system: "light", chosen: "dark", expected: { dark: true, background: dark } },
    { system: "dark", chosen: "light", expected: { dark: false, background: light } },
  ] as const) {
    const page = await newPage({ colorScheme: system });
    // The choice of an earlier visit.
    if (chosen) await page.addInitScript(`localStorage.setItem("slk-appearance", "${chosen}")`);
    // The client's scripts do not arrive until the page is painted.
    const painted = Promise.withResolvers<void>();
    await page.route("**/*.js", async (route) => {
      await painted.promise;
      await route.continue();
    });
    await page.goto(`${host.url}/`, { waitUntil: "commit" });
    await page.waitForFunction(`performance.getEntriesByType("paint").length > 0`);
    expect(await appearance(page)).toEqual(expected);
    expect(await page.locator("#app").innerHTML()).toBe("");
    painted.resolve();
    await heading(page, "Sign in to slk").waitFor();
    expect(await appearance(page)).toEqual(expected);
  }
});

test("the frame is painted without the menu's script, and the menu takes its button's place once it has arrived", async () => {
  await using engine = await start();
  await engine.project();
  for (const act of ["press", "focus"] as const) {
    const page = await newPage();
    let asked = false;
    const arrived = Promise.withResolvers<void>();
    await page.route(/\/assets\/menu-[a-z0-9]+\.js$/, async (route) => {
      asked = true;
      await arrived.promise;
      await route.continue();
    });
    await page.goto(`${engine.url}/#token=${engine.token}`);
    const more = page.getByRole("button", { name: "Actions" });
    await (act === "press" ? more.click() : more.focus());
    await until(
      () => asked,
      (asked) => asked,
    );
    expect(await page.getByRole("menu").count()).toBe(0);
    arrived.resolve();
    // A press before the menu was there opens it. The keyboard stays at the button, which is another one now.
    if (act === "press") await page.getByRole("menuitem", { name: "Dark appearance" }).waitFor();
    else await focused(page.locator("[data-slot=dropdown-menu-trigger]"));
  }
});

test("says that it is reconnecting while the host is away, and goes on when the host is back", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  const page = await signedIn(engine);
  await page.getByText("Ridgeline", { exact: true }).waitFor();
  const reconnecting = page.getByRole("status").getByText("Reconnecting…");
  expect(await reconnecting.count()).toBe(0);

  await engine.stop({ keep: true });
  await reconnecting.waitFor();
  // What the page had stays.
  expect(await page.getByText("Ridgeline", { exact: true }).count()).toBe(1);

  await using again = await start({ folder: engine.folder, port: engine.port });
  await reconnecting.waitFor({ state: "detached" });
  await again.sync.updateProject(project.id, { name: "Atlas" });
  await page.getByText("Atlas", { exact: true }).waitFor();
}, 20_000);

test("nothing is wider than a phone, and its text fields are large enough not to be zoomed", async () => {
  await using engine = await start();
  const page = await newPage({ viewport: phone, hasTouch: true, isMobile: true });
  const sizes = (page: Page) =>
    page.evaluate(
      // Text fields only: iOS zooms into a field that takes text, not into the checkbox under a switch.
      `[...document.querySelectorAll("input:not([type=checkbox], [type=radio], [type=hidden])")].map((field) => parseFloat(getComputedStyle(field).fontSize))`,
    );
  await page.goto(`${engine.url}/`);
  await heading(page, "Sign in to slk").waitFor();
  await fits(page);
  expect(await sizes(page)).toEqual([16]);
  await page.getByLabel("Token").fill(engine.token);
  await page.getByRole("button", { name: "Sign in" }).click();
  await heading(page, "Where should we start?").waitFor();
  await fits(page);
  await page.getByRole("button", { name: "Add your first project" }).click();
  await heading(page, "Add a project").waitFor();
  await fits(page);
  expect(await sizes(page)).toEqual([16, 16]);

  // A header with more text than it has room for.
  const project = await engine.project("A project with a name that is longer than a phone is wide");
  const thread = await engine.thread(project);
  await engine.ask(thread, "A thread whose title is also much longer than the header of a phone", "Done.");
  await page.goto(`${engine.url}/thread/${thread.id}`);
  const header = page.getByRole("banner");
  // The phone's title names the project over the thread (test/phone.test.ts).
  await header.getByRole("button", { name: /^A project with a name .* A thread whose title/ }).waitFor();
  await fits(page);
  await header.getByRole("button", { name: "Actions" }).tap();
  await page.getByRole("menu", { name: "Actions" }).waitFor();
  await fits(page);
  await page.getByRole("menuitem", { name: "Project settings" }).tap();
  await page.getByRole("main").getByRole("heading", { name: "Project settings" }).waitFor();
  await page.getByRole("menu", { name: "Actions" }).waitFor({ state: "detached" });
  await fits(page);
  expect(await sizes(page)).toEqual([16, 16]);
});

test("a page of an earlier build offers the update, and loads it only when asked", async () => {
  const page = await newPage();
  // The browser kept a page of another build, and keeps it: whenever the page is loaded, it names that build.
  await page.addInitScript(`new MutationObserver(() => {
    const build = document.querySelector('meta[name="slk-build"]');
    if (build) build.content = "0000000000000000";
  }).observe(document, { childList: true, subtree: true });`);
  let loads = 0;
  page.on("load", () => loads++);
  await page.goto(`${host.url}/#token=${host.token}`);
  // At the window's foot: nothing else is shown, since the host sends nothing else to an earlier build.
  const reload = page.getByRole("status").getByRole("button", { name: "Reload" });
  await reload.waitFor();
  await page.waitForTimeout(500);
  expect(loads).toBe(1);
  await reload.click();
  await until(
    () => loads,
    (count) => count === 2,
  );
  // Still the earlier build: offered again, and not loaded again.
  await reload.waitFor();
  await page.waitForTimeout(500);
  expect(loads).toBe(2);
});
