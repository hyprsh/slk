// Where a new thread works, in the installed Google Chrome against the host as it is built: the choice under the
// composer, the worktree it tells of, what happens to the prompt while one is made, and the branch in the header.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import {
  desktop,
  duoClosed,
  duoOpen,
  fits,
  focused,
  inPage,
  launch,
  newPage,
  phone,
  signedIn,
  test,
} from "./chrome.ts";
import { start } from "./engine.ts";
import { newFolder, until } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
/** A project whose folder is a repository with one commit, on `main`. */
async function library(engine: Engine) {
  const project = await engine.project("Library");
  writeFileSync(join(project.folder, "a.txt"), "one\n");
  const who = ["-c", "user.name=T", "-c", "user.email=t@example.org"];
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-qm", "One"],
  ])
    expect(Bun.spawnSync(["git", ...who, ...args], { cwd: project.folder }).exitCode).toBe(0);
  return project;
}

async function at(engine: Engine, project: string, options?: BrowserContextOptions) {
  const page = await signedIn(browser, engine, options, `/project/${project}/new`);
  page.setDefaultTimeout(2500);
  return page;
}
const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
const place = (page: Page) => page.getByRole("button", { name: /^Works in:/ });
async function choose(page: Page, name: string) {
  await place(page).click();
  await page.getByRole("menuitemradio", { name }).click();
  await focused(field(page));
}

test("a thread starts in the project's folder, or in a worktree whose branch and folder the prompt names", async () => {
  await using engine = await start();
  const project = await library(engine);
  const page = await at(engine, project.id);
  await page.getByRole("button", { name: "Works in: Project folder" }).waitFor();
  await page.getByText(project.folder, { exact: true }).waitFor();

  // With the keyboard, which is back at the prompt afterwards.
  await place(page).focus();
  await page.keyboard.press("Enter");
  await focused(page.getByRole("menuitemradio", { name: "Project folder" }));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await focused(field(page));
  const status = page.getByRole("paragraph").filter({ hasText: "Uncommitted changes" });
  await status.getByText("A branch named after the prompt, from the last commit on main.").waitFor();
  await page.keyboard.type("Add a reading list");
  await status.getByText("slk/add-a-reading-list", { exact: true }).waitFor();
  expect(await status.innerText()).toEndWith("Uncommitted changes are not in it.");
  const folder = `${project.folder}-add-a-reading-list`;
  await page.getByText(folder, { exact: true }).waitFor();
  expect(existsSync(folder)).toBe(false);

  engine.provider.script({ chunks: ["Added."] });
  await page.keyboard.press("Enter");
  await page.waitForURL("**/thread/*");
  await page.getByText("Added.").waitFor();
  expect(engine.sync.threads.get()[0]).toMatchObject({ folder, project: project.id });
  // The thread says so, and its composer is empty.
  await page.getByRole("banner").getByText("slk/add-a-reading-list", { exact: true }).locator("visible=true").waitFor();
  expect(await field(page).innerText()).toBe("");

  // The next thread works in the project's folder again, and its header names no branch.
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await page.waitForURL("**/new");
  await focused(field(page));
  expect(await field(page).innerText()).toBe("");
  await page.goto(`${engine.url}/project/${project.id}/new`);
  await page.getByRole("button", { name: "Works in: Project folder" }).waitFor();
  engine.provider.script({ chunks: ["Yes."] });
  await field(page).fill("Is it there?");
  await page.keyboard.press("Enter");
  await page.getByText("Yes.").waitFor();
  expect(engine.sync.threads.get().find((thread) => thread.folder === project.folder)).toBeDefined();
  expect(await page.getByLabel("Branch", { exact: true }).count()).toBe(0);
});

/**
 * A host whose git waits with a worktree's files until `go`, and then makes it, or says `refusal`. The page is at the
 * start of a thread in a repository, where a prompt with a worktree of its own is being sent, with files if any.
 */
