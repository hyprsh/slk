// Light or dark: the system's appearance until the user switches, and from then on the choice, which is kept on the
// device. The class `dark` of the page says which it is. The page's own script (index.html) sets it before the first
// paint by the same rule, so this file only keeps it right afterwards.
import type { Store } from "./sync.ts";

const key = "slk-appearance";
const system = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();
/** What was chosen. A browser may refuse to keep it, and then it holds until the page is closed. */
let chosen: string | null = null;
try {
  chosen = localStorage.getItem(key);
} catch {
  // A browser that keeps nothing follows the system.
}

function apply() {
  const root = document.documentElement;
  root.classList.toggle("dark", chosen ? chosen === "dark" : system.matches);
  // The bars of the browser and of the system take the page's background.
  const background = getComputedStyle(root).getPropertyValue("--bg").trim();
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = background;
  for (const listener of listeners) listener();
}
// The system's appearance changed: it counts as long as nothing was chosen.
system.addEventListener("change", apply);
// It may have changed since the page's script looked.
apply();

export const appearance: Store<"light" | "dark"> & { toggle(): void } = {
  get: () => (document.documentElement.classList.contains("dark") ? "dark" : "light"),
  subscribe(listener) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** Switches to the other appearance, and keeps that choice. */
  toggle() {
    chosen = appearance.get() === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(key, chosen);
    } catch {
      // Not kept: the choice holds for this page.
    }
    apply();
  },
};
