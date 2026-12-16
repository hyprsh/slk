// The permission card, as a thread shows it, in the installed Google Chrome against the host as it is built: the card
// that asks, its second step for "Always allow…", the line a decided card becomes, the header's count of threads that
// need their user, what a second device sees, the project's commands on its settings page, and what the card does with a
// command a reader could misread. The fake provider makes the calls, and every command runs in the folder of its
// test's host.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { Thread } from "../host/contract.ts";
import { fits, focused, inPage, launch, signedIn as link, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import type { Reply } from "./provider.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
const bash = (command: string, description = "Writes three new files to public/covers/small/."): Reply => ({
  chunks: [],
  tool: { name: "bash", args: { command, description } },
});
const file = (name: string, args: Record<string, unknown>): Reply => ({ chunks: [], tool: { name, args } });
const pending = (page: Page) => page.locator('[data-permission="pending"]');
const record = (page: Page) => page.locator(".record");
const menu = (page: Page) => page.getByRole("button", { name: /^slk menu/ });

/** A project, a thread in it, and a page of the thread. */
async function thread(engine: Engine, name = "Ridgeline", options = {}) {
  const project = await engine.project(name);
  const thread = await engine.thread(project);
  const page = await link(browser, engine, options, `/thread/${thread.id}`);
  return { project, thread, page };
}
/** Sends a prompt that the provider answers with the call and then `after`. */
async function ask(engine: Engine, thread: Thread, call: Reply, after = "Done.") {
  engine.provider.script(call, { chunks: [after] });
  await engine.sync.send(thread.id, "Speed up the journal on mobile.");
}

test("the card asks with the command and what it does; Allow once runs it and leaves the approved line", async () => {
  await using engine = await start();
  const { project, thread: one, page } = await thread(engine);
  await ask(engine, one, bash("touch ran"));
  const card = pending(page);
  await card.waitFor();
  expect(await card.getByText("Permission required").count()).toBe(1);
  expect(await card.getByRole("heading", { level: 3 }).textContent()).toBe("Run this command?");
  expect(await card.getByRole("group", { name: "Command" }).textContent()).toBe("touch ran");
  expect(await card.getByText("Writes three new files to public/covers/small/.").count()).toBe(1);
  expect(await card.locator(".scope").getAttribute("title")).toBe(project.folder);
  expect(existsSync(join(project.folder, "ran"))).toBe(false);
  // The header counts the thread among those that need their user.
  await menu(page)
    .and(page.getByRole("button", { name: /1 needs you/ }))
    .waitFor();

  await card.getByRole("button", { name: "Allow once" }).click();
  await record(page).waitFor();
  expect(await record(page).getAttribute("data-permission")).toBe("approved");
  expect(await record(page).textContent()).toContain("Approved · This time only");
  await page.getByText("Done.").waitFor();
  expect(existsSync(join(project.folder, "ran"))).toBe(true);
  // Nothing needs the user any more, and the thread on screen is read: the menu counts nothing.
  await page.getByRole("button", { name: "slk menu", exact: true }).waitFor();
  // The line opens what was asked; a page loaded again shows the same.
  await record(page).locator("> button").click();
  expect(await record(page).getByRole("group", { name: "Command" }).textContent()).toBe("touch ran");
  await page.reload();
  await record(page).waitFor();
  expect(await record(page).textContent()).toContain("Approved · This time only");
});

test("Always allow… asks once more, Back returns, and allowing it for good lists the command in the project", async () => {
  await using engine = await start();
  const { project, thread: one, page } = await thread(engine);
  await ask(engine, one, bash("bun run covers --width 720"));
  const card = pending(page);
  await card.getByRole("button", { name: "Always allow…" }).click();
  expect(await card.getByRole("heading", { level: 3 }).textContent()).toBe("Remember this exact command?");
  expect(await card.textContent()).toContain("Allow this exact command in Ridgeline without asking again.");
  await card.getByRole("button", { name: "Back" }).click();
  expect(await card.getByRole("heading", { level: 3 }).textContent()).toBe("Run this command?");
  await card.getByRole("button", { name: "Always allow…" }).click();
  await card.getByRole("button", { name: "Always allow in this project" }).click();
  await record(page).waitFor();
  expect(await record(page).textContent()).toContain("Approved · Always in this project");
  expect(engine.projects().find((one) => one.id === project.id)!.allowed).toEqual(["bun run covers --width 720"]);

  // The project's settings list it, and taking it out of the list makes the command ask again. Saved, the page goes
  // back to the thread.
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Project settings" }).click();
  const settings = page.getByRole("main");
  await settings.getByText("bun run covers --width 720").waitFor();
  await settings.getByRole("button", { name: "Remove bun run covers --width 720" }).click();
  await settings.getByRole("button", { name: "Save changes" }).click();
  await record(page).waitFor();
  expect(engine.projects().find((one) => one.id === project.id)!.allowed).toEqual([]);
});

test("Decline leaves the declined line, and the reply goes on without the command", async () => {
  await using engine = await start();
  const { project, thread: one, page } = await thread(engine);
  await ask(engine, one, bash("touch ran"), "Then I will not.");
  await pending(page).getByRole("button", { name: "Decline" }).click();
  await page.getByText("Then I will not.").waitFor();
  expect(await record(page).getAttribute("data-permission")).toBe("declined");
  expect(await record(page).textContent()).toContain("Declined");
  expect(existsSync(join(project.folder, "ran"))).toBe(false);
});

test("an answer on one device is the answer on the other", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const other = await link(browser, engine, {}, `/thread/${one.id}`);
  await ask(engine, one, bash("touch ran"));
  await pending(page).waitFor();
  await pending(other).waitFor();
  await pending(other).getByRole("button", { name: "Allow once" }).click();
  await record(page).waitFor();
  expect(await pending(page).count()).toBe(0);
  expect(await record(page).textContent()).toContain("Approved · This time only");
});

