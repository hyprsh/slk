// The app without the host, in the installed Google Chrome, against the host as it is built: what the service worker
// keeps (web/sw.ts), what the device keeps of the host's state (web/kept.ts), and "Update available". Without the host
// is the host stopped: the page's requests are refused, as on a phone whose Mac is away.
import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { inPage, launch, signedIn as link, phone, test } from "./chrome.ts";
import { start } from "./engine.ts";
import { until } from "./host.ts";
import { png } from "./png.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(() => browser?.close());
// Every page has a browser of its own, with a worker and a database of its own.
afterEach(() => Promise.all((browser?.contexts() ?? []).map((context) => context.close())));

type Engine = Awaited<ReturnType<typeof start>>;
/** A project "Ridgeline" with a thread that has a prompt and its reply. */
async function threadOf(engine: Engine) {
  const thread = await engine.thread(await engine.project("Ridgeline"));
  await engine.ask(thread, "First prompt", "The first reply.");
  return thread;
}

const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
const text = (page: Page) => inPage<string>(field(page), "return element.textContent");
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true });

/** What the worker keeps: the paths of every cache, by its name. */
const cached = (page: Page) =>
  page.evaluate(`(async () => {
    const all = {};
    for (const name of await caches.keys())
      all[name] = (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname).sort();
    return all;
  })()`) as Promise<Record<string, string[]>>;
/** The paths of the client's files that the page loaded. */
const loaded = (page: Page) =>
  page.evaluate(`[...new Set(performance.getEntriesByType("resource").map((entry) => new URL(entry.name))
    .filter((url) => url.origin === location.origin && url.pathname.startsWith("/assets/"))
    .map((url) => url.pathname))].sort()`) as Promise<string[]>;
/** What the device keeps in IndexedDB under `key`. */
const keptValue = (page: Page, key: string) =>
  page.evaluate(`new Promise((resolve, reject) => {
    const request = indexedDB.open("slk");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const value = request.result.transaction("kept").objectStore("kept").get(${JSON.stringify(key)});
      value.onsuccess = () => {
        request.result.close();
        resolve(value.result);
      };
    };
  })`) as Promise<unknown>;
/** The keys of what the device keeps in IndexedDB, and `null` when it has no database. */
const kept = (page: Page) =>
  page.evaluate(`(async () => {
    if (!(await indexedDB.databases()).some((database) => database.name === "slk")) return null;
    return await new Promise((resolve, reject) => {
      const request = indexedDB.open("slk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const keys = database.transaction("kept").objectStore("kept").getAllKeys();
        keys.onsuccess = () => {
          database.close();
          resolve(keys.result.sort());
        };
      };
    });
  })()`) as Promise<string[] | null>;

/**
 * Waits until the worker keeps the page and every file the page loaded, and the device the lists and the thread's
 * view: what a start without the host needs.
 */
async function keptAll(page: Page, thread: string) {
  await page.evaluate("navigator.serviceWorker.ready");
  await until(
    async () => [await cached(page), await loaded(page)] as const,
    ([caches, files]) => {
      const paths = Object.values(caches).flat();
      return paths.includes("/") && files.every((file) => paths.includes(file));
    },
  );
  await until(
    () => kept(page),
    (keys) => keys !== null && keys.includes("lists") && keys.includes(`thread:${thread}`),
  );
}

