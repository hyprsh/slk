// Push in the installed Google Chrome against the host as it is built: the `…` menu's entry that turns push on and off,
// the app's badge that the page sets, and the service worker, which shows a push and opens its thread on a tap. And
// the slk app's device token for APNs, which the page gives the host (docs/architecture.md).
//
// Nothing here reaches a real push service. Chrome's own subscribe asks Google's servers, so the page's PushManager is
// replaced by one that hands out a subscription at the tests' push service (test/push-service.ts). A push the host sent
// there is handed to the service worker by Chrome's DevTools protocol (`ServiceWorker.deliverPushMessage`), which
// dispatches it as Chrome dispatches one it received. Headless Chrome lists no notification it was asked to show, so
// the worker's calls to show one are recorded. A notification in the system cannot be clicked from here, so the tap
// is an event dispatched in the worker.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page, Worker } from "playwright-core";
import { launch, signedIn as link, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";
import { pushEnvironment, startPushService } from "./push-service.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;

/**
 * A page's PushManager that subscribes at the tests' push service, with keys the service made, and keeps the
 * subscription across loads as a browser does; it records the key it was asked to subscribe with. And the page's
 * badge, which records what it is set to.
 */
const fakes = (subscription: { endpoint: string; p256dh: string; auth: string }) => `
  window.badges = [];
  navigator.setAppBadge = async (count) => void window.badges.push(count);
  navigator.clearAppBadge = async () => void window.badges.push(0);
  const data = ${JSON.stringify(subscription)};
  const current = () => localStorage.getItem("test-push") && {
    endpoint: data.endpoint,
    toJSON: () => ({ endpoint: data.endpoint, expirationTime: null, keys: { p256dh: data.p256dh, auth: data.auth } }),
    unsubscribe: async () => (localStorage.removeItem("test-push"), true),
  };
  PushManager.prototype.getSubscription = async () => current();
  PushManager.prototype.subscribe = async (options) => {
    const key = btoa(String.fromCharCode(...new Uint8Array(options.applicationServerKey)));
    localStorage.setItem("test-push", key.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""));
    return current();
  };
`;

/** A host that sends push to a service of its own, a project with a thread, and the thread in a page. */
async function setUp() {
  const service = startPushService();
  const engine = await start({ env: pushEnvironment(service) });
  const project = await engine.project("Ridgeline");
  const thread = await engine.thread(project);
  const page = await link(browser, engine, { permissions: ["notifications"] }, `/thread/${thread.id}`);
  return {
    service,
    engine,
    project,
    thread,
    page,
    async [Symbol.asyncDispose]() {
      await engine[Symbol.asyncDispose]();
      await service.stop();
    },
  };
}
const kept = (engine: Engine): { endpoint: string; origin: string }[] => {
  const file = join(engine.home, "push-subscriptions.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
};
/** Settings' notifications, opened from the `…` menu. */
const notifications = async (page: Page) => {
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  return page.getByRole("main").getByRole("region", { name: "Notifications" });
};
/** The page's service worker, once it runs. */
async function worker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
}

test("Settings turn push on with the host's key and off again; the host sends to the page's origin, not for its thread", async () => {
  await using setup = await setUp();
  const { service, engine, page, thread } = setup;
  const device = service.subscription();
  await page.context().addInitScript(fakes(device));
  await page.reload();
  const section = await notifications(page);
  await section.getByRole("button", { name: "Turn on" }).click();
  await section.getByRole("button", { name: "Turn off" }).waitFor();
  expect(await page.evaluate(`localStorage.getItem("test-push")`)).toBe(await engine.sync.pushKey());
  expect(kept(engine)).toMatchObject([{ endpoint: device.endpoint, origin: engine.url, device: "Mac" }]);
  // A subscription the host has dropped is given to it again when the page starts.
  await engine.sync.unsubscribePush(device.endpoint);
  await page.reload();
  await until(
    () => kept(engine),
    (list) => list.length === 1,
  );
  // Settings are a page in the thread's place: back to the thread.
  await page.goBack();
  await page.getByRole("textbox", { name: "Message" }).waitFor();

  // The page's own thread finishes: the page shows it, and marks it read. Another thread's push opens it at the
  // page's origin.
  await engine.ask(thread, "Check the covers", "Fine.");
  await engine.row(thread, (row) => !row.unread);
  const other = await engine.thread(engine.projects()[0]!);
  await engine.ask(other, "Publish the covers", "Done.");
  const [push] = await service.until(1);
  expect(push!.payload.notification.navigate).toBe(`${engine.url}/thread/${other.id}`);
  await Bun.sleep(100);
  expect(service.received).toHaveLength(1);

  const again = await notifications(page);
  await again.getByRole("button", { name: "Turn off" }).click();
  await again.getByRole("button", { name: "Turn on" }).waitFor();
  expect(kept(engine)).toEqual([]);
}, 20_000);

test("Settings say why there is no push: blocked, or on an iPhone, whose notifications are the app's", async () => {
  await using setup = await setUp();
  const { engine, page } = setup;
  await page.context().addInitScript(`Object.defineProperty(Notification, "permission", { get: () => "denied" });`);
  await page.reload();
  const blocked = await notifications(page);
  await blocked.getByText("Notifications are blocked for this site").waitFor();
  expect(await blocked.getByRole("button").count()).toBe(0);

  const phone = await link(
    browser,
    engine,
    {
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    },
    "/",
  );
  await phone.context().addInitScript("delete window.PushManager;");
  await phone.reload();
  const away = await notifications(phone);
  await away.getByText("Notifications on iPhone come with the slk app").waitFor();
  expect(await away.getByRole("button").count()).toBe(0);

  // Android's Chrome is a touch screen whose name has AppleWebKit too, and is no iPhone.
  const android = await link(
    browser,
    engine,
    {
      userAgent:
        "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36",
    },
    "/",
  );
  await android
    .context()
    .addInitScript(`delete window.PushManager; Object.defineProperty(navigator, "maxTouchPoints", { get: () => 5 });`);
  await android.reload();
  const other = await notifications(android);
  await other.getByText(/^(This browser has no notifications|Notifications need slk over HTTPS)$/).waitFor();
}, 20_000);

test("the page sets the app's badge to the number of threads that need the user, and clears it at none", async () => {
  await using setup = await setUp();
  const { service, engine, page, project } = setup;
  await page.context().addInitScript(fakes(service.subscription()));
  await page.reload();
  const badges = () => page.evaluate("window.badges") as Promise<number[]>;
  await until(badges, (list) => list.at(-1) === 0);
  const other = await engine.thread(project);
  await engine.ask(other, "Publish the covers", "Done.");
  await until(badges, (list) => list.at(-1) === 1);
  // A thread that waits counts too: two.
  const third = await engine.thread(project);
  engine.provider.script({ chunks: [], tool: { name: "bash", args: { command: "ls", description: "Lists." } } });
  await engine.sync.send(third.id, "List it");
  await until(badges, (list) => list.at(-1) === 2);
  await engine.sync.stopThread(third.id);
  await engine.sync.updateThread(other.id, { unread: false });
  await until(badges, (list) => list.at(-1) === 0);
}, 20_000);

test("the service worker shows a push as the host sent it, sets the badge, and a tap opens the thread", async () => {
  await using setup = await setUp();
  const { service, engine, page, project } = setup;
  const context = page.context();
  await context.addInitScript(fakes(service.subscription()));
  await page.reload();
  const section = await notifications(page);
  await section.getByRole("button", { name: "Turn on" }).click();
  await section.getByRole("button", { name: "Turn off" }).waitFor();
  await page.keyboard.press("Escape");

  // The host sends a push for another thread.
  const other = await engine.thread(project);
  await engine.ask(other, "Publish the covers", "Done.");
  const [push] = await service.until(1);

  // Chrome hands it to the worker as one it received, whose notifications and badge are recorded.
  const sw = await worker(context);
  await sw.evaluate(`
    self.badges = [];
    navigator.setAppBadge = async (count) => void self.badges.push(count);
    navigator.clearAppBadge = async () => void self.badges.push(0);
    self.shown = [];
    const show = self.registration.showNotification.bind(self.registration);
    self.registration.showNotification = (title, options) => (self.shown.push({ title, ...options }), show(title, options));
  `);
  const cdp = await context.newCDPSession(page);
  const registration = new Promise<string>((resolve) =>
    cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const found = registrations.find((one: { scopeURL: string }) => one.scopeURL === `${engine.url}/`);
      if (found) resolve(found.registrationId);
    }),
  );
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.deliverPushMessage", {
    origin: engine.url,
    registrationId: await registration,
    data: push!.text,
  });
  const shown = await until(
    () => sw.evaluate("self.shown") as Promise<unknown[]>,
    (list) => list.length > 0,
  );
  expect(shown).toEqual([
    {
      title: "Ridgeline · Publish the covers",
      body: "Finished",
      tag: `thread-${other.id}`,
      renotify: true,
      data: { navigate: `${engine.url}/thread/${other.id}` },
    },
  ]);
  expect(await sw.evaluate("self.badges")).toEqual([1]);

  // The tap: the page goes to the thread, without loading again.
  await page.evaluate("window.loaded = true");
  await sw.evaluate(`(async () => {
    const notification = { data: self.shown[0].data, close() {} };
    const event = new Event("notificationclick");
    let work;
    Object.assign(event, { notification, waitUntil: (promise) => (work = promise) });
    self.dispatchEvent(event);
    await work.catch(() => {});
  })()`);
  await page.waitForURL(`${engine.url}/thread/${other.id}`);
  expect(await page.evaluate("window.loaded")).toBe(true);
  await page.getByText("Done.").waitFor();
}, 20_000);

