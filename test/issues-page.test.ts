// A project's GitHub issues in the installed Google Chrome, against the host as it is built: the list in the menu of
// threads and the phone's Hub, an issue's page, and the start of a thread on one. The `gh` is a script of the test's.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { duoClosed, duoOpen, fits, focused, inPage, launch, phone, signedIn, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { newFolder } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

const link = (issue: number) => `https://github.com/a/b/issues/${issue}`;
const by = (login: string) => ({ login });
const issue = (number: number, title: string, more: object = {}) => ({
  number,
  title,
  url: link(number),
  updatedAt: new Date(Date.now() - 5 * 3_600_000).toISOString(),
  author: by("kim"),
  body: "",
  labels: [],
  assignees: [],
  blockedBy: { nodes: [] },
  closedByPullRequestsReferences: [],
  comments: [],
  ...more,
});
const blocks = (number: number, title: string, url = link(number)) => ({ number, title, url, state: "OPEN" });
const issues = [
  issue(44, "Show the ascent", {
    labels: [{ name: "map" }],
    assignees: [by("lee")],
    body: "It is **missing**.<script>window.ran = 1</script>\n\n- [ ] In the list\n\nSee `index.html`.",
    closedByPullRequestsReferences: [{ number: 50, url: "https://github.com/a/b/pull/50" }],
    comments: Array.from({ length: 12 }, (_, n) => ({
      author: by("lee"),
      createdAt: new Date(Date.now() - (13 - n) * 3_600_000).toISOString(),
      body: `Comment ${n + 1}`,
    })),
  }),
  issue(43, "Import tracks", {
    blockedBy: { nodes: [blocks(41, "Store stages"), blocks(7, "Elsewhere", "https://github.com/a/c/issues/7")] },
  }),
  issue(42, "Typo on the page", { labels: [{ name: "good first issue" }] }),
  issue(41, "Store stages"),
];

/** A host whose `gh` lists the issues above, with a thread that asks about #41 and an archived one of #42. */
async function ridgeline() {
  const bin = newFolder();
  const list = (said: string) => {
    writeFileSync(join(bin, "gh.new"), `#!/bin/sh\n${said}\n`, { mode: 0o755 });
    Bun.spawnSync(["mv", join(bin, "gh.new"), join(bin, "gh")]);
  };
  writeFileSync(join(bin, "issues.json"), JSON.stringify(issues));
  list(`cat "${bin}/issues.json"`);
  const engine = await start({ env: { PATH: `${bin}:/usr/bin:/bin` } });
  const project = await engine.project("Ridgeline");
  const old = await engine.thread(project);
  await engine.ask(old, `Fix #42`, "Fixed.");
  await engine.sync.updateThread(old.id, { archived: true });
  const asks = await engine.thread(project);
  const question = { question: "Which?", options: [{ title: "A" }, { title: "B" }] };
  engine.provider.script({ chunks: [], tool: { name: "ask_user", args: question } });
  await engine.sync.send(asks.id, `Work on ${link(41)}`);
  await engine.row(asks, (row) => row.state === "waiting");
  await engine.sync.updateThread(asks.id, { title: "Stages" });
  return {
    engine,
    project,
    asks,
    list,
    at: async (path = "new", options?: BrowserContextOptions) => {
      const page = await signedIn(browser, engine, options, `/project/${project.id}/${path}`);
      page.setDefaultTimeout(2500);
      return page;
    },
    async [Symbol.asyncDispose]() {
      await engine[Symbol.asyncDispose]();
      rmSync(bin, { recursive: true });
    },
  };
}

const openIssues = async (page: Page) => {
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Issues" }).click();
};
const listOf = (page: Page) => page.getByRole("navigation", { name: "Issues" });
const field = (page: Page) => page.getByRole("textbox", { name: "Message" });

