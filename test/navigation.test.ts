// Moving around, in the installed Google Chrome against the host as it is built: the addresses and the start, the
// logo's menu with the inbox by the one rule, its search, a thread's actions, the projects and the archive, a new
// project and a deleted one, the switcher, the palette and their keys, what a second device sees, and the phone.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import type { Project } from "../host/contract.ts";
import { fits, focused, inPage, launch, signedIn as link, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until, when } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
/**
 * A page that is signed in at `path`, once its menus' script is there: the keys work from then on, and the logo's
 * button is the menu's.
 */
async function signedIn(engine: Engine, path = "/", options = {}) {
  const page = await link(browser, engine, options, path);
  await page.locator('[data-slot="popover-trigger"]').waitFor();
  return page;
}
const path = (page: Page) => new URL(page.url()).pathname;
const logo = (page: Page) => page.getByRole("banner").getByRole("button", { name: /^slk menu/ });
const menu = (page: Page) => page.getByRole("dialog", { name: "Projects and threads" });
/** A thread's row in a list of the menu, by its title. */
const row = (list: Locator, title: string) =>
  list.locator("[data-row]").filter({ has: list.page().getByText(title, { exact: true }) });
/** The titles of the rows of a part of the menu's list, in order. */
const titles = (list: Locator) => list.locator(":not([hidden]) > * > [data-row] strong").allTextContents();
const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
const heading = (page: Page) => page.getByRole("heading", { level: 1 });

/** A thread with one prompt and its reply, read or not. */
async function replied(engine: Engine, project: Project, prompt: string, reply: string, read = true) {
  const thread = await engine.thread(project);
  await engine.ask(thread, prompt, reply);
  if (read) await engine.sync.updateThread(thread.id, { unread: false });
  return thread;
}
/** A thread whose reply asks a question, or asks to run a command, and waits. */
async function waiting(engine: Engine, project: Project, prompt: string, on: "answer" | "permission") {
  const thread = await engine.thread(project);
  const options = [
    { title: "Keep both", description: "" },
    { title: "Merge them", description: "" },
  ];
  engine.provider.script({
    chunks: [],
    tool:
      on === "answer"
        ? { name: "ask_user", args: { question: "How should I handle duplicates?", options } }
        : { name: "bash", args: { command: "touch covers", description: "Makes the covers." } },
  });
  await engine.sync.send(thread.id, prompt);
  return engine.row(thread, (row) => row.state === "waiting");
}
/** A thread whose reply failed: the key was refused, which is not asked again. */
async function failed(engine: Engine, project: Project, prompt: string) {
  const thread = await engine.thread(project);
  engine.provider.script({ chunks: [], error: { status: 401, message: "Invalid API key" } });
  await engine.sync.send(thread.id, prompt);
  return engine.row(thread, (row) => row.state === "failed");
}

/** Two projects and a thread in every state the inbox tells apart. */
async function world(engine: Engine) {
  const ridgeline = await engine.project("Ridgeline");
  const atlas = await engine.project("Atlas");
  const read = await replied(engine, atlas, "Simplify sign-in", "The email sign-in flow is ready.");
  const fails = await failed(engine, ridgeline, "Import GPX files");
  const unread = await replied(
    engine,
    ridgeline,
    "Trail map interactions",
    "Keep the map still while scrolling",
    false,
  );
  const permission = await waiting(engine, atlas, "Export the covers", "permission");
  const asks = await waiting(engine, ridgeline, "Journal landing page", "answer");
  return { ridgeline, atlas, read, fails, unread, permission, asks };
}

