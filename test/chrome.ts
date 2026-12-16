// What the tests in the installed Google Chrome share: whether they run, the sizes of a window, a page that is signed
// in, and what they ask of a page. What runs in a page is given as a text: the tests are checked without the types of
// a page.
import { test as always, expect } from "bun:test";
import { type Browser, type BrowserContextOptions, chromium, type Locator, type Page } from "playwright-core";
import { until } from "./host.ts";

/**
 * The tests in Chrome run where SLK_CHROME is set, and are skipped anywhere else. `bun run test:aot` sets it: they run
 * once, against dist/slk, the executable that ships. By hand, from source:
 * `SLK_CHROME=1 bun run test:source`.
 */
const chrome = Boolean(process.env.SLK_CHROME);
/** `test` of `bun:test` for a test that needs Chrome. */
export const test = chrome ? always : always.skip;
/** Chrome, for the tests of a file. Nothing where they are skipped. */
export const launch = async (): Promise<Browser> => {
  if (!chrome) return undefined as unknown as Browser;
  // Headless macOS CI runners have no display (CVDisplayLink fails) and Chrome can occasionally stall on startup.
  const options = {
    channel: "chrome" as const,
    ...(process.env.CI ? { args: ["--disable-gpu"], timeout: 15_000 } : {}),
  };
  try {
    return await chromium.launch(options);
  } catch (error) {
    if (!process.env.CI) throw error;
    return await chromium.launch(options);
  }
};

export const desktop = { width: 1280, height: 800 };
export const phone = { width: 390, height: 844 };
/** The foldable iPhone, closed and open, upright and turned. */
export const duoClosed = { width: 466, height: 678 };
export const duoOpen = { width: 951, height: 669 };

/** A page in a browser of its own: nothing is signed in, and nothing is chosen. */
export const newPage = async (browser: Browser, options: BrowserContextOptions = {}) =>
  (await browser.newContext({ viewport: desktop, ...options })).newPage();

/** A page that the link has signed in at `at.url`, at the start or at `path`. */
export async function signedIn(
  browser: Browser,
  at: { url: string; token: string },
  options?: BrowserContextOptions,
  path = "/",
) {
  const page = await newPage(browser, options);
  await page.goto(`${at.url}${path}#token=${at.token}`);
  return page;
}

/**
 * What a function with the body `body` returns in the page for the element as `element`, or with `all` for all the
 * elements of the locator as `elements`. A body, because a locator does not take a function as a text.
 */
export const inPage = <T>(element: Locator, body: string, all = false): Promise<T> =>
  all
    ? // eslint-disable-next-line @typescript-eslint/no-implied-eval
      element.evaluateAll(new Function("elements", body) as () => T)
    : // eslint-disable-next-line @typescript-eslint/no-implied-eval
      element.evaluate(new Function("element", body) as () => T);

/**
 * The text of an element of a reply as the page draws it, `innerText`, once it is drawn. A reply is drawn only near
 * the view (`content-visibility: auto`), which Chrome finds out in the next frame after the reply is added: until then
 * `innerText` leaves out what is in it, though Playwright already counts it as visible. A reply that is there when the
 * thread is first shown, as after a reload, can be read before that frame.
 */
export const drawnText = (element: Locator) =>
  until(
    () =>
      inPage<string | null>(
        element,
        "return element.checkVisibility({ contentVisibilityAuto: true }) ? element.innerText : null",
      ),
    (text) => text !== null,
  ) as Promise<string>;

/** Waits until the keyboard is at the element. */
export const focused = (element: Locator) => element.and(element.page().locator(":focus")).waitFor();

/**
 * Expects that nothing of the page is wider than its window. What is inside an element of `scrolling` is left out: it
 * scrolls there, in a box of its own.
 */
export async function fits(page: Page, scrolling = "") {
  const { wide, width, outside } = (await page.evaluate(`({
    wide: document.documentElement.scrollWidth,
    width: innerWidth,
    // What is drawn, and where: an element may reach out of a parent that hides what does.
    outside: [...document.querySelectorAll("body *")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        if (${JSON.stringify(scrolling)} && element.parentElement.closest(${JSON.stringify(scrolling)})) return false;
        return box.width > 0 && (box.left < -0.5 || box.right > innerWidth + 0.5) && element.checkVisibility();
      })
      .map((element) => element.tagName + " " + element.textContent.slice(0, 30)),
  })`)) as { wide: number; width: number; outside: string[] };
  expect(wide).toBeLessThanOrEqual(width);
  expect(outside).toEqual([]);
}
