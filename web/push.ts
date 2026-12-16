// Push on this device: the service worker, which also keeps the app, the
// subscription that the host sends to, and what the menu's entry turns on and off. Each device turns push on for
// itself. In the slk app on iOS, the app's device token for APNs instead (docs/architecture.md). Part of the menus' script, which is
// loaded after the first paint, and starts it.
import type { ApnsDevice } from "../host/contract.ts";
import { inbox } from "../host/inbox.ts";
import { go } from "./address.ts";
import type { Sync } from "./sync.ts";

/** What the menu's entry says: push is on or off here, or why it is not there. */
export type PushState = { on: boolean } | { unavailable: string };

const blocked = "Notifications are blocked for this site";

/**
 * The slk app on iOS (ios/, docs/architecture.md): what it gives the page before the page's scripts run, and what it
 * calls. Other parts of the page add theirs to the same objects (web/side.ts).
 */
const app = window as Window & {
  slkAppState?: { apnsToken?: string; apnsEnvironment?: ApnsDevice["environment"] };
  slkApp?: Record<string, unknown>;
};
/** Whether the page runs in the slk app, whose notifications are its own: APNs, not web push. */
const inApp = () => app.slkAppState !== undefined || navigator.userAgent.includes(" slkapp/");

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** The kind of device, for the host's list of subscriptions: browsers say no more of it. */
const device = () => {
  const kind = /iPhone|iPad|Android|Macintosh|Windows|Linux/.exec(navigator.userAgent)?.[0] ?? "";
  return kind === "Macintosh" ? "Mac" : kind;
};

/** Gives the host the subscription. With the origin of this page, which a notification opens a thread at. */
function post(sync: Sync, subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  return sync.subscribePush({
    endpoint: endpoint!,
    p256dh: keys!.p256dh!,
    auth: keys!.auth!,
    origin: location.origin,
    device: device(),
  });
}

let started: Sync | undefined;
/**
 * Gives the host the slk app's device token whenever the page connects, as the app gave it before the page's scripts
 * ran (`slkAppState`) or gives it later (`slkApp.apnsToken`).
 */
function apns(sync: Sync) {
  const given = app.slkAppState;
  let device: ApnsDevice | undefined =
    given?.apnsToken && given.apnsEnvironment
      ? { token: given.apnsToken, environment: given.apnsEnvironment }
      : undefined;
  const post = () => {
    if (device && sync.status.get() === "connected") {
      sync.subscribeApns(device).catch((error) => console.error("slk:", error));
    }
  };
  (app.slkApp ??= {}).apnsToken = (token: string, environment: ApnsDevice["environment"]) => {
    device = { token, environment };
    post();
  };
  sync.status.subscribe(post);
  post();
}

/**
 * Sets the app's badge to the number of threads that need the user whenever it changes, and clears it at none,
 * where the browser has a badge: a push sets it while the app is closed. Registers the service worker, and opens what
 * a tap on a notification asks for. When push is on, the host is given the subscription again: it may have removed
 * it.
 */
export async function start(sync: Sync) {
  if (started === sync) return;
  started = sync;
  apns(sync);
  let badge = -1;
  const count = () => {
    const { needsYou, unread } = inbox(sync.threads.get());
    if (needsYou + unread === badge || !("setAppBadge" in navigator)) return;
    badge = needsYou + unread;
    (badge > 0 ? navigator.setAppBadge(badge) : navigator.clearAppBadge()).catch(() => {});
  };
  count();
  sync.threads.subscribe(count);
  // A push may have set it while the page was away.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    badge = -1;
    count();
  });
  // The worker keeps the app for a start without the host (web/sw.ts), also where there is no push, as in a tab of
  // Safari on an iPhone.
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", ({ data }) => {
    const path = (data as { open?: unknown } | null)?.open;
    if (typeof path === "string" && path.startsWith("/")) go(path);
  });
  const registration = await navigator.serviceWorker.register("/sw.js");
  // What this page loaded before the worker was in charge of it, which the worker then keeps.
  void navigator.serviceWorker.ready.then((ready) =>
    ready.active?.postMessage({ keep: performance.getEntriesByType("resource").map((entry) => entry.name) }),
  );
  if (!supported() || Notification.permission !== "granted") return;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) await post(sync, subscription);
}

/** Whether push is on here, off, or not there, and why. */
export async function pushState(): Promise<PushState> {
  if (inApp()) return { unavailable: "Notifications come from the slk app; manage them in iOS Settings" };
  if (!supported()) {
    // iOS's notifications are the native app's. An iPad says it is a Mac, with a touch screen.
    const apple = /iPhone|iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
    if (apple && /AppleWebKit/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)) {
      return { unavailable: "Notifications on iPhone come with the slk app" };
    }
    return { unavailable: isSecureContext ? "This browser has no notifications" : "Notifications need slk over HTTPS" };
  }
  if (Notification.permission === "denied") return { unavailable: blocked };
  const registration = await navigator.serviceWorker.getRegistration("/");
  return { on: Boolean(await registration?.pushManager.getSubscription()) };
}

/**
 * Turns push on: asks for the permission, which iOS does only in answer to a tap, subscribes with the host's `key`,
 * which is there before the tap, and gives the host the subscription.
 */
export async function turnOn(sync: Sync, key: string) {
  const permission = await Notification.requestPermission();
  if (permission === "denied") throw new Error(blocked);
  if (permission !== "granted") throw new Error("Notifications were not allowed");
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)),
  });
  // A subscription the host did not get is undone, so that the entry does not say push is on.
  await post(sync, subscription).catch(async (error) => {
    await subscription.unsubscribe();
    throw error;
  });
}

/** Turns push off: the host forgets the subscription, and then the browser. */
export async function turnOff(sync: Sync) {
  const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (!subscription) return;
  await sync.unsubscribePush(subscription.endpoint);
  await subscription.unsubscribe();
}