test("the start shows the first thread that needs its user, else the last active one, and stays its address", async () => {
  await using engine = await start();
  const project = await engine.project("Ridgeline");
  // Without a thread, the start of one in the first project.
  const empty = await signedIn(engine);
  await empty.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(empty)).toBe(`/project/${project.id}/new`);

  const older = await replied(engine, project, "The older thread", "One.");
  const recent = await replied(engine, project, "The recent thread", "Two.");
  const page = await signedIn(engine);
  await heading(page).getByText("The recent thread").waitFor();
  expect(path(page)).toBe(`/thread/${recent.id}`);
  // The page stays where it is when another thread begins to need its user.
  const asks = await waiting(engine, project, "A question", "answer");
  await logo(page)
    .and(page.getByRole("button", { name: /1 needs you/ }))
    .waitFor();
  expect(path(page)).toBe(`/thread/${recent.id}`);
  expect(await heading(page).textContent()).toBe("The recent thread");
  // The start goes to it, before the thread that was last active.
  await page.goto(`${engine.url}/`);
  await heading(page).getByText("A question").waitFor();
  expect(path(page)).toBe(`/thread/${asks.id}`);

  // Back and Forward go through what the menu, ⌘⇧O and the address showed.
  await logo(page).click();
  await row(menu(page), "The older thread").click();
  await heading(page).getByText("The older thread").waitFor();
  expect(path(page)).toBe(`/thread/${older.id}`);
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(page)).toBe(`/project/${project.id}/new`);
  await focused(field(page));
  await page.goBack();
  await heading(page).getByText("The older thread").waitFor();
  await page.goBack();
  await heading(page).getByText("A question").waitFor();
  await page.goForward();
  await heading(page).getByText("The older thread").waitFor();
  await page.goForward();
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(page)).toBe(`/project/${project.id}/new`);
});

test("the logo's menu has the inbox grouped by the rule, says why a thread needs its user, and searches", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  const page = await signedIn(engine, `/thread/${read.id}`);
  await heading(page).getByText("Simplify sign-in").waitFor();
  await logo(page)
    .and(page.getByRole("button", { name: "slk menu · 3 need you, 1 unread" }))
    .waitFor();
  await logo(page).click();
  const list = menu(page);
  await list.waitFor();
  // Each part in the order of the lists: the threads that were last active first.
  const needs = list.getByRole("region", { name: "Needs you" });
  expect(await titles(needs)).toEqual(["Journal landing page", "Export the covers", "Import GPX files"]);
  expect(await needs.locator("[data-row] > span:last-child").allTextContents()).toEqual([
    "Ridgeline·Asks you a question",
    "Atlas·Waiting for a permission",
    "Ridgeline·Failed",
  ]);
  expect(await titles(list.getByRole("region", { name: "Unread" }))).toEqual(["Trail map interactions"]);
  expect(await row(list, "Trail map interactions").textContent()).toContain("Keep the map still while scrolling");
  expect(await titles(list.getByRole("region", { name: "Recent" }))).toEqual(["Simplify sign-in"]);
  expect(await row(list, "Simplify sign-in").getAttribute("aria-current")).toBe("page");
  await fits(page);

  // The search is always visible inline and finds titles and last lines, in one list.
  const search = list.getByRole("textbox", { name: "Search threads" });
  await search.click();
  await focused(search);
  await search.fill("still");
  await until(
    () => titles(list),
    (found) => found.length === 1,
  );
  expect(await titles(list)).toEqual(["Trail map interactions"]);
  await search.fill("atlas");
  await until(
    () => titles(list),
    (found) =>
      found.join() === "Simplify sign-in,Export the covers" || found.join() === "Export the covers,Simplify sign-in",
  );
  await search.fill("nothing like it");
  await list.getByText("No matching threads").waitFor();
  // First Escape clears the search, and the second closes the Hub, with the keyboard back at the logo.
  await page.keyboard.press("Escape");
  await list.getByRole("region", { name: "Needs you" }).waitFor();
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  await focused(logo(page));

  // Filter chips show a part alone, and Mark read clears unread threads.
  await logo(page).click();
  await list.getByRole("button", { name: "Unread" }).click();
  expect(await titles(list)).toEqual(["Trail map interactions"]);
  await list.getByRole("button", { name: "Mark read" }).click();
  await list.getByText("All caught up").waitFor();
  await when(engine.sync.threads, (threads) => !threads.some((thread) => thread.unread));
});