async function making(refusal = "", files = 0) {
  const bin = newFolder();
  const real = Bun.spawnSync(["git", "--exec-path"]).stdout.toString().trim();
  const go = join(bin, "go");
  const then = refusal ? `echo "${refusal}" >&2; exit 1` : `exec "${real}/git" "$@"`;
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
case " $* " in
*" --exec-path "*) echo "${bin}" ;;
*" read-tree "*) while [ ! -e "${go}" ]; do sleep 0.02; done; ${then} ;;
*) exec "${real}/git" "$@" ;;
esac
`,
    { mode: 0o755 },
  );
  const engine = await start({ env: { PATH: `${bin}:/usr/bin:/bin` } });
  const project = await library(engine);
  const other = await engine.thread(project);
  await engine.ask(other, "Something else", "Yes.");
  const page = await newPage(browser);
  page.setDefaultTimeout(2500);
  let drop = () => {};
  let losing = false;
  await page.routeWebSocket(/\/api\/ws$/, (socket) => {
    const host = socket.connectToServer();
    let lost = false;
    socket.onMessage((message) => {
      host.send(message);
      if (!losing || (JSON.parse(String(message)) as { method?: string }).method !== "send") return;
      [losing, lost] = [false, true];
      setTimeout(() => drop(), 150);
    });
    host.onMessage((message) => {
      if (!lost) socket.send(message);
    });
    drop = () => {
      void host.close();
      void socket.close();
    };
  });
  await page.goto(`${engine.url}/project/${project.id}/new#token=${engine.token}`);
  await field(page).click();
  await page.keyboard.type("Add a list");
  await choose(page, "New worktree");
  await page.getByText("slk/add-a-list", { exact: true }).waitFor();
  if (files > 0) {
    const named = (_: unknown, n: number) => ({ name: `${n}.txt`, mimeType: "text/plain", buffer: Buffer.from("a") });
    await page.locator("input[type=file]").setInputFiles(Array.from({ length: files }, named));
    await page.getByText(`${files - 1}.txt`).waitFor();
    await field(page).focus();
  }
  await page.keyboard.press("Enter");
  await page.getByText("Creating the worktree…").waitFor();
  return {
    engine,
    project,
    other,
    page,
    /** The folder of the programs that the host runs. */
    bin,
    go: () => writeFileSync(go, ""),
    /** Cuts the page's connection, which it makes anew. */
    drop: () => drop(),
    /** Cuts it when the next prompt was sent, before its answer. */
    loseNext: () => (losing = true),
    /** To another address of the page, as its links go. */
    to: (path: string) =>
      page.evaluate(
        `history.pushState({ pushed: true }, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate"))`,
      ),
    /** To Settings and back, which takes the composer away and brings a new one. */
    async leaveAndReturn() {
      await page.getByRole("button", { name: "Actions", exact: true }).click();
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
      await page.waitForURL("**/settings");
      await page.goBack();
      await page.getByText("Creating the worktree…").waitFor();
    },
    /** What the threads were asked, in order. */
    prompts: () =>
      engine.provider.requests
        .filter((request) => request.model !== "title")
        .map((request) => JSON.stringify(request.messages.at(-1)!.content)),
    /** The threads that were started here, once there is one, and what they were asked. */
    async made() {
      const rows = await until(
        () => engine.sync.threads.get().filter((thread) => thread.id !== other.id),
        (rows) => rows.length > 0 && rows.every((row) => row.lastLine !== ""),
      );
      return rows.map(({ folder, title }) => ({ folder, title }));
    },
    async [Symbol.asyncDispose]() {
      await engine[Symbol.asyncDispose]();
      rmSync(bin, { recursive: true });
    },
  };
}

test("the prompt stays while a worktree is made, and when it cannot be", async () => {
  await using host = await making("the disk is full");
  const { page } = host;
  expect(await field(page).innerText()).toBe("Add a list");
  // It takes no key meanwhile.
  await page.keyboard.type("!");
  expect(await field(page).innerText()).toBe("Add a list");
  host.go();
  await page.getByRole("alert").getByText("Couldn’t create the worktree: the disk is full").waitFor();
  expect(await field(page).innerText()).toBe("Add a list");
  await page.getByRole("button", { name: "Works in: New worktree" }).waitFor();
  expect(host.engine.sync.threads.get()).toHaveLength(1);
});

test("another thread can be written in while a worktree is made, and stays shown when it is there", async () => {
  await using host = await making();
  const { page, engine, project, other } = host;
  await page.keyboard.press("ControlOrMeta+J");
  await page.keyboard.type("something");
  await page.keyboard.press("Enter");
  await page.waitForURL(`**/thread/${other.id}`);
  await field(page).click();
  await page.keyboard.type("A draft");
  expect(await field(page).innerText()).toBe("A draft");
  engine.provider.script({ chunks: ["Added."] });
  host.go();
  expect(await host.made()).toEqual([{ folder: `${project.folder}-add-a-list`, title: "Add a list" }]);
  expect(new URL(page.url()).pathname).toBe(`/thread/${other.id}`);
  expect(await field(page).innerText()).toBe("A draft");
  // Its start is empty again.
  await page.goto(`${engine.url}/project/${project.id}/new`);
  await page.getByRole("button", { name: "Works in: Project folder" }).waitFor();
  expect(await field(page).innerText()).toBe("");
});

test("a page that is opened and left while a worktree is made does not send the prompt twice", async () => {
  await using host = await making();
  const { page, engine, project } = host;
  await host.leaveAndReturn();
  expect(await field(page).innerText()).toBe("Add a list");
  await field(page).press("Enter");
  engine.provider.script({ chunks: ["Added."] });
  host.go();
  await page.waitForURL("**/thread/*");
  await page.getByText("Added.").waitFor();
  expect(await host.made()).toEqual([{ folder: `${project.folder}-add-a-list`, title: "Add a list" }]);
});