test("in the slk app the page gives the host the app's device token on every connection, and Settings say the notifications are the app's", async () => {
  await using first = await start();
  const early = "ab".repeat(32);
  const later = "cd".repeat(32);
  const devices = (engine: Engine) => {
    const file = join(engine.home, "apns-devices.json");
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { token: string; environment: string }[]) : [];
  };
  // Push starts with the `…` menu, which a frame has once there is a project.
  const thread = await first.thread(await first.project());
  const page = await link(browser, first, undefined, `/thread/${thread.id}`);
  // As the app's script at the document's start: it adds to what other parts of the app may have set.
  await page
    .context()
    .addInitScript(
      `window.slkAppState = { ...window.slkAppState, apnsToken: "${early}", apnsEnvironment: "sandbox" };`,
    );
  await page.reload();
  await until(
    () => devices(first),
    (list) => list.length === 1,
  );
  expect(devices(first)).toMatchObject([{ token: early, environment: "sandbox" }]);
  // A token the app gets later.
  await page.evaluate(`window.slkApp.apnsToken("${later}", "production")`);
  await until(
    () => devices(first),
    (list) => list.length === 2,
  );
  expect(devices(first)[1]).toMatchObject({ token: later, environment: "production" });
  const section = await notifications(page);
  await section.getByText("Notifications come from the slk app; manage them in iOS Settings").waitFor();
  expect(await section.getByRole("button").count()).toBe(0);

  // A host that lost the devices gets the newest token again when the page connects again.
  await first.stop({ keep: true });
  await first.provider.stop();
  rmSync(join(first.home, "apns-devices.json"));
  await using engine = await start({ folder: first.folder, port: first.port });
  await until(
    () => devices(engine),
    (list) => list.length === 1,
  );
  expect(devices(engine)).toMatchObject([{ token: later, environment: "production" }]);

  // The app's user agent alone says it too.
  const userAgent = `${String(await page.evaluate("navigator.userAgent"))} slkapp/0.1`;
  const named = await link(browser, engine, { userAgent }, `/thread/${thread.id}`);
  const away = await notifications(named);
  await away.getByText("Notifications come from the slk app; manage them in iOS Settings").waitFor();
}, 20_000);