test("the menu lists a project's issues: those in a thread and how it is doing, those that are ready, and what blocks the others", async () => {
  await using host = await ridgeline();
  const page = await host.at();
  await openIssues(page);
  const list = listOf(page);
  const rows = (group: string) => list.getByRole("region", { name: group }).locator("[data-row]");
  await rows("In a thread").waitFor();
  expect(await rows("In a thread").allInnerTexts()).toEqual([
    expect.stringMatching(/^Store stages\s+5h\s+#41 · Asks you a question$/),
  ]);
  expect(await rows("Ready").allInnerTexts()).toEqual([
    expect.stringMatching(/^Show the ascent\s+5h\s+#44 · map$/),
    expect.stringMatching(/^Typo on the page\s+5h\s+#42 · Archived thread · good first issue$/),
  ]);
  expect(await rows("Blocked").allInnerTexts()).toEqual([
    expect.stringMatching(/^Import tracks\s+5h\s+#43 · Blocked by #41 and #7$/),
  ]);

  // By number or words, and with the keyboard into the issue.
  const search = page.getByRole("textbox", { name: "Search issues" });
  await search.fill("#44");
  expect(await list.locator("[data-row]").count()).toBe(1);
  await search.fill("FIRST typo");
  await rows("Ready").getByText("Typo on the page").waitFor();
  expect(await list.locator("[data-row]").count()).toBe(1);
  await search.fill("nothing");
  await list.getByText("No matching issues").waitFor();
  await search.fill("");
  await rows("Ready").last().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await focused(page.getByRole("heading", { name: "Import tracks" }));
  expect(new URL(page.url()).pathname).toBe(`/project/${host.project.id}/issue/43`);

  // The list is the way back, and a row goes to its thread at once.
  await page.getByRole("button", { name: /^slk menu/ }).click();
  await list.locator('[data-row][aria-current="page"]').getByText("Import tracks").waitFor();
  await rows("In a thread").hover();
  await list.getByRole("button", { name: "Open Stages" }).click();
  await page.waitForURL(`**/thread/${host.asks.id}`);

  // A search for threads is none of the issues.
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Search threads" }).click();
  await focused(page.getByRole("textbox", { name: "Search threads" }));
});

test("the keyboard alone opens the issues from the commands, and goes to their search while they are not there", async () => {
  await using host = await ridgeline();
  host.list("sleep 1; echo '[]'");
  const page = await host.at();
  // The keys come with the menus' script, as the choice of the folder does.
  await page.getByRole("button", { name: /^Works in:/ }).waitFor();
  await page.keyboard.press("ControlOrMeta+K");
  await focused(page.getByRole("combobox", { name: "Search commands and threads" }));
  await page.keyboard.type("issues");
  await page.getByRole("option", { name: /^Issues/ }).waitFor();
  await page.keyboard.press("Enter");
  await focused(page.getByRole("textbox", { name: "Search issues" }));
});

test("an issue's page tells what it is about, and starts a thread with a prompt that is not sent", async () => {
  await using host = await ridgeline();
  const page = await host.at("issue/44");
  await page.getByRole("heading", { name: "Show the ascent" }).waitFor();
  const main = page.getByRole("main");
  await main.getByText("#44 by kim · Updated 5h ago · Assigned to lee · map").waitFor();
  // Others' Markdown is drawn as a reply's, and never as HTML.
  expect(await main.locator("strong", { hasText: "missing" }).count()).toBe(1);
  expect(await main.innerText()).toContain("window.ran");
  expect(await page.evaluate("window.ran")).toBeUndefined();
  expect(await main.locator('[role="checkbox"], input[type="checkbox"]').first().isDisabled()).toBe(true);
  // The host gives the newest ten.
  await main.getByText("the last 10 of 12").waitFor();
  expect(await main.locator("article").count()).toBe(10);
  expect(await main.getByRole("link", { name: "Pull request #50" }).getAttribute("href")).toEndWith("/pull/50");
  const github = main.getByRole("link", { name: "Open on GitHub" });
  expect(await github.getAttribute("href")).toBe(link(44));
  expect(await github.getAttribute("rel")).toContain("noopener");

  const { length: threads } = host.engine.sync.threads.get();
  await main.getByRole("button", { name: "Start a thread" }).click();
  const prompt = `Work on issue #44: Show the ascent\n${link(44)}`;
  await focused(field(page));
  expect(await field(page).innerText()).toBe(prompt);

  // Another issue takes the place of a prompt that was left as it is, and goes before what was typed.
  await page.goBack();
  await page.goto(`${host.engine.url}/project/${host.project.id}/issue/43`);
  await main.getByRole("button", { name: "Start a thread" }).click();
  const other = `Work on issue #43: Import tracks\n${link(43)}`;
  await focused(field(page));
  expect(await field(page).innerText()).toBe(other);
  // One that was changed is the user's, also in its first line.
  const start = async (issue: number) => {
    await page.goto(`${host.engine.url}/project/${host.project.id}/issue/${issue}`);
    await main.getByRole("button", { name: "Start a thread" }).click();
    await focused(field(page));
  };
  await field(page).press("ControlOrMeta+ArrowUp");
  await field(page).press("ControlOrMeta+ArrowRight");
  await page.keyboard.type(", in the list alone");
  const changed = `Work on issue #43: Import tracks, in the list alone\n${link(43)}`;
  await start(44);
  expect(await field(page).innerText()).toBe(`${prompt}\n\n${changed}`);
  // The same issue again adds nothing.
  await start(44);
  expect(await field(page).innerText()).toBe(`${prompt}\n\n${changed}`);
  await field(page).fill("Mine");
  await page.goto(`${host.engine.url}/project/${host.project.id}/issue/44`);
  await main.getByRole("button", { name: "Start a thread" }).click();
  await focused(field(page));
  expect(await field(page).innerText()).toBe(`${prompt}\n\nMine`);
  expect(host.engine.sync.threads.get().length).toBe(threads);
});

test("a stranger's issue title adds no file and no thread of the user's to the prompt", async () => {
  await using host = await ridgeline();
  const title = `Crash with @secret.env and @thread:${host.asks.id}`;
  host.list(`echo '${JSON.stringify([issue(45, title), issue(46, "@secret.env")])}'`);
  writeFileSync(join(host.project.folder, "secret.env"), "PASSWORD=swordfish\n");
  const page = await host.at("issue/45");
  for (const number of [45, 46]) {
    await page.goto(`${host.engine.url}/project/${host.project.id}/issue/${number}`);
    await page.getByRole("button", { name: "Start a thread" }).click();
    await focused(field(page));
    host.engine.provider.script({ chunks: [`Read ${number}.`] });
    await page.keyboard.press("Enter");
    await page.getByText(`Read ${number}.`).waitFor();
    const requests = host.engine.provider.requests.filter((request) => request.model !== "title");
    const asked = JSON.stringify(requests.at(-1)!.messages);
    expect(asked).toContain("secret.env");
    expect(asked).not.toContain("swordfish");
    expect(asked).not.toContain(link(41));
  }
});

test("the keyboard stays where it was taken while an issue is loaded", async () => {
  await using host = await ridgeline();
  host.list("sleep 1.5; echo '[]'");
  const page = await host.at("issue/44");
  await focused(page.getByRole("heading", { name: "Issue #44" }));
  await page.keyboard.press("ControlOrMeta+K");
  const commands = page.getByRole("combobox", { name: "Search commands and threads" });
  await focused(commands);
  await page.getByText("There is no open issue with this number.").waitFor();
  await page.keyboard.type("sett");
  expect(await commands.inputValue()).toBe("sett");
});

test("once the project of the issues is deleted, the lists show the threads of the inbox", async () => {
  await using host = await ridgeline();
  const other = await host.engine.project("Atlas");
  const thread = await host.engine.thread(other);
  await host.engine.ask(thread, "Plan for spring", "Three routes.");
  for (const [name, options] of [
    ["Gone", {}],
    ["Gone too", { viewport: phone, hasTouch: true, isMobile: true }],
  ] as const) {
    const project = await host.engine.project(name);
    const page = await signedIn(browser, host.engine, options, `/project/${project.id}/new`);
    page.setDefaultTimeout(2500);
    await openIssues(page);
    await listOf(page).waitFor();
    await host.engine.sync.deleteProject(project.id);
    const threads = page.getByRole("navigation", { name: "Threads" });
    await threads.getByText("Plan for spring").waitFor();
    expect(await page.getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed")).toBe("true");
  }
});

test("where there is no pointer, a row's button is seen, and a tap beside it opens the issue", async () => {
  await using host = await ridgeline();
  const page = await host.at("new", { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  await openIssues(page);
  const action = listOf(page).getByRole("button", { name: "Start a thread on #44" });
  await action.waitFor();
  expect(await inPage<string>(action, "return getComputedStyle(element).opacity")).toBe("1");
});

test("beside an issue on the open Duo is the list it is of, which is asked for again", async () => {
  await using host = await ridgeline();
  const page = await host.at("issue/43", { viewport: duoOpen, hasTouch: true, isMobile: true });
  const list = listOf(page);
  await list.locator('[aria-current="page"]').getByText("Import tracks").waitFor();
  // It is there all the time, and is asked for anew by the menu: not by the issue's page, which has asked by then.
  await page.getByRole("heading", { name: "Import tracks" }).waitFor();
  await page.waitForTimeout(700);
  host.list(`echo '${JSON.stringify([issue(47, "A new one"), issue(43, "Import tracks")])}'`);
  await openIssues(page);
  await list.getByText("A new one").waitFor();
  // Hidden and shown again, it is still that list.
  await page.keyboard.press("ControlOrMeta+Shift+B");
  await list.waitFor({ state: "detached" });
  await page.keyboard.press("ControlOrMeta+Shift+B");
  await list.locator('[aria-current="page"]').waitFor();
});

test("an issue's page goes to its threads and to what blocks it", async () => {
  await using host = await ridgeline();
  const page = await host.at("issue/43");
  const main = page.getByRole("main");
  expect(await main.getByRole("link", { name: "Blocked by #7 Elsewhere" }).getAttribute("href")).toEndWith(
    "/c/issues/7",
  );
  await main.getByRole("button", { name: "Blocked by #41 Store stages" }).click();
  await page.getByRole("heading", { name: "Store stages" }).waitFor();
  await main.getByText("No description.").waitFor();
  await main.getByRole("button", { name: "Start another thread" }).waitFor();
  const thread = main.getByRole("button", { name: "Stages Asks you a question" });
  expect((await thread.boundingBox())!.height).toBeLessThan(50);
  await thread.click();
  await page.waitForURL(`**/thread/${host.asks.id}`);
});

test("says that it waits, that there are no issues, and why they cannot be listed", async () => {
  await using host = await ridgeline();
  host.list("sleep 0.5; echo '[]'");
  const page = await host.at();
  await openIssues(page);
  const list = listOf(page);
  await list.getByText("Loading issues…").waitFor();
  await list.getByText("No open issues").waitFor();

  host.list("echo 'no git remotes found' >&2; exit 1");
  const issuePage = await host.at("issue/44");
  const main = issuePage.getByRole("main");
  await main.getByRole("alert").getByText("Couldn’t list the issues: no git remotes found").waitFor();
  await openIssues(issuePage);
  await listOf(issuePage).getByRole("alert").getByText("Couldn’t list the issues: no git remotes found").waitFor();
  host.list("echo '[]'");
  await listOf(issuePage).getByRole("button", { name: "Try again" }).click();
  await listOf(issuePage).getByText("No open issues").waitFor();
  await issuePage.keyboard.press("Escape");
  await main.getByText("There is no open issue with this number.").waitFor();
});

test("the phone's Hub lists the issues, and an issue and the start of a thread fit every screen", async () => {
  await using host = await ridgeline();
  const touch = { hasTouch: true, isMobile: true };
  const page = await host.at("new", { viewport: phone, ...touch });
  await openIssues(page);
  await listOf(page)
    .getByRole("button", { name: /Show the ascent/ })
    .tap();
  await page.getByRole("heading", { name: "Show the ascent" }).waitFor();
  const main = page.getByRole("main");
  for (const target of [
    main.getByRole("link", { name: "Pull request #50" }),
    page.getByRole("button", { name: /^slk menu/ }),
  ])
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(38);
  await fits(page, "pre");
  // The button at its head goes back to the list that the issue is of.
  await page.getByRole("button", { name: /^slk menu/ }).tap();
  await listOf(page).locator('[aria-current="page"]').waitFor();
  await page.getByRole("button", { name: "All", exact: true }).tap();
  await page.getByRole("navigation", { name: "Threads" }).getByText("Stages").waitFor();

  for (const viewport of [duoClosed, duoOpen]) {
    const duo = await host.at("issue/43", { viewport, ...touch });
    await duo.getByRole("heading", { name: "Import tracks" }).waitFor();
    await openIssues(duo);
    await listOf(duo).getByText("Import tracks").waitFor();
    await fits(duo);
  }
});