test("a thread's actions mark it read or unread, rename, pin and archive it; the rail has the projects and the archive", async () => {
  await using engine = await start();
  const { read, unread, fails, ridgeline } = await world(engine);
  const page = await signedIn(engine, `/thread/${read.id}`);
  await logo(page).click();
  const list = menu(page);
  const actions = (title: string) => list.getByRole("button", { name: `Actions for ${title}` });
  const choose = async (title: string, action: string) => {
    await actions(title).click();
    const item = page.getByRole("menuitem", { name: action });
    await item.click();
    // A closed menu stays in the page for a frame or more, and the next one has the same items.
    await item.waitFor({ state: "detached" });
  };

  await choose("Trail map interactions", "Mark as read");
  await until(
    () => titles(list.getByRole("region", { name: "Recent" })),
    (found) => found.includes("Trail map interactions"),
  );
  await logo(page)
    .and(page.getByRole("button", { name: "slk menu · 3 need you, 0 unread" }))
    .waitFor();
  await choose("Trail map interactions", "Mark as unread");
  await until(
    () => titles(list.getByRole("region", { name: "Unread" })),
    (found) => found.includes("Trail map interactions"),
  );

  // Rename asks in a dialog, which says what the host refuses.
  await choose("Trail map interactions", "Rename thread");
  const rename = page.getByRole("dialog", { name: "Rename thread" });
  const name = rename.getByRole("textbox", { name: "Thread name" });
  await focused(name);
  expect(await name.inputValue()).toBe("Trail map interactions");
  await name.fill("  ");
  await name.press("Enter");
  expect(await rename.getByRole("alert").textContent()).toBe("Enter a title.");
  await name.fill("Trail map, still");
  await name.press("Enter");
  await rename.waitFor({ state: "detached" });
  expect((await engine.row(unread, (row) => row.title === "Trail map, still")).title).toBe("Trail map, still");

  // A project's list via the Scope menu: its threads, the pinned first, without the project's name.
  const scope = async (label: string | RegExp) => {
    await list.getByRole("button", { name: /^Scope:/ }).click();
    await page.getByRole("menuitem", { name: label }).click();
  };
  await logo(page).click();
  await scope(/^Ridgeline\b/);
  await list.getByRole("button", { name: "Edit Ridgeline" }).waitFor();
  expect(await titles(list)).toEqual(["Journal landing page", "Trail map, still", "Import GPX files"]);
  expect(await row(list, "Import GPX files").textContent()).not.toContain("Ridgeline");
  await choose("Import GPX files", "Pin thread");
  await until(
    () => titles(list),
    (found) => found[0] === "Import GPX files",
  );
  expect(await row(list, "Import GPX files").getByLabel("Pinned").count()).toBe(1);
  await engine.row(fails, (row) => row.pinned);

  // Archived, it is in the archive alone, and goes back from there.
  await choose("Trail map, still", "Archive thread");
  await until(
    () => titles(list),
    (found) => !found.includes("Trail map, still"),
  );
  await scope(/^Archive\b/);
  await list.getByRole("button", { name: "New thread" }).waitFor({ state: "detached" });
  expect(await titles(list)).toEqual(["Trail map, still"]);
  await actions("Trail map, still").click();
  expect(await page.getByRole("menuitem", { name: /Pin thread/ }).count()).toBe(0);
  await page.getByRole("menuitem", { name: "Move to inbox" }).click();
  await list.getByText("No archived threads").waitFor();
  await engine.row(unread, (row) => !row.archived);

  // The project's settings, from its list.
  await scope(/^Ridgeline\b/);
  await list.getByRole("button", { name: "Edit Ridgeline" }).click();
  await menu(page).waitFor({ state: "detached" });
  expect(path(page)).toBe(`/project/${ridgeline.id}/settings`);
  expect(await page.getByRole("main").getByLabel("Project name").inputValue()).toBe(ridgeline.name);
});

