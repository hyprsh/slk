// Light or dark: the system's appearance, or the one the user chose for good, which is kept on the device until
// Settings give the page back to the system. The class `dark` of the page says which it is. The page's own script
// (index.html) sets it before the first paint by the same rule, so this file only keeps it right afterwards.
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

export type Choice = "system" | "light" | "dark";

export const appearance: Store<"light" | "dark"> & {
  choice(): Choice;
  choose(choice: Choice): void;
  toggle(): void;
} = {
  get: () => (document.documentElement.classList.contains("dark") ? "dark" : "light"),
  subscribe(listener) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  choice: () => (chosen as Choice | null) ?? "system",
  /** Keeps an appearance, or follows the system's from now on. */
  choose(choice) {
    chosen = choice === "system" ? null : choice;
    try {
      if (chosen) localStorage.setItem(key, chosen);
      else localStorage.removeItem(key);
    } catch {
      // Not kept: the choice holds for this page.
    }
    apply();
  },
  /** Switches to the other appearance, and keeps that choice. */
  toggle: () => appearance.choose(appearance.get() === "dark" ? "light" : "dark"),
};