test("while a worktree is made its choice is fixed, and nothing gets into the field", async () => {
  await using host = await making();
  const { page, engine } = host;
  expect(await place(page).isDisabled()).toBe(true);
  await field(page).focus();
  await inPage(
    field(page),
    `const clipboardData = new DataTransfer();
     clipboardData.setData("text/plain", " and more");
     element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));`,
  );
  // As an input method writes, which nothing can refuse.
  await inPage(field(page), `document.execCommand("insertText", false, "x")`);
  expect(await field(page).innerText()).toBe("Add a list");
  engine.provider.script({ chunks: ["Added."] });
  host.go();
  await page.waitForURL("**/thread/*");
  await page.getByText("Added.").waitFor();
  expect(await field(page).innerText()).toBe("");
});

test("after a page was opened and left, a first prompt that is refused is back in its thread's field", async () => {
  // One file more than a prompt can have.
  await using host = await making("", 11);
  const { page } = host;
  await host.leaveAndReturn();
  host.go();
  await page.waitForURL("**/thread/*");
  await page.getByRole("alert").waitFor();
  await field(page).getByText("Add a list").waitFor();
});

test("after a page was opened and left, a first prompt whose answer was lost is sent once, and is no draft", async () => {
  await using host = await making();
  const { page, engine } = host;
  await host.leaveAndReturn();
  engine.provider.script({ chunks: ["Added."] });
  host.loseNext();
  host.go();
  await page.waitForURL("**/thread/*");
  await page.getByText("Added.").waitFor();
  await until(
    () => page.evaluate(`Object.keys(localStorage).filter((key) => /^slk-(draft|lost):/.test(key)).length`),
    (kept) => kept === 0,
  );
  expect(await field(page).innerText()).toBe("");
  expect(host.prompts()).toHaveLength(2);
});

test("after a page was opened and left, a follow-up waits for the first prompt's files", async () => {
  await using host = await making("", 1);
  const { page, engine } = host;
  await page.route("**/api/upload**", async (route) => {
    await Bun.sleep(800);
    await route.continue();
  });
  await host.leaveAndReturn();
  engine.provider.script({ chunks: ["Added."] }, { chunks: ["Tested."] });
  host.go();
  await page.waitForURL("**/thread/*");
  await field(page).click();
  await page.keyboard.type("Then test it");
  await page.keyboard.press("Enter");
  await page.getByText("Tested.").waitFor();
  const [, first, second] = host.prompts();
  expect(first).toContain("Add a list");
  expect(second).toContain("Then test it");
});

test("what is chosen for another project's thread stays while a worktree is made", async () => {
  await using host = await making();
  const { page, engine } = host;
  const second = await engine.project("Second");
  await page.waitForTimeout(200);
  await host.to(`/project/${second.id}/new`);
  const model = page.getByRole("button", { name: "Choose model" });
  await model.click();
  await page.getByRole("menuitemradio", { name: "thinking" }).click();
  await model.getByText("thinking").waitFor();
  engine.provider.script({ chunks: ["Added."] });
  host.go();
  await host.made();
  await page.waitForTimeout(200);
  expect(await model.innerText()).toContain("thinking");
});

test("what was chosen for a thread is not chosen for the next, wherever its user was when it was created", async () => {
  await using host = await making();
  const { page, engine, project, other } = host;
  const model = page.getByRole("button", { name: "Choose model" });
  await model.click();
  await page.getByRole("menuitemradio", { name: "thinking" }).click();
  await model.getByText("thinking").waitFor();
  await host.to(`/thread/${other.id}`);
  await page.getByRole("heading", { name: "Something else" }).waitFor();
  engine.provider.script({ chunks: ["Added."] });
  host.go();
  await host.made();
  await host.to(`/project/${project.id}/new`);
  await place(page).waitFor();
  expect(await model.innerText()).not.toContain("thinking");
});