test("a new project and a project's settings are pages; a project is deleted after asking, with its threads archived", async () => {
  await using engine = await start();
  const ridgeline = await engine.project("Ridgeline");
  const thread = await replied(engine, ridgeline, "Trail map interactions", "Done.");
  const page = await signedIn(engine, `/thread/${thread.id}`);
  await heading(page).getByText("Trail map interactions").waitFor();

  await logo(page).click();
  await menu(page)
    .getByRole("button", { name: /^Scope:/ })
    .click();
  await page.getByRole("menuitem", { name: "Add project" }).click();
  // A page of the main column, under the header, which names it: no dialog.
  const form = page.getByRole("main");
  await focused(form.getByLabel("Project name"));
  expect(path(page)).toBe("/projects/new");
  await page.getByRole("banner").getByText("New project", { exact: true }).waitFor();
  await heading(page).getByText("New project").waitFor();
  expect(await page.getByRole("dialog").count()).toBe(0);
  // What is typed is not kept when the page is left: Back and Forward show the form anew.
  await form.getByLabel("Project name").fill("Atl");
  await page.goBack();
  await heading(page).getByText("Trail map interactions").waitFor();
  await page.goForward();
  expect(await form.getByLabel("Project name").inputValue()).toBe("");
  await form.getByLabel("Project name").fill("Atlas");
  mkdirSync(join(engine.folder, "atlas"));
  await form.getByLabel("Working folder").fill(join(engine.folder, "atlas"));
  await form.getByRole("button", { name: "Create project" }).click();
  // A thread is started in it at once, in place of the form, and the chooser under the composer names it.
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  const atlas = engine.projects().find((project) => project.name === "Atlas")!;
  expect(path(page)).toBe(`/project/${atlas.id}/new`);
  await page.getByRole("button", { name: "Project: Atlas" }).waitFor();
  // Back goes to where the form was opened from, past the form.
  await page.goBack();
  await heading(page).getByText("Trail map interactions").waitFor();
  await page.goForward();
  await page.getByRole("button", { name: "Project: Atlas" }).waitFor();
  // The chooser goes to another project's start.
  await page.getByRole("button", { name: "Project: Atlas" }).click();
  await page.getByRole("menuitem", { name: "Ridgeline" }).click();
  await page.getByRole("button", { name: "Project: Ridgeline" }).waitFor();
  expect(path(page)).toBe(`/project/${ridgeline.id}/new`);

  // From the palette, by the keyboard; Cancel goes back.
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByRole("dialog", { name: "Commands" });
  await focused(palette.getByRole("combobox"));
  await page.keyboard.type("new pro");
  await page.keyboard.press("Enter");
  await focused(form.getByLabel("Project name"));
  expect(path(page)).toBe("/projects/new");
  await form.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Project: Ridgeline" }).waitFor();
  expect(path(page)).toBe(`/project/${ridgeline.id}/new`);

  // A project's settings, at an address of their own; deleting asks first, in a small dialog, and Cancel leaves it.
  await page.goto(`${engine.url}/thread/${thread.id}`);
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Project settings" }).click();
  await focused(form.getByLabel("Project name"));
  expect(path(page)).toBe(`/project/${ridgeline.id}/settings`);
  await page.getByRole("banner").getByText("Project settings", { exact: true }).waitFor();
  expect(await form.getByLabel("Project name").inputValue()).toBe("Ridgeline");
  // Saved, it goes back to the thread.
  await form.getByLabel("Project name").fill("Ridgeline maps");
  await form.getByRole("button", { name: "Save changes" }).click();
  await heading(page).getByText("Trail map interactions").waitFor();
  expect(path(page)).toBe(`/thread/${thread.id}`);
  await until(
    () => engine.projects().find((project) => project.id === ridgeline.id)?.name,
    (name) => name === "Ridgeline maps",
  );
  await page.goForward();
  await form.getByRole("button", { name: "Delete project" }).click();
  const asks = page.getByRole("dialog", { name: "Delete project" });
  await asks
    .getByText("Delete Ridgeline maps? Its thread is kept in the archive and can be read there, but not restored.", {
      exact: false,
    })
    .waitFor();
  await focused(asks.getByRole("button", { name: "Cancel" }));
  await asks.getByRole("button", { name: "Cancel" }).click();
  await asks.waitFor({ state: "detached" });
  await form.getByRole("button", { name: "Delete project" }).click();
  await asks.getByRole("button", { name: "Delete project" }).click();
  await asks.waitFor({ state: "detached" });
  await until(
    () => engine.projects().find((project) => project.id === ridgeline.id)?.deleted,
    (deleted) => deleted === true,
  );
  await engine.row(thread, (row) => row.archived);
  // The page of the project that is gone is left for the start.
  await until(
    () => path(page),
    (at) => at === `/project/${atlas.id}/new`,
  );
  await page.goto(`${engine.url}/thread/${thread.id}`);
  // The thread can still be read, and stays in the archive.
  await heading(page).getByText("Trail map interactions").waitFor();
  await logo(page).click();
  await menu(page)
    .getByRole("button", { name: /^Scope:/ })
    .click();
  expect(await page.getByRole("menuitem", { name: /^Ridgeline\b/ }).count()).toBe(0);
  await page.getByRole("menuitem", { name: /^Archive\b/ }).click();
  await menu(page).getByRole("button", { name: "Actions for Trail map interactions" }).click();
  expect(await page.getByRole("menuitem", { name: "Its project was deleted" }).isDisabled()).toBe(true);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await menu(page).waitFor({ state: "detached" });
  // A new thread from a deleted project's thread is started in a project that is there; its settings are gone.
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  expect(await page.getByRole("menuitem", { name: "Project settings" }).count()).toBe(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(page)).toBe(`/project/${atlas.id}/new`);
});

