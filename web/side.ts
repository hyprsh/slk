// How the frame is laid out for the window and the safe areas it has: the phone's frame,
// and the thread list as a pane beside the thread (wide open Duo / iPad). Decided from sizes and insets, never from
// the device's name, and before the first paint, so that no frame of another layout is drawn.
import { createStore } from "./sync.ts";

export type Layout = {
  /** Whether the frame is the phone's: narrow window, tall touch screen, keyboard-up touch screen, or beside the iOS app's rail. */
  phone: boolean;
  /** Whether the thread list is a pane beside the thread: the phone's frame with 760 px or more beside the insets (wide open Duo, not upright). */
  panes: boolean;
};

/** An invisible element of the window as wide as what lies between the insets. */
const content = document.createElement("div");
content.style.cssText =
  "position:fixed;top:0;height:0;visibility:hidden;pointer-events:none;" +
  "left:env(safe-area-inset-left);right:env(safe-area-inset-right)";
document.body.append(content);
// As the `phone` variant of web/styles.css.
const media = matchMedia("(width < 565px), (pointer: coarse) and (min-height: 600px)");
const coarse = matchMedia("(pointer: coarse)");
const root = document.documentElement;

/**
 * The iOS app (ios/): what it gives the page before the page's scripts run, and what it calls.
 * Other parts add theirs to the same objects.
 */
type App = {
  slkAppState?: { rail?: Side; keyboard?: boolean; typeScale?: number };
  slkApp?: Record<string, unknown>;
};
/** Where the app's native rail is: in the Duo's status column, or in the band of the clock when it is held upright. */
type Side = "left" | "right" | "top" | null;
export const app = window as Window & App;
if (app.slkAppState?.rail) root.dataset.rail = app.slkAppState.rail;
if (app.slkAppState?.keyboard) root.dataset.kbd = "";
/** Applies iOS Dynamic Type scale factor (clamped to keep layouts intact). */
function typeScale(scale: number) {
  if (!Number.isFinite(scale) || scale <= 0) return;
  const clamped = Math.min(1.35, Math.max(0.88, scale));
  root.style.setProperty("--type-scale", String(clamped));
}
if (typeof app.slkAppState?.typeScale === "number") typeScale(app.slkAppState.typeScale);

function measure(): Layout {
  // Keeping upright Duo in the phone frame while the on-screen keyboard shrinks innerHeight (#62):
  // outerHeight stays >= 600 on iOS / Android, and the iOS app also sets `data-kbd`.
  const phone =
    media.matches ||
    root.hasAttribute("data-rail") ||
    root.hasAttribute("data-kbd") ||
    (coarse.matches && outerHeight >= 600);
  // Apple Duo HIG: split view only at regular wide widths (>= 760 px between insets), keeping upright Duo (669 px) single-column.
  return { phone, panes: phone && content.getBoundingClientRect().width >= 760 };
}

export const layout = createStore(measure());
/** Where the native iOS Duo rail sits, or null when absent. */
export const railSideStore = createStore<Side>(app.slkAppState?.rail ?? null);
/** Whether the thread list is shown where it is a pane: Threads and the logo hide it and show it again. */
export const pane = createStore(true);
/**
 * Whether the side panel / Changes view is open (web/changes.tsx): beside the thread on desktop and wide open Duo,
 * or a pushed page on compact phone / Duo closed / upright Duo.
 */
export const panel = createStore(false);
/** Live page/thread context read by the native Duo rail bridge (web/rail.ts). */
export const railContext = createStore<{
  hasThread: boolean;
  hasDiffs: boolean;
  page: boolean;
  homeId: string | undefined;
}>({ hasThread: false, hasDiffs: false, page: false, homeId: undefined });

/** Opens or closes Changes, coordinating with the Hub pane in wide two-pane mode so both sides breathe across the fold. */
export function setPanel(open: boolean) {
  if (open && layout.get().panes) pane.set(false);
  panel.set(open);
}

/** Shows or hides the Hub pane in wide two-pane mode, closing Changes when bringing the Hub back. */
export function setPane(open: boolean) {
  if (open && layout.get().panes && panel.get()) panel.set(false);
  pane.set(open);
}

/** The page's root reflects `phone` and `panes` for the style sheet. */
function apply({ phone, panes }: Layout) {
  root.toggleAttribute("data-phone", phone);
  root.toggleAttribute("data-panes", panes);
}
// The insets change without the window when a device is turned, and iOS gives them about 350 ms after the window:
// the probe says when the width between them changes, after layout and before the frame is painted.
function update() {
  const next = measure();
  const now = layout.get();
  if (next.phone === now.phone && next.panes === now.panes) return;
  // Unfolding into wide two-pane mode while Changes is open: collapse the Hub pane so both panes breathe across the fold.
  if (next.panes && !now.panes && panel.get()) pane.set(false);
  apply(next);
  layout.set(next);
}
/**
 * Where the app's native rail is (#57, #69, #73), or none: the page hides its own
 * header buttons beside it (the `rail` variant of web/styles.css), and the frame stays the phone's.
 */
function railSide(side: Side) {
  if (side) root.dataset.rail = side;
  else delete root.dataset.rail;
  railSideStore.set(side);
  update();
}
/** Told by the iOS app when the on-screen keyboard rises or lowers (#62). */
function keyboard(up: boolean) {
  root.toggleAttribute("data-kbd", up);
  update();
}
const bridge = (app.slkApp ??= {});
bridge.railSide = railSide;
bridge.keyboard = keyboard;
bridge.typeScale = typeScale;
apply(layout.get());
new ResizeObserver(update).observe(content);
media.addEventListener("change", update);
coarse.addEventListener("change", update);
