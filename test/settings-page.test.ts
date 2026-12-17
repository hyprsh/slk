// Settings as a page shows them, in the installed Google Chrome against the host as it is
// built: a page of the main column at /settings, opened from the `…` menu, the rail's settings and the palette, with
// Back and Forward and its sections' anchors; a provider connected by a key and by a code entered on its page, Claude's
// warning and its copied code, a sign-in that survives leaving the page, the models of new threads and the models
// offered, About, the keyboard, and a phone's width. The host sends every HTTPS request to the stand-in of test/accounts.ts.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { startAccounts } from "./accounts.ts";
import { fits, focused, inPage, launch, signedIn as link, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until, when } from "./host.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

/** A host with the stand-in of the providers' sites, a project, and a page at its start. */
async function setUp(options = {}) {
  const accounts = startAccounts();
  const engine = await start({ env: { SLK_TEST_ORIGINS: accounts.url } });
  await engine.project("Ridgeline");
  const page = await link(browser, engine, options, "/");
  await page.getByRole("button", { name: "Actions" }).waitFor();
  return {
    engine,
    accounts,
    page,
    async [Symbol.asyncDispose]() {
      await engine[Symbol.asyncDispose]();
      await accounts.stop();
    },
  };
}

/** Settings, in the main column where a thread is shown. */
const settings = (page: Page) => page.getByRole("main");
const path = (page: Page) => new URL(page.url()).pathname;
const provider = (page: Page, name: string) =>
  settings(page)
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });

/** Opens Settings from the `…` menu, which is an anchored menu on both desktop and phone. */
async function open(page: Page) {
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await settings(page).getByRole("region", { name: "Providers" }).waitFor();
  // A page, under the header, which names it: no dialog.
  expect(path(page)).toBe("/settings");
  expect(await page.getByRole("banner").getByText("Settings", { exact: true }).count()).toBe(1);
  expect(await page.getByRole("dialog").count()).toBe(0);
}