test("⌘J, ⌥J, ⌘⇧B, ⌘K and ⌘⇧O work by the keyboard alone", async () => {
  await using engine = await start();
  const { read, unread, asks, permission, atlas } = await world(engine);
  const page = await signedIn(engine, `/thread/${read.id}`);
  await heading(page).getByText("Simplify sign-in").waitFor();
  await field(page).click();

  // The switcher: the inbox's groups without the thread that is open; the arrows choose and Enter opens.
  await page.keyboard.press("ControlOrMeta+J");
  const switcher = page.getByRole("dialog", { name: "Switch threads" });
  const find = switcher.getByRole("combobox", { name: "Find a thread" });
  await focused(find);
  expect(await switcher.getByRole("option").allTextContents()).toHaveLength(4);
  expect(await switcher.getByRole("option", { selected: true }).getAttribute("aria-label")).toBe(
    "Open Journal landing page",
  );
  await page.keyboard.press("ArrowDown");
  expect(await switcher.getByRole("option", { selected: true }).getAttribute("aria-label")).toBe(
    "Open Export the covers",
  );
  await page.keyboard.type("trail");
  expect(await switcher.getByRole("option").count()).toBe(1);
  await page.keyboard.press("Enter");
  await switcher.waitFor({ state: "detached" });
  expect(path(page)).toBe(`/thread/${unread.id}`);
  await focused(field(page));

  // ⌥J goes to the next thread that needs the user, and not from a text field, where it types.
  await page.keyboard.press("Alt+J");
  await page.waitForTimeout(100);
  expect(path(page)).toBe(`/thread/${unread.id}`);
  await page.keyboard.press("Escape");
  await page.locator("main").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Alt+J");
  await until(
    () => path(page),
    (at) => at === `/thread/${asks.id}`,
  );
  await page.keyboard.press("Alt+J");
  await until(
    () => path(page),
    (at) => at === `/thread/${permission.id}`,
  );
  // The header offers the way back.
  await page.getByRole("button", { name: "Back to Journal landing page" }).click();
  await until(
    () => path(page),
    (at) => at === `/thread/${asks.id}`,
  );
  // The way back is the history's: each address that ⌥J reached keeps its own, and one reached otherwise has none.
  await page.goForward();
  await page.getByRole("button", { name: "Back to Journal landing page" }).waitFor();
  await page.goBack();
  await page.getByRole("button", { name: "Back to Trail map interactions" }).waitFor();

  // ⌘⇧B opens the menu with the keyboard at the thread of the frame; the arrows move and Enter opens.
  await page.keyboard.press("ControlOrMeta+Shift+B");
  await focused(row(menu(page), "Journal landing page"));
  await page.keyboard.press("ArrowDown");
  await focused(row(menu(page), "Export the covers"));
  await page.keyboard.press("Enter");
  await menu(page).waitFor({ state: "detached" });
  expect(path(page)).toBe(`/thread/${permission.id}`);
  expect(await page.getByRole("button", { name: /^Back to/ }).count()).toBe(0);
  await page.keyboard.press("ControlOrMeta+Shift+B");
  await menu(page).waitFor();
  await page.keyboard.press("ControlOrMeta+Shift+B");
  await menu(page).waitFor({ state: "detached" });

  // ⌘K: the commands and the threads, found by what is typed.
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByRole("dialog", { name: "Commands" });
  await focused(palette.getByRole("combobox", { name: "Search commands and threads" }));
  const commands = palette.getByRole("group", { name: "Commands" }).getByRole("option");
  expect(await commands.evaluateAll((options) => options.map((option) => option.getAttribute("aria-label")))).toEqual([
    "Review changes",
    "Pin thread",
    "New thread",
    "Issues",
    "New project",
    "Projects and threads",
    "Dark appearance",
    "Settings",
  ]);
  await page.keyboard.type("dark");
  await page.keyboard.press("Enter");
  await palette.waitFor({ state: "detached" });
  expect(await page.evaluate("document.documentElement.classList.contains('dark')")).toBe(true);
  await page.keyboard.press("ControlOrMeta+K");
  await focused(palette.getByRole("combobox"));
  await page.keyboard.type("pin");
  await page.keyboard.press("Enter");
  await engine.row(permission, (row) => row.pinned);
  await page.keyboard.press("ControlOrMeta+K");
  await focused(palette.getByRole("combobox"));
  await page.keyboard.type("sign-in");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await until(
    () => path(page),
    (at) => at === `/thread/${read.id}`,
  );

  // ⌘⇧O starts a thread in the project of the frame.
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await page.getByRole("heading", { name: "Start a thread" }).waitFor();
  expect(path(page)).toBe(`/project/${atlas.id}/new`);
  await focused(field(page));
});

