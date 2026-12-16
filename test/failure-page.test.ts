// When the model side fails, as a thread shows it, in the installed Google Chrome against the host as it is built: the
// line of a request that waits to be asked again, counting down, the card of a reply that failed with Details and
// Retry, the card of a missing key, the header's count, the keyboard, and a phone's width. The fake provider fails.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import type { Browser, Locator, Page } from "playwright-core";
import { fits, focused, inPage, launch, signedIn as link, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { startHost, when } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
const replies = (page: Page) => page.locator("[data-reply]");
const card = (page: Page) => page.locator(".failure");
const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
const style = (element: Locator, property: string) =>
  inPage<string>(element, `return getComputedStyle(element)[${JSON.stringify(property)}]`);

/** A project, a thread in it, and a page of the thread. */
async function thread(engine: Engine, options = {}) {
  const project = await engine.project("Ridgeline");
  const thread = await engine.thread(project);
  const page = await link(browser, engine, options, `/thread/${thread.id}`);
  return { thread, page };
}
/** Has the next reply write `first` and then fail with a refusal once released. */
function failing(engine: Engine, first = "I’ll upload the three images to staging.") {
  const gate = Promise.withResolvers<void>();
  engine.provider.script({ chunks: [first, gate.promise], fail: "The model refused to complete the request" });
  return gate;
}

test("while a request waits to be asked again, the reply's line counts the seconds down and says why", async () => {
  await using engine = await start({ env: { SLK_TEST_RETRY_MS: "2000" } });
  const { thread: one, page } = await thread(engine);
  await field(page).waitFor();
  engine.provider.script(
    { chunks: ["Half of it"], drop: true },
    { chunks: [], error: { status: 429, message: "Rate limit reached" } },
    { chunks: ["The whole answer."] },
  );
  await engine.sync.send(one.id, "Publish the new covers to staging.");
  const reply = replies(page).last();
  const line = reply.locator('[data-activity="working"]');
  await line.getByText("Waiting 2s to retry · connection lost").waitFor();
  expect(await style(line.locator(".spin"), "width")).toBe("19px");
  expect(await style(line.locator(".spin line").first(), "animationName")).toBe("cadence-top");
  expect(await style(line.locator(".spin line").last(), "animationName")).toBe("cadence-bot");
  // What was written stays while it waits.
  expect(await reply.locator(".prose > p").innerText()).toBe("Half of it");
  await line.getByText("Waiting 1s to retry · connection lost").waitFor();
  // The next wait is twice as long, for the next reason.
  await line.getByText("Waiting 4s to retry · rate limited").waitFor();
  await line.getByText("Waiting 3s to retry · rate limited").waitFor();
  await reply.getByText("The whole answer.").waitFor({ timeout: 6000 });
  expect(await line.count()).toBe(0);
  expect(await reply.locator(".prose").innerText()).toBe("The whole answer.");
  expect(await card(page).count()).toBe(0);
}, 30_000);

test("a failed reply shows its card with what failed, what Retry does, and Details; Retry writes the reply anew", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const gate = failing(engine);
  await engine.sync.send(one.id, "Publish the new covers to staging.");
  await engine.sync.send(one.id, "Then tell me the address.");
  const reply = replies(page).first();
  await reply.getByText("I’ll upload the three images").waitFor();
  gate.resolve();
  const failed = reply.getByRole("region", { name: "The model refused the request" });
  await failed.waitFor();
  // Calm hairline elevated card with semantic error pill, under what was written.
  expect(await style(failed, "borderColor")).toBe("rgb(233, 233, 230)");
  expect(await style(failed.locator(".tag"), "color")).toBe("rgb(183, 62, 57)");
  expect(await reply.locator(".prose > p").first().innerText()).toBe("I’ll upload the three images to staging.");
  expect(await failed.locator("p").innerText()).toBe(
    "Retry asks the model again, which may end the same way. A prompt that asks otherwise may not. 1 queued follow-up waits until then.",
  );
  // The follow-up waits, as a follow-up.
  expect(await page.getByRole("list", { name: /^Queued/ }).innerText()).toContain("Then tell me the address.");
  // Details: the provider's message.
  const details = failed.getByRole("button", { name: "Details" });
  expect(await details.getAttribute("aria-expanded")).toBe("false");
  await details.click();
  expect(await details.getAttribute("aria-expanded")).toBe("true");
  expect(await failed.getByRole("region", { name: "The provider's message" }).innerText()).toBe(
    "The model refused to complete the request",
  );

  // Retry: the reply is written anew in place of what was there, and the follow-up is answered after it.
  const again = Promise.withResolvers<void>();
  engine.provider.script(
    { chunks: ["I uploaded the covers", again.promise, "."] },
    { chunks: ["It is https://staging.example."] },
  );
  await failed.getByRole("button", { name: "Retry" }).click();
  await reply.getByText("I uploaded the covers").waitFor();
  expect(await card(page).count()).toBe(0);
  expect(await reply.getByText("I’ll upload the three images").count()).toBe(0);
  again.resolve();
  await replies(page).last().getByText("It is https://staging.example.").waitFor();
  expect(await reply.locator(".prose").innerText()).toBe("I uploaded the covers.");
  expect(await page.getByRole("button", { name: "Retry" }).count()).toBe(0);
});

