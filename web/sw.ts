// The service worker, at /sw.js (scripts/build.ts), which the page registers (web/push.ts). It keeps the app, so that
// it opens without the host, and shows push. A push is the declarative form, which iOS
// shows and opens by itself, without this worker; a browser that hands the push to the worker instead, as Chrome does,
// gets the same notification here, and the same badge. Without imports, so that the build makes it one plain script.

/** A push as the host sends it (host/push.ts). */
type Push = {
  notification: { title: string; body: string; navigate: string; tag: string; renotify: boolean };
  app_badge: number;
};
/** An event a worker can be kept alive for. */
type Extendable = { waitUntil(work: Promise<unknown>): void };
type Client = { url: string; postMessage(message: unknown): void; focus(): Promise<unknown> };
type Fetch = Extendable & { request: Request; respondWith(response: Promise<Response>): void };
/** What of the worker's global this worker uses, whose types are not the page's. */
type Scope = {
  registration: ServiceWorkerRegistration;
  clients: {
    claim(): Promise<void>;
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<readonly Client[]>;
    openWindow(url: string): Promise<unknown>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install", listener: () => void): void;
  addEventListener(type: "activate", listener: (event: Extendable) => void): void;
  addEventListener(type: "fetch", listener: (event: Fetch) => void): void;
  addEventListener(type: "message", listener: (event: Extendable & { data: { keep?: string[] } | null }) => void): void;
  addEventListener(type: "push", listener: (event: Extendable & { data: { json(): Push } | null }) => void): void;
  addEventListener(
    type: "notificationclick",
    listener: (event: Extendable & { notification: { data: { navigate?: string } | null; close(): void } }) => void,
  ): void;
};
const worker = self as unknown as Scope;

// A new worker takes over at once: it holds nothing that an older one could need.
worker.addEventListener("install", () => void worker.skipWaiting());
worker.addEventListener("activate", (event) => event.waitUntil(worker.clients.claim()));

// What is kept: the page, which is the same for every address of the app, and the files of `/assets/`, whose names
// change with their content. In a cache named after the page's build, and only the newest page's cache is kept: a new
// build drops the old one. Nothing under `/api/` is kept, which is everything that needs the token: the client's
// files hold no secrets. What the device keeps of the host's state is web/kept.ts's.
const any = { ignoreVary: true };
/** Keeping the newest page, which a file waits for: it goes into that page's cache. */
let keeping: Promise<unknown> = Promise.resolve();

/** Keeps a page the host sent, in the cache of its build, and drops the cache of any other build. */
async function keepPage(page: Response) {
  const build = /<meta name="slk-build" content="([^"]+)"/.exec(await page.clone().text())?.[1];
  if (!build) return;
  await (await caches.open(`slk-${build}`)).put("/", page);
  for (const name of await caches.keys())
    if (name.startsWith("slk-") && name !== `slk-${build}`) await caches.delete(name);
}

/** Keeps a file of `/assets/` in the cache of the newest page. */
async function keepFile(url: string, file: Response) {
  await keeping;
  const name = (await caches.keys()).findLast((name) => name.startsWith("slk-"));
  if (name) await (await caches.open(name)).put(url, file);
}

worker.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    // From the host when it answers, else the page that was kept: at once without a network, after 3 s when the host
    // does not answer at all, as a Mac that sleeps behind the tailnet, and in place of an error, as Tailscale's 502
    // while slk is not running. Only a page that is shown is kept: one that came too late would replace the cache of
    // the build that is shown by that of a build whose files nothing has loaded.
    const sent = fetch(request);
    const late = new Promise<undefined>((resolve) => setTimeout(resolve, 3000));
    event.respondWith(
      (async () => {
        const kept = await caches.match("/", any).catch(() => undefined);
        const page = kept ? await Promise.race([sent, late]).catch(() => undefined) : await sent;
        if (kept && !page?.ok) return kept;
        if (page!.ok) {
          keeping = keepPage(page!.clone()).catch(() => {});
          event.waitUntil(keeping);
        }
        return page!;
      })(),
    );
  } else if (url.pathname.startsWith("/assets/")) {
    // After the newest page is kept: a file of the build before it that is also this build's is then fetched again
    // into this build's cache, and not taken from a cache that is about to be dropped.
    event.respondWith(
      keeping
        .then(() => caches.match(request, any).catch(() => undefined))
        .then(
          (kept) =>
            kept ??
            fetch(request).then((file) => {
              if (file.ok) event.waitUntil(keepFile(request.url, file.clone()));
              return file;
            }),
        ),
    );
  }
});

// The page names the files it loaded before this worker was in charge of it, as on its first visit, so that the next
// start without a network finds them. With the page, which was not asked for through this worker then either.
worker.addEventListener("message", (event) => {
  const files = event.data?.keep;
  if (!files) return;
  event.waitUntil(
    (async () => {
      if (!(await caches.match("/", any))) {
        const page = await fetch("/");
        if (page.ok && !page.redirected) await (keeping = keepPage(page));
      }
      for (const url of files) {
        if (new URL(url).origin !== location.origin || !new URL(url).pathname.startsWith("/assets/")) continue;
        if (await caches.match(url, any)) continue;
        const file = await fetch(url).catch(() => undefined);
        if (file?.ok) await keepFile(url, file);
      }
    })().catch(() => {}),
  );
});

worker.addEventListener("push", (event) => {
  const { notification, app_badge: badge } = event.data!.json();
  const { title, navigate, ...options } = notification;
  // Where the browser has no badge, nothing. A badge that is refused leaves the notification to be shown.
  const badged =
    "setAppBadge" in navigator
      ? (badge > 0 ? navigator.setAppBadge(badge) : navigator.clearAppBadge()).catch(() => {})
      : undefined;
  event.waitUntil(
    Promise.all([badged, worker.registration.showNotification(title, { ...options, data: { navigate } })]),
  );
});

// A tap opens the thread: in a window of the app, which goes to it without loading the page again, or a new one.
worker.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.navigate ?? "/", location.origin);
  const path = url.origin === location.origin ? url.pathname : "/";
  event.waitUntil(
    (async () => {
      const windows = await worker.clients.matchAll({ type: "window", includeUncontrolled: true });
      const client = windows.find((one) => new URL(one.url).pathname === path) ?? windows[0];
      if (!client) return worker.clients.openWindow(path);
      client.postMessage({ open: path });
      return client.focus();
    })(),
  );
});