test("a card that arrives does not take the keyboard from the composer", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const field = page.getByRole("textbox", { name: "Message" });
  await field.click();
  await page.keyboard.type("Also check the");
  await ask(engine, one, bash("touch ran"));
  await pending(page).waitFor();
  await page.keyboard.type(" covers.");
  await focused(field);
  expect(await field.textContent()).toBe("Also check the covers.");
});

test("a command a reader could misread shows its invisible characters, and a long one says how long it is", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  // A right-to-left override that would show what follows backwards, and a space nobody sees.
  // And a space that is not one to the shell: `hi<NBSP>#` is one word, so what follows is no comment and runs.
  await ask(engine, one, bash("echo \u202Ehello\u200B world hi\u00A0# ; touch gone"));
  const command = pending(page).getByRole("group", { name: "Command" });
  await command.waitFor();
  expect(await command.textContent()).toBe("echo ⟨U+202E⟩hello⟨U+200B⟩ world hi⟨U+00A0⟩# ; touch gone");
  expect(await command.locator(".unseen").count()).toBe(3);
  await pending(page).getByRole("button", { name: "Decline" }).click();
  await record(page).waitFor();

  const long = Array.from({ length: 30 }, (_, at) => `echo step ${at + 1}`).join("\n");
  await ask(engine, one, bash(long));
  await pending(page).waitFor();
  expect(await pending(page).getByText("30 lines: scroll the box to read all of the command.").count()).toBe(1);
});

test("nothing of a card is wider than a phone", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine, "Ridgeline", { viewport: phone, hasTouch: true, isMobile: true });
  await ask(engine, one, bash(`node scripts/covers.mjs --width 720 --out ${"public/covers/small/".repeat(6)}`));
  await pending(page).waitFor();
  await fits(page, ".subject");
  await pending(page).getByRole("button", { name: "Always allow…" }).click();
  await fits(page, ".subject");
  await pending(page).getByRole("button", { name: "Always allow in this project" }).click();
  await record(page).waitFor();
  await fits(page, ".subject");
});