test("a missing key's card leads to Settings, and Retry stays", async () => {
  await using host = await startHost({ env: { ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" } });
  const sync = host.client();
  await when(sync.status, (status) => status === "connected");
  const project = await sync.createProject({ name: "Ridgeline", folder: host.folder });
  const one = await sync.createThread({
    project: project.id,
    model: { provider: "anthropic", id: "claude-sonnet-4-6" },
    effort: "medium",
  });
  await sync.send(one.id, "Publish the new covers to staging.");
  const page = await link(browser, host, {}, `/thread/${one.id}`);
  const failed = page.getByRole("region", { name: "Not signed in to Anthropic" });
  await failed.waitFor();
  expect(await failed.locator("p").innerText()).toBe(
    "slk has no key or sign-in for Anthropic. Connect it in Settings, then Retry.",
  );
  await failed.getByRole("button", { name: "Details" }).click();
  expect(await failed.getByRole("region", { name: "The provider's message" }).innerText()).toBe(
    "Provider is not configured: anthropic",
  );
  // Retry asks again, which fails the same way until there is a key.
  await failed.getByRole("button", { name: "Retry" }).click();
  const again = page.getByRole("region", { name: "Not signed in to Anthropic" });
  await again.getByRole("button", { name: "Retry" }).waitFor();
  // Open Settings goes to their providers, where the provider is connected; Back returns to the thread.
  await again.getByRole("button", { name: "Open Settings" }).click();
  const settings = page.getByRole("main");
  await settings.getByRole("button", { name: "Connect Anthropic" }).waitFor();
  expect(new URL(page.url()).pathname + new URL(page.url()).hash).toBe("/settings#providers");
  await page.goBack();
  await page.getByRole("region", { name: "Not signed in to Anthropic" }).waitFor();
});

test("the header counts a failed thread among those that need their user, until Retry or a prompt", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  let gate = failing(engine);
  await engine.sync.send(one.id, "Publish the new covers to staging.");
  const counted = page.getByRole("button", { name: /^slk menu · 1 needs you, 0 unread/ });
  gate.resolve();
  await counted.waitFor();
  await page.getByRole("button", { name: "Retry" }).waitFor();
  // Retry clears it, and so does a new prompt.
  gate = failing(engine);
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("button", { name: /^slk menu$/ }).waitFor();
  gate.resolve();
  await counted.waitFor();
  engine.provider.script({ chunks: ["Done."] });
  await engine.sync.send(one.id, "Try once more.");
  await page.getByText("Done.").waitFor();
  expect(await counted.count()).toBe(0);
});

test("a card that appears does not take the keyboard from the composer, and its buttons are reached by Tab", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine);
  const gate = failing(engine);
  await engine.sync.send(one.id, "Publish the new covers to staging.");
  await page.getByText("I’ll upload the three images").waitFor();
  await field(page).click();
  await page.keyboard.type("A draft");
  gate.resolve();
  await card(page).waitFor();
  await page.keyboard.type(" goes on");
  await focused(field(page));
  expect(await field(page).innerText()).toBe("A draft goes on");
  // From the card's Details, Tab reaches Retry.
  await card(page).getByRole("button", { name: "Details" }).focus();
  await page.keyboard.press("Enter");
  await card(page).getByRole("region", { name: "The provider's message" }).waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await focused(card(page).getByRole("button", { name: "Retry" }));
});

test("nothing of a failed reply's card is wider than a phone, also with a long message", async () => {
  await using engine = await start();
  const { thread: one, page } = await thread(engine, { viewport: phone, hasTouch: true, isMobile: true });
  const message = `Invalid request: ${"x".repeat(300)} at https://example.com/${"path/".repeat(30)}`;
  engine.provider.script({ chunks: [], error: { status: 400, message } });
  await engine.sync.send(one.id, "Publish the new covers to staging.");
  await card(page).waitFor();
  await card(page).getByRole("button", { name: "Details" }).tap();
  await card(page).locator(".log").waitFor();
  await fits(page);
});
