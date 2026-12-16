// The question card, as a thread shows it, in the installed Google Chrome against the host as it is built: the card
// that asks, choosing with the mouse and with the keyboard, the line an answered card becomes and what it opens, the
// composer's pill and what typing does while a question waits, what a second device sees, and what the card does with
// text a reader could misread. The fake provider makes the calls.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import type { Thread } from "../host/contract.ts";
import { fits, focused, launch, signedIn as link, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import type { Reply } from "./provider.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
const clock = {
  question: "Which clock should the journal follow?",
  options: [
    { title: "Reader’s local time", description: "Follow the clock on the reader’s device." },
    { title: "Trail’s local time", description: "Use the time zone of the featured hike." },
    { title: "Always show sunset" },
  ],
};
const asks = (args: object = clock, text = "I kept the ridgelines fixed."): Reply => ({
  chunks: [text],
  tool: { name: "ask_user", args: args as Record<string, unknown> },
});
const waiting = (page: Page) => page.locator('[data-question="waiting"]');
const answered = (page: Page) => page.locator('[data-question="answered"]');
const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
const pill = (page: Page) => page.getByRole("button", { name: /^Jump to question/ });

/** A project, a thread in it, and a page of the thread. */
async function thread(engine: Engine, options = {}) {
  const project = await engine.project("Ridgeline");
  const thread = await engine.thread(project);
  const page = await link(browser, engine, options, `/thread/${thread.id}`);
  return { project, thread, page };
}
/** Sends a prompt that the provider answers with the question and then `after`. */
async function ask(engine: Engine, thread: Thread, call = asks(), after = "Done.") {
  engine.provider.script(call, { chunks: [after] });
  await engine.sync.send(thread.id, "Can the mountains change with the time of day?");
}
/** What the model got back for its last tool call. */
const told = (engine: Engine) =>
  String(
    engine
      .requests()
      .at(-1)!
      .messages.findLast((message) => message.role === "tool")!.content,
  );

test("the card asks with its options, the first chosen; a click and Confirm answer it, and the line it becomes opens them read-only", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  await ask(engine, one);
  const card = waiting(page);
  await card.waitFor();
  const group = card.getByRole("group", { name: "Which clock should the journal follow?" });
  const radios = group.getByRole("radio");
  expect(await radios.count()).toBe(3);
  expect(await radios.nth(0).isChecked()).toBe(true);
  expect(await group.getByText("Use the time zone of the featured hike.").count()).toBe(1);
  // The header counts the thread among those that need their user.
  await page.getByRole("button", { name: /^slk menu · 1 needs you/ }).waitFor();

  await card.getByText("Trail’s local time").click();
  expect(await radios.nth(1).isChecked()).toBe(true);
  await card.getByRole("button", { name: "Confirm choice" }).click();
  const line = answered(page);
  await line.waitFor();
  expect(await line.textContent()).toBe("Which clock should the journal follow?You chose: Trail’s local time");
  await page.getByText("Done.").waitFor();
  expect(told(engine)).toBe("The user chose: Trail’s local time\nUse the time zone of the featured hike.");
  // Opened: the options, the chosen one marked, and nothing to change it with.
  await line.getByRole("button").click();
  const options = line.getByRole("list", { name: "Options" }).getByRole("listitem");
  expect(await options.allTextContents()).toEqual([
    "Reader’s local timeFollow the clock on the reader’s device.",
    "Trail’s local timeUse the time zone of the featured hike.",
    "Always show sunset",
  ]);
  expect(await options.nth(1).getByLabel("Chosen").count()).toBe(1);
  expect(await line.getByLabel("Chosen").count()).toBe(1);
  expect(await line.getByRole("radio").count()).toBe(0);
  expect(await page.getByRole("button", { name: /Change/ }).count()).toBe(0);
  // A page loaded again shows the same.
  await page.reload();
  await answered(page).waitFor();
  expect(await answered(page).textContent()).toContain("You chose: Trail’s local time");
});

test("arrow keys move between the options and Enter confirms, and the keyboard stays with the card", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  await ask(engine, one);
  const card = waiting(page);
  await card.waitFor();
  await card.getByRole("radio").first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  expect(await card.getByRole("radio").nth(2).isChecked()).toBe(true);
  await page.keyboard.press("ArrowUp");
  expect(await card.getByRole("radio").nth(1).isChecked()).toBe(true);
  await page.keyboard.press("Enter");
  await answered(page).waitFor();
  expect(await answered(page).textContent()).toContain("You chose: Trail’s local time");
  // On the line it became, which opens with the keyboard.
  await focused(answered(page).getByRole("button"));
  await page.keyboard.press("Enter");
  await answered(page).getByRole("list", { name: "Options" }).waitFor();
});