test("a write or an edit outside the folder shows what it would change, and the line it becomes opens it", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const outside = realpathSync(engine.folder);
  const card = pending(page);
  const box = card.getByRole("region", { name: `Changes of ${outside}/notes.ts` });
  /** The lines of the box: a sign and a text, without the lines' numbers. */
  const lines = () =>
    inPage<string[]>(
      box.locator(":scope > div > div"),
      "return elements.map((line) => line.children[2].textContent + line.children[3].textContent)",
      true,
    );

  // A new file: what it writes, as added lines.
  await ask(
    engine,
    one,
    file("write", { path: "../notes.ts", content: "const a = 1;\nconst b = 2;\n" }),
    "Not written.",
  );
  await box.waitFor();
  expect(await card.getByRole("heading", { level: 3 }).textContent()).toBe("Write a file outside the project?");
  expect(await card.getByRole("group", { name: "File" }).textContent()).toBe(`${outside}/notes.ts`);
  expect(
    await card.getByText("Creates this file, outside the project's folder. Below is what it writes.").count(),
  ).toBe(1);
  expect(await lines()).toEqual(["+const a = 1;", "+const b = 2;"]);
  // In the colours of the file's language.
  await box.locator(".tok-keyword").first().waitFor();
  await card.getByRole("button", { name: "Decline" }).click();
  await page.getByText("Not written.").waitFor();

  // A file that is there: the change from what it holds.
  writeFileSync(join(outside, "notes.ts"), "const a = 1;\nconst b = 2;\n");
  await ask(engine, one, file("write", { path: "../notes.ts", content: "const a = 1;\nconst b = 3;\n" }), "Still not.");
  await box.waitFor();
  expect(
    await card
      .getByText(
        "Replaces what this file, outside the project's folder, holds. Below is the change from what it holds now.",
      )
      .count(),
  ).toBe(1);
  expect(await lines()).toEqual([" const a = 1;", "-const b = 2;", "+const b = 3;"]);
  await card.getByRole("button", { name: "Decline" }).click();
  await page.getByText("Still not.").waitFor();

  // An edit: its change of the file as it is, which Allow once makes.
  await ask(
    engine,
    one,
    file("edit", { path: "../notes.ts", edits: [{ oldText: "b = 2", newText: "b = 4" }] }),
    "Edited.",
  );
  await box.waitFor();
  expect(await card.getByRole("heading", { level: 3 }).textContent()).toBe("Edit a file outside the project?");
  expect(
    await card
      .getByText("Changes this file, outside the project's folder. Below is its change of the file as it is now.")
      .count(),
  ).toBe(1);
  expect(await lines()).toEqual([" const a = 1;", "-const b = 2;", "+const b = 4;"]);
  await card.getByRole("button", { name: "Allow once" }).click();
  await page.getByText("Edited.").waitFor();
  expect(readFileSync(join(outside, "notes.ts"), "utf8")).toBe("const a = 1;\nconst b = 4;\n");
  // The line it became opens what was asked, with the change.
  const approved = record(page).last();
  await approved.locator("> button").click();
  await approved.getByRole("region", { name: `Changes of ${outside}/notes.ts` }).waitFor();

  // A change too large to show says so, with the size of what it writes.
  const large = "x\n".repeat(1500);
  await ask(engine, one, file("write", { path: "../large.txt", content: large }));
  await card
    .getByText(
      "The change is too large to show: more than 1,000 lines or 50 KB, or of a file over 10 MB. What it writes is 3.0 KB.",
      {
        exact: false,
      },
    )
    .waitFor();
  expect(await card.getByRole("region").count()).toBe(0);
});

test("a long change scrolls in its box and says how long it is, marks its invisible characters, and fits a phone", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine, "Ridgeline", { viewport: phone, hasTouch: true, isMobile: true });
  const content = Array.from({ length: 40 }, (_, at) =>
    at === 3 ? "echo \u202Eevil\u200B" : `echo step ${at + 1}`,
  ).join("\n");
  await ask(engine, one, file("write", { path: "../steps.sh", content }));
  const card = pending(page);
  const box = card.getByRole("region");
  await box.waitFor();
  expect(await card.getByText("40 lines: scroll the box to read all of the change.").count()).toBe(1);
  // The box scrolls, and not the page: nothing is wider than the phone but what is in a box.
  expect(await inPage<boolean>(box, "return element.scrollHeight > element.clientHeight")).toBe(true);
  await fits(page, ".subject, .diff");
  // The line with them shows the invisible characters, without colours.
  const marked = box.locator(".unseen");
  expect(await marked.allTextContents()).toEqual(["⟨U+202E⟩", "⟨U+200B⟩"]);
  const line = marked.first().locator("xpath=..");
  expect(await line.textContent()).toBe("echo ⟨U+202E⟩evil⟨U+200B⟩");
  expect(await line.locator("[class^=tok-]").count()).toBe(0);
  // Allow once is on the screen, above the composer, without the page being scrolled.
  const allow = card.getByRole("button", { name: "Allow once" });
  const { y, height } = (await allow.boundingBox())!;
  const composer = (await page.getByRole("textbox", { name: "Message" }).boundingBox())!;
  expect(y + height).toBeLessThanOrEqual(composer.y);
  expect(y).toBeGreaterThan(0);
});

test("until what a write would change is shown, the card says so and does not allow it", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  // The change's script does not arrive, as without a connection.
  await page.route("**/assets/change-*.js", (route) => route.abort());
  await ask(engine, one, file("write", { path: "../notes.txt", content: "notes\n" }));
  const card = pending(page);
  await card.getByText("Loading what it would change…").waitFor();
  expect(await card.getByRole("button", { name: "Allow once" }).isDisabled()).toBe(true);
  expect(await card.getByRole("button", { name: "Decline" }).isDisabled()).toBe(false);
  await page.unroute("**/assets/change-*.js");
  await page.reload();
  await card.getByRole("region").waitFor();
  expect(await card.getByRole("button", { name: "Allow once" }).isDisabled()).toBe(false);
});