test("an issue that is started while a worktree is made gets its prompt, and nobody is taken away from it", async () => {
  await using host = await making();
  const { page, engine, project } = host;
  const gh = `#!/bin/sh\necho '${JSON.stringify([
    {
      number: 43,
      title: "Import tracks",
      url: "https://github.com/a/b/issues/43",
      updatedAt: new Date().toISOString(),
      author: { login: "kim" },
      body: "",
      labels: [],
      assignees: [],
      blockedBy: { nodes: [] },
      closedByPullRequestsReferences: [],
      comments: [],
    },
  ])}'\n`;
  writeFileSync(join(host.bin, "gh"), gh, { mode: 0o755 });
  await host.to(`/project/${project.id}/issue/43`);
  await page.getByRole("button", { name: "Start a thread" }).click();
  await page.getByText("Creating the worktree…").waitFor();
  engine.provider.script({ chunks: ["Added."] });
  host.go();
  await field(page)
    .getByText(/^Work on issue #43/)
    .waitFor();
  expect(await host.made()).toHaveLength(1);
  expect(new URL(page.url()).pathname).toBe(`/project/${project.id}/new`);
  expect(await field(page).innerText()).toBe("Work on issue #43: Import tracks\nhttps://github.com/a/b/issues/43");
});

test("who signs out while a worktree is made has the prompt back, and can send it", async () => {
  await using host = await making();
  const { page, engine } = host;
  await page.context().clearCookies();
  host.drop();
  await page.getByLabel("Token").waitFor({ timeout: 8000 });
  await page.getByLabel("Token").fill(engine.token);
  await page.keyboard.press("Enter");
  await field(page).getByText("Add a list").waitFor();
  expect(await page.getByText("Creating the worktree…").count()).toBe(0);
  expect(await page.getByRole("alert").count()).toBe(0);
  expect(await page.getByRole("button", { name: "Send" }).isEnabled()).toBe(true);
  host.go();
});

test("why a worktree could not be made is said at its start, whatever was typed elsewhere meanwhile", async () => {
  await using host = await making("the disk is full");
  const { page, engine, project, other } = host;
  const second = await engine.project("Second");
  await host.to(`/thread/${other.id}`);
  await page.getByRole("heading", { name: "Something else" }).waitFor();
  host.go();
  await page.waitForTimeout(500);
  await field(page).click();
  await page.keyboard.type("a");
  const model = page.getByRole("button", { name: "Choose model" });
  await model.click();
  await page.getByRole("menuitemradio", { name: "thinking" }).click();
  await model.getByText("thinking").waitFor();
  await host.to(`/project/${second.id}/new`);
  await page.getByRole("button", { name: "Project: Second" }).waitFor();
  engine.provider.script({ chunks: ["Hello."] });
  await field(page).click();
  await page.keyboard.type("Say hello");
  await page.keyboard.press("Enter");
  await page.getByText("Hello.").waitFor();
  await host.to(`/project/${project.id}/new`);
  await page.getByRole("alert").getByText("Couldn’t create the worktree: the disk is full").waitFor();
  expect(await field(page).innerText()).toBe("Add a list");
});

test("a connection that is lost while a worktree is made leaves one thread, with the prompt", async () => {
  await using host = await making();
  const { page, engine, project } = host;
  host.drop();
  await page.waitForTimeout(300);
  await page.getByText("Creating the worktree…").waitFor();
  engine.provider.script({ chunks: ["Added."] });
  host.go();
  await page.waitForURL("**/thread/*");
  await page.getByText("Added.").waitFor();
  expect(await host.made()).toEqual([{ folder: `${project.folder}-add-a-list`, title: "Add a list" }]);
});

test("a thread whose project got another folder is not said to be in a worktree", async () => {
  await using engine = await start();
  const project = await library(engine);
  const thread = await engine.thread(project);
  await engine.ask(thread, "Where are you?", "Here.");
  await engine.sync.updateProject(project.id, { folder: newFolder() });
  const page = await signedIn(browser, engine, {}, `/thread/${thread.id}`);
  const branch = page.getByRole("banner").getByTitle(/main/).locator("visible=true");
  await branch.waitFor();
  expect(await page.getByRole("banner").innerHTML()).not.toMatch(/worktree/i);
});

test("a folder that can have no worktree says so where it is chosen, and nowhere else", async () => {
  await using engine = await start();
  const project = await engine.project("Notes");
  const page = await at(engine, project.id);
  await place(page).waitFor();
  expect(await page.getByText(/Git repository/).count()).toBe(0);
  await place(page).click();
  const own = page.getByRole("menuitemradio", { name: "New worktree" });
  await own.getByText("Needs a Git repository with a commit").waitFor();
  expect(await own.getAttribute("aria-disabled")).toBe("true");
});

test("the choice fits every screen, and can be touched", async () => {
  await using engine = await start();
  const project = await library(engine);
  for (const viewport of [desktop, phone, duoClosed, duoOpen]) {
    const touch = viewport === desktop ? {} : { hasTouch: true, isMobile: true };
    const page = await at(engine, project.id, { viewport, ...touch });
    await place(page).click();
    const own = page.getByRole("menuitemradio", { name: "New worktree" });
    expect((await own.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // The folder's path is cut at its start.
    await fits(page, "p");
    await own.click();
    await page.getByText(/Uncommitted changes are not in it/).waitFor();
    await fits(page, "p");
  }
});