test("the composer's pill goes to the card, and what is typed while a question waits answers it", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  // A thread longer than the window, whose question is out of the view once the reader scrolls up.
  await engine.ask(
    one,
    "Make the header feel like the trail.",
    ...Array.from({ length: 12 }, () => "A paragraph.\n\n"),
  );
  await ask(engine, one);
  await waiting(page).waitFor();
  // At the end the card is in the view, and the pill is not shown.
  expect(await pill(page).isVisible()).toBe(false);
  expect(await field(page).getAttribute("aria-placeholder")).toBe("Answer the question…");
  await page.locator("[data-view]").evaluate((view) => {
    view.scrollTop = 0;
  });
  await pill(page).waitFor();
  expect(await pill(page).innerText()).toBe("1 question");
  // Not "Jump to latest" beside it: the pill is the one way down.
  expect(await page.getByRole("button", { name: "Jump to latest" }).count()).toBe(0);
  await pill(page).click();
  await focused(waiting(page).getByRole("radio").first());
  expect(await waiting(page).isVisible()).toBe(true);
  await pill(page).waitFor({ state: "hidden" });

  // Typed instead: the text answers the question, and is no follow-up.
  await field(page).click();
  await page.keyboard.type("Both, side by side.");
  expect(await page.getByRole("button", { name: "Answer the question" }).isEnabled()).toBe(true);
  await page.keyboard.press("Enter");
  await answered(page).waitFor();
  expect(await answered(page).textContent()).toBe(
    "Which clock should the journal follow?You answered: Both, side by side.",
  );
  await page.getByText("Done.").waitFor();
  expect(told(engine)).toBe("The user answered in their own words:\nBoth, side by side.");
  expect(await field(page).textContent()).toBe("");
  // Nothing was queued: the thread is done after its reply, and the model was not asked again.
  await engine.row(one, (row) => row.state === "idle");
  await Bun.sleep(100);
  expect(engine.requests().length).toBe(3);
  expect(await field(page).getAttribute("aria-placeholder")).toBe("Ask a follow-up…");
});

test("with several questions waiting the pill counts them, and typing answers the oldest", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const both: Reply = {
    chunks: [],
    tool: [
      { name: "ask_user", args: clock },
      { name: "ask_user", args: { ...clock, question: "And which season?" } },
    ],
  };
  engine.provider.script(both, { chunks: ["Done."] });
  await engine.sync.send(one.id, "Go");
  await waiting(page).nth(1).waitFor();
  await page.locator("[data-view]").evaluate((view) => {
    view.scrollTop = 0;
  });
  await page.setViewportSize({ width: 1280, height: 420 });
  await pill(page).waitFor();
  expect(await pill(page).innerText()).toBe("2 questions");
  await field(page).click();
  await page.keyboard.type("Local");
  await page.keyboard.press("Enter");
  await answered(page).waitFor();
  expect(await answered(page).textContent()).toBe("Which clock should the journal follow?You answered: Local");
  expect(await waiting(page).locator("legend").textContent()).toBe("And which season?");
  // The pill counts the card that is left, which it may hide when the card is in the view.
  expect(await page.locator(".ask-pill .wide").textContent()).toBe("1 question");
});

test("an answer on one device is the answer on the other", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const other = await link(browser, engine, {}, `/thread/${one.id}`);
  await ask(engine, one);
  await waiting(page).waitFor();
  await waiting(other).waitFor();
  await waiting(other).getByText("Always show sunset").click();
  await waiting(other).getByRole("button", { name: "Confirm choice" }).click();
  await answered(page).waitFor();
  expect(await waiting(page).count()).toBe(0);
  expect(await answered(page).textContent()).toContain("You chose: Always show sunset");
  expect(await field(page).getAttribute("aria-placeholder")).not.toBe("Answer the question…");
});

test("a text begun for a question that another device answered meanwhile is refused, and stays", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const other = await link(browser, engine, {}, `/thread/${one.id}`);
  await ask(engine, one);
  await waiting(page).waitFor();
  await field(page).click();
  await page.keyboard.type("The trail's");
  await waiting(other).getByRole("button", { name: "Confirm choice" }).click();
  await answered(page).waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("This question is not waiting for an answer.").waitFor();
  expect(await field(page).textContent()).toBe("The trail's");
  await page.getByText("Done.").waitFor();
  expect(told(engine)).toBe("The user chose: Reader’s local time\nFollow the clock on the reader’s device.");
  expect(engine.requests().length).toBe(2);
});

test("a card that arrives does not take the keyboard from the composer", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  await field(page).click();
  await page.keyboard.type("Also check the");
  await ask(engine, one);
  await waiting(page).waitFor();
  await page.keyboard.type(" covers.");
  await focused(field(page));
  expect(await field(page).textContent()).toBe("Also check the covers.");
});

test("what the model wrote is shown as text, with the characters a reader cannot see marked", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const tricky = {
    question: "Delete **all** <b>files</b>?\u202E",
    options: [{ title: "Yes\u200B", description: "[link](https://example.com)" }, { title: "No" }],
  };
  await ask(engine, one, asks(tricky));
  const card = waiting(page);
  await card.waitFor();
  expect(await card.locator("legend").textContent()).toBe("Delete **all** <b>files</b>?⟨U+202E⟩");
  expect(await card.locator("legend b, a").count()).toBe(0);
  expect(await card.locator("label").first().textContent()).toBe("Yes⟨U+200B⟩[link](https://example.com)");
  expect(await card.locator(".unseen").count()).toBe(2);
});

test("a question that the reply was stopped under says that it was not answered", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  await ask(engine, one);
  await waiting(page).waitFor();
  await engine.sync.stopThread(one.id);
  const line = page.locator('[data-question="unanswered"]');
  await line.waitFor();
  expect(await line.textContent()).toBe(
    "Which clock should the journal follow?Not answered · The reply was stopped first",
  );
});

test("nothing of a card is wider than a phone, and the pill is the phone's", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine, { viewport: phone, hasTouch: true, isMobile: true });
  const long = {
    question: `Which ${"very ".repeat(30)}long question?`,
    options: [
      { title: "A".repeat(120), description: "B".repeat(200) },
      { title: "Short", description: "" },
    ],
  };
  await ask(engine, one, asks(long));
  await waiting(page).waitFor();
  // On the phone the pill is there with the card in the view, as the phone design has it.
  await pill(page).waitFor();
  expect(await pill(page).innerText()).toBe("Question");
  await fits(page);
  await waiting(page).getByRole("button", { name: "Confirm choice" }).click();
  await answered(page).waitFor();
  await fits(page);
  await answered(page).getByRole("button").click();
  await fits(page);
});