test("Settings are a page from the `…` menu and the rail, connect a provider by its key, and its models are there at once", async () => {
  await using setup = await setUp();
  const { page, accounts } = setup;
  const start = path(page);
  await open(page);
  // The column of the thread's document: as wide, and in the middle of the window.
  const column = (await settings(page).getByRole("heading", { level: 1, name: "Settings" }).boundingBox())!;
  expect(column.width).toBe(712);
  expect(column.x).toBe((1280 - 712) / 2);
  // Every provider, with how it is connected.
  const names = await settings(page).getByRole("region", { name: "Providers" }).getByRole("listitem").allInnerTexts();
  expect(names.map((text) => text.split("\n").slice(0, 2).join(" · "))).toEqual([
    "Anthropic · Not connected",
    "OpenAI · Not connected",
    "OpenAI Codex · Not connected",
    "OpenRouter · Not connected",
    "Google Gemini · Not connected",
    "Google AI Ultra plan · Not connected",
    "xAI · Not connected",
  ]);
  await settings(page)
    .getByRole("region", { name: "About" })
    .getByText(/^slk \d/)
    .waitFor();
  await fits(page);

  // A wrong key is refused with the provider's words, without the key; the right one connects it.
  const openrouter = provider(page, "OpenRouter");
  await openrouter.getByRole("button", { name: "Connect OpenRouter" }).click();
  const key = openrouter.getByLabel("API key");
  await key.fill("sk-or-v1-a-wrong-key-of-the-test-0001");
  await key.press("Enter");
  const alert = openrouter.getByRole("alert");
  await alert.waitFor();
  expect(await alert.innerText()).toContain("OpenRouter refused the key with 401");
  expect(await alert.innerText()).not.toContain("a-wrong-key");
  accounts.keys.add("sk-or-v1-the-right-key-of-the-test-0001");
  await key.fill("sk-or-v1-the-right-key-of-the-test-0001");
  await openrouter.getByRole("button", { name: "Save key" }).click();
  await openrouter.getByText("Connected by its key").waitFor();
  // Back returns to where Settings were opened from, and Forward to them.
  await page.goBack();
  await until(
    () => path(page),
    (at) => at === start,
  );
  await page.goForward();
  await provider(page, "OpenRouter").getByText("Connected by its key").waitFor();
  // The header's Back leaves the page too.
  await page.getByRole("banner").getByRole("button", { name: "Back", exact: true }).click();
  await until(
    () => path(page),
    (at) => at === start,
  );

  // The composer offers its models now.
  await page.getByRole("button", { name: "Choose model" }).click();
  await page
    .getByRole("menuitemradio", { name: /Claude Opus Latest/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");

  // From the Hub's direct Settings button, too.
  await page
    .getByRole("banner")
    .getByRole("button", { name: /^slk menu/ })
    .click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await provider(page, "OpenRouter").getByText("Connected by its key").waitFor();
  expect(path(page)).toBe("/settings");
  // The keyboard is at the page's title once the menus have closed.
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await focused(settings(page).getByRole("heading", { level: 1, name: "Settings" }));
});

test("Settings come from the palette, and an address with a section's anchor shows that section", async () => {
  await using setup = await setUp();
  const { page } = setup;
  // Once the menus' script is there, which has the keys.
  await page.locator('[data-slot="popover-trigger"]').waitFor();
  await page.keyboard.press("ControlOrMeta+K");
  await page.keyboard.type("settings");
  await page.keyboard.press("Enter");
  await settings(page).getByRole("region", { name: "Providers" }).waitFor();
  expect(path(page)).toBe("/settings");
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.goto(`${setup.engine.url}/settings#about`);
  const about = settings(page).getByRole("region", { name: "About" });
  // Settings again, from the `…` menu, is the page that is there: no second entry of the history.
  await page.locator('[data-slot="popover-trigger"]').waitFor();
  const entries = await page.evaluate("history.length");
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  expect(new URL(page.url()).hash).toBe("#about");
  expect(await page.evaluate("history.length")).toBe(entries);
  await about.getByText(/^slk \d/).waitFor();
  await until(
    () => inPage<number>(about, "return element.getBoundingClientRect().top"),
    (top) => top < 400 && top >= 0,
  );
  for (const id of ["providers", "models", "notifications", "about"])
    expect(await settings(page).locator(`section#${id}`).count()).toBe(1);
});

test("Claude's sign-in warns first, and finishes with the code its page shows; a device code is shown on a phone", async () => {
  await using setup = await setUp({ viewport: phone });
  const { page, accounts } = setup;
  await open(page);
  const claude = provider(page, "Anthropic");
  await claude.getByRole("button", { name: "Connect Anthropic" }).click();
  await claude.getByText(/may be against Anthropic's terms/).waitFor();
  await claude.getByRole("button", { name: "Sign in with Claude" }).click();
  const link = claude.getByRole("link", { name: "Open the sign-in page" });
  await link.waitFor();
  const state = new URL((await link.getAttribute("href"))!).searchParams.get("state")!;
  await claude.getByLabel("Paste the code the page shows").fill(`${accounts.claude.code}#${state}`);
  await claude.getByRole("button", { name: "Continue" }).click();
  await claude.getByText("Signed in").waitFor();
  await fits(page);

  // xAI's code, entered on its page on any device.
  const xai = provider(page, "xAI");
  await xai.getByRole("button", { name: "Connect xAI" }).click();
  await xai.getByRole("button", { name: "Sign in with SuperGrok or X Premium" }).click();
  await xai.getByText("XAI-CODE").waitFor();
  await fits(page);
  // The page is as wide as the phone, under its header.
  const box = (await settings(page).boundingBox())!;
  const header = (await page.getByRole("banner").boundingBox())!;
  expect([box.x, box.y, box.width]).toEqual([0, header.y + header.height, phone.width]);
  // The sign-in lives on the host: it is still under way after the page was left, and finishes there.
  await page.goBack();
  await page.getByRole("textbox", { name: "Message" }).waitFor();
  await page.goForward();
  await provider(page, "xAI").getByText("XAI-CODE").waitFor();
  accounts.approve("xai");
  await provider(page, "xAI").getByText("Signed in").waitFor();
});

test("Google AI Ultra asks for the owner's own client first, and says where its steps are", async () => {
  await using setup = await setUp();
  const { page, accounts } = setup;
  await open(page);
  const google = provider(page, "Google AI Ultra plan");
  await google.getByRole("button", { name: "Connect Google AI Ultra plan" }).click();
  expect(await google.getByRole("link", { name: "How to create it" }).getAttribute("href")).toBe(
    "https://github.com/hyprsh/slk#google-ai-ultra-sign-in",
  );
  expect(await google.getByRole("button", { name: "Sign in with Google" }).isDisabled()).toBe(true);
  await google.getByLabel("Client ID").fill(accounts.google.clientId);
  await google.getByLabel("Client secret").fill(accounts.google.clientSecret);
  await google.getByRole("button", { name: "Save client" }).click();
  await google.getByText(accounts.google.clientId).waitFor();
  await google.getByRole("button", { name: "Sign in with Google" }).click();
  // The page comes back to the Mac; on another device its address is pasted.
  await google.getByLabel("Paste the address of the page you end on").waitFor();
  await google.getByText(/On another device the last page does not load/).waitFor();
  expect(await page.content()).not.toContain(accounts.google.clientSecret);
});

test("Settings choose the model and effort of new threads, the titles' model, and the models offered", async () => {
  await using setup = await setUp();
  const { page, engine, accounts } = setup;
  accounts.keys.add("sk-or-v1-the-right-key-of-the-test-0001");
  await engine.sync.saveKey("openrouter", "sk-or-v1-the-right-key-of-the-test-0001");
  await open(page);
  const models = settings(page).getByRole("region", { name: "Models" });
  await models.getByLabel("New threads").selectOption("fake/thinking");
  await models.getByLabel("Effort").selectOption("high");
  await models.getByLabel("Titles").selectOption("fake/scripted");
  await when(
    engine.sync.settings,
    (now) => now?.effort === "high" && now.titleModel?.id === "scripted" && now.defaultModel?.id === "thinking",
  );

  // One more model of OpenRouter, found by its name.
  await models.getByRole("button", { name: "Choose the models of OpenRouter" }).click();
  const search = models.getByRole("searchbox", { name: "Search the models of OpenRouter" });
  await search.fill("opus 4.5");
  const box = models.getByRole("checkbox", { name: "Anthropic: Claude Opus 4.5", exact: true });
  // Checked once the host has it: the box shows what is offered.
  await box.click();
  await until(
    () => box.isChecked(),
    (checked) => checked,
  );
  await page.goBack();
  // A new thread starts with them, and the composer offers the model.
  expect(await page.getByRole("button", { name: "Choose model" }).innerText()).toBe("thinking\nHigh");
  await page.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("menuitemradio", { name: "Anthropic: Claude Opus 4.5" }).waitFor();
});

test("Settings in the dark appearance, by the keyboard alone", async () => {
  await using setup = await setUp({ colorScheme: "dark" });
  const { page } = setup;
  const start = path(page);
  await open(page);
  expect(await page.evaluate(`document.documentElement.classList.contains("dark")`)).toBe(true);
  // The keyboard is at the page's title, and goes on into the page.
  await focused(settings(page).getByRole("heading", { level: 1, name: "Settings" }));
  await page.keyboard.press("Tab");
  await focused(provider(page, "Anthropic").getByRole("button", { name: "Connect Anthropic" }));
  await page.keyboard.press("Enter");
  await focused(provider(page, "Anthropic").getByRole("button", { name: "Connect Anthropic" }));
  await page.keyboard.press("Tab");
  await focused(provider(page, "Anthropic").getByLabel("API key"));
  // ⌘K works in a field of the page, as in the composer's.
  await page.keyboard.press("ControlOrMeta+K");
  await page.getByRole("dialog", { name: "Commands" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Commands" }).waitFor({ state: "detached" });
  // Leaving by the header's Back, the keyboard's way.
  await page.getByRole("banner").getByRole("button", { name: "Back", exact: true }).focus();
  await page.keyboard.press("Enter");
  await until(
    () => path(page),
    (at) => at === start,
  );
});

test("Settings keep one appearance for good, or give the page back to the system's", async () => {
  await using setup = await setUp({ colorScheme: "dark" });
  const { page } = setup;
  const dark = (expected: boolean) =>
    page.waitForFunction(`document.documentElement.classList.contains("dark") === ${expected}`);
  await open(page);
  const choice = settings(page).getByRole("region", { name: "Appearance" }).getByLabel("Theme");
  expect(await choice.locator("option").allInnerTexts()).toEqual(["System", "Light", "Dark"]);
  expect(await choice.inputValue()).toBe("system");
  await dark(true);

  await choice.selectOption("Light");
  await dark(false);
  await page.reload();
  await choice.waitFor();
  expect(await choice.inputValue()).toBe("light");
  await dark(false);

  // The menu's switch is the same choice.
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Dark appearance" }).click();
  expect(await choice.inputValue()).toBe("dark");

  // The system's again: at once, as it changes, and after a reload.
  await page.emulateMedia({ colorScheme: "light" });
  await dark(true);
  await choice.selectOption("System");
  await dark(false);
  await page.emulateMedia({ colorScheme: "dark" });
  await dark(true);
  await page.reload();
  await choice.waitFor();
  expect(await choice.inputValue()).toBe("system");
  await page.emulateMedia({ colorScheme: "light" });
  await dark(false);
});

test("About says which TestFlight build the iOS app is and when it expires, from its number in the user agent, and only there", async () => {
  await using setup = await setUp();
  const about = (page: Page) => settings(page).getByRole("region", { name: "About" });
  await open(setup.page);
  await about(setup.page).getByText("Data folder").waitFor();
  expect(await about(setup.page).getByText("iOS app").count()).toBe(0);

  const agent = String(await setup.page.evaluate("navigator.userAgent"));
  const made = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().replace(/\D/g, "").slice(0, 12);
  for (const [build, text] of [
    [made(10), "Expires in 80 days"],
    [made(89), "Expires in 1 day"],
    [made(90), "Expired"],
  ]) {
    const page = await link(browser, setup.engine, { userAgent: `${agent} slkapp/${build}` }, "/settings");
    await about(page).getByText(`Build ${build} · ${text}`, { exact: true }).waitFor();
    await page.context().close();
  }
  // A build of Xcode's own, for the simulator, does not expire.
  const local = await link(browser, setup.engine, { userAgent: `${agent} slkapp/1` }, "/settings");
  await about(local).getByText("Data folder").waitFor();
  expect(await about(local).getByText("iOS app").count()).toBe(0);
}, 20_000);