test("the keys do nothing in a field of a dialog or a menu, but Escape", async () => {
  await using engine = await start();
  const { read } = await world(engine);
  const page = await signedIn(engine, `/thread/${read.id}`);
  await heading(page).getByText("Simplify sign-in").waitFor();
  const dialogs = page.getByRole("dialog");

  await page.keyboard.press("ControlOrMeta+J");
  const find = page.getByRole("combobox", { name: "Find a thread" });
  await focused(find);
  for (const key of ["ControlOrMeta+K", "ControlOrMeta+Shift+B", "ControlOrMeta+Shift+O", "Alt+J"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(50);
    expect(await dialogs.count()).toBe(1);
    await focused(find);
  }
  expect(path(page)).toBe(`/thread/${read.id}`);
  await page.keyboard.press("Escape");
  await dialogs.waitFor({ state: "detached" });

  // In the menu's search.
  await logo(page).click();
  await menu(page).getByRole("textbox", { name: "Search threads" }).click();
  await page.keyboard.press("ControlOrMeta+J");
  await page.keyboard.press("ControlOrMeta+K");
  await page.waitForTimeout(50);
  expect(await page.getByRole("dialog", { name: "Switch threads" }).count()).toBe(0);
  expect(await page.getByRole("dialog", { name: "Commands" }).count()).toBe(0);
  await focused(menu(page).getByRole("textbox", { name: "Search threads" }));
});

test("a second device sees what the menu changes as it is changed", async () => {
  await using engine = await start();
  const { read, unread } = await world(engine);
  const one = await signedIn(engine, `/thread/${read.id}`);
  const other = await signedIn(engine, `/thread/${read.id}`);
  for (const page of [one, other]) await logo(page).click();
  const unreadOn = (page: Page) => menu(page).getByRole("region", { name: "Unread" });

  await menu(one).getByRole("button", { name: "Actions for Trail map interactions" }).click();
  await one.getByRole("menuitem", { name: "Mark as read" }).click();
  await unreadOn(other).waitFor({ state: "detached" });
  await logo(other)
    .and(other.getByRole("button", { name: "slk menu · 3 need you, 0 unread" }))
    .waitFor();
  await menu(one).getByRole("button", { name: "Actions for Trail map interactions" }).click();
  await one.getByRole("menuitem", { name: "Pin thread" }).click();
  await row(menu(other), "Trail map interactions").getByLabel("Pinned").waitFor();
  await engine.sync.updateThread(unread.id, { title: "Renamed elsewhere" });
  for (const page of [one, other]) await row(menu(page), "Renamed elsewhere").waitFor();
});

test("on a phone nothing is wider than the window, and the logo opens the phone's Threads sheet over all of it", async () => {
  await using engine = await start();
  const { read, unread } = await world(engine);
  await engine.sync.updateThread(read.id, {
    title: "A thread whose title is much longer than a phone is wide, and more",
  });
  const page = await signedIn(engine, `/thread/${read.id}`, { viewport: phone, hasTouch: true, isMobile: true });
  await logo(page).tap();
  // The design's sheet, without the rail (test/phone.test.ts).
  const sheet = page.getByRole("dialog", { name: "Threads" });
  await sheet.waitFor();
  // Once it has come in.
  await inPage(sheet, "return Promise.all(element.getAnimations().map((animation) => animation.finished))");
  expect(await sheet.boundingBox()).toEqual({ x: 0, y: 0, width: phone.width, height: phone.height });
  await fits(page);
  await row(sheet, "Trail map interactions").tap();
  await sheet.waitFor({ state: "detached" });
  expect(path(page)).toBe(`/thread/${unread.id}`);
  for (const dialog of ["Switch threads", "Commands"]) {
    await page.keyboard.press(dialog === "Commands" ? "ControlOrMeta+K" : "ControlOrMeta+J");
    await page.getByRole("dialog", { name: dialog }).waitFor();
    await fits(page);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: dialog }).waitFor({ state: "detached" });
  }
});