test("a page opens without the host after one visit, with the lists and the thread it showed, and cannot send", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  // A picture that the model read: a view carries it as base64.
  writeFileSync(join(engine.projects()[0]!.folder, "photo.png"), png(64, 64, true));
  engine.provider.script({ chunks: [], tool: { name: "read", args: { path: "photo.png" } } });
  await engine.ask(thread, "Look at the photo", "A small picture.");
  const first = await link(browser, engine, undefined, `/thread/${thread.id}`);
  await first.getByText("A small picture.").waitFor();
  await keptAll(first, thread.id);
  // The device keeps the view's text, and the picture without its data.
  const view = JSON.parse((await keptValue(first, `thread:${thread.id}`)) as string);
  const blocks = view.items.flatMap((item: { entry?: { kind: string; model?: { content: object[] }[] } }) =>
    item.entry?.kind === "pi.tool-result" ? item.entry.model![0]!.content : [],
  );
  expect(blocks).toContainEqual({ type: "image", data: "", mimeType: "image/png" });
  expect(JSON.stringify(view)).toContain("A small picture.");
  // One cache, of the page's build, with the page and the client's files alone: nothing of `/api/`.
  const caches = await cached(first);
  expect(Object.keys(caches)).toEqual([`slk-${engine.build}`]);
  expect(caches[`slk-${engine.build}`]!.every((path) => path === "/" || path.startsWith("/assets/"))).toBe(true);

  await engine.stop({ keep: true });
  for (const size of [undefined, phone]) {
    const page = await first.context().newPage();
    if (size) await page.setViewportSize(size);
    await page.goto(`${engine.url}/thread/${thread.id}`);
    await page.getByText("The first reply.").waitFor();
    await page.getByText("A small picture.").waitFor();
    await page.getByRole("heading", { name: "First prompt" }).first().waitFor();
    expect(await page.getByText("Ridgeline").count()).toBeGreaterThan(0);
    await page.getByRole("status").getByText("Reconnecting…").waitFor();
    // The models are kept too: the composer does not say that there is none.
    await page.getByRole("button", { name: "Choose model" }).waitFor();
    expect(await page.getByText("No model is connected.").count()).toBe(0);
    // Read-only: what is typed stays a draft, which the next page has too.
    expect(await send(page).isDisabled()).toBe(true);
    if (!size) {
      await field(page).click();
      await page.keyboard.type("Later");
      await page.keyboard.press("Enter");
      expect(await send(page).isDisabled()).toBe(true);
      expect(await text(page)).toBe("Later");
      await page.close();
      continue;
    }
    expect(await text(page)).toBe("Later");
    // The host is back: the page is connected, and shows what the host has.
    await using again = await start({ folder: engine.folder, port: engine.port });
    await page.getByRole("status").getByText("Reconnecting…").waitFor({ state: "detached" });
    await again.ask(thread, "Second prompt", "The second reply.");
    await page.getByText("The second reply.").waitFor();
    expect(await text(page)).toBe("Later");
  }
  expect(engine.requests()).toHaveLength(3);
}, 30_000);

test("a new build drops what the worker kept of the old one", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const page = await link(browser, engine, undefined, `/thread/${thread.id}`);
  await keptAll(page, thread.id);
  // The cache of a build before this one, as the worker made it.
  await page.evaluate(`(async () => {
    const old = await caches.open("slk-0000000000000000");
    await old.put("/", new Response('<meta name="slk-build" content="0000000000000000" />'));
    await old.put("/assets/main-00000000.js", new Response(""));
  })()`);
  await page.reload();
  await page.getByText("The first reply.").waitFor();
  await until(
    () => cached(page),
    (caches) => Object.keys(caches).length === 1,
  );
  expect(Object.keys(await cached(page))).toEqual([`slk-${engine.build}`]);
});

test("a page of an earlier build offers the update, does not load it by itself, and keeps the draft through it", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const page = await link(browser, engine, undefined, `/thread/${thread.id}`);
  await keptAll(page, thread.id);
  // From now on the page names another build, as a page the worker kept before the host was updated.
  await page.addInitScript(`new MutationObserver(() => {
    const build = document.querySelector('meta[name="slk-build"]');
    if (build) build.content = "0000000000000000";
  }).observe(document, { childList: true, subtree: true });`);
  let loads = 0;
  page.on("load", () => loads++);
  await page.reload();
  // What the device kept is shown, with the offer in the composer's row.
  await page.getByText("The first reply.").waitFor();
  const reload = page.getByRole("status").getByRole("button", { name: "Reload" });
  await reload.waitFor();
  expect(
    await page
      .getByRole("status")
      .filter({ has: page.getByRole("button", { name: "Reload" }) })
      .textContent(),
  ).toBe("Update available · Reload");
  await field(page).click();
  await page.keyboard.type("Half a thought");
  expect(await send(page).isDisabled()).toBe(true);
  await page.waitForTimeout(500);
  expect(loads).toBe(1);

  await reload.click();
  await until(
    () => loads,
    (count) => count === 2,
  );
  await page.getByText("The first reply.").waitFor();
  await reload.waitFor();
  expect(await text(page)).toBe("Half a thought");
  expect(engine.requests()).toHaveLength(1);
}, 20_000);

test("a page that is signed out deletes what the device kept", async () => {
  await using engine = await start();
  const thread = await threadOf(engine);
  const page = await link(browser, engine, undefined, `/thread/${thread.id}`);
  await keptAll(page, thread.id);
  await engine.stop({ keep: true });
  // A new token: the browser's is no longer the host's.
  rmSync(join(engine.home, "token"));
  await using _again = await start({ folder: engine.folder, port: engine.port });
  await page.getByRole("heading", { name: "Sign in to slk" }).waitFor();
  await until(
    () => kept(page),
    (keys) => keys === null,
  );
}, 20_000);
