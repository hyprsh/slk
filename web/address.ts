// The address of the page, which says what the frame shows: `/thread/<id>` a thread, `/project/<id>/new` the start of
// a new thread in a project, `/settings`, `/projects/new` and `/project/<id>/settings` a page of the main column
// (web/pages.tsx), as `/project/<id>/issue/<number>` does, and anything else the start. It changes without loading the page anew.
import { createStore, type Store } from "./sync.ts";

const path = createStore(location.pathname);
/**
 * The thread that the address was reached from by ⌥J (web/navigation.tsx), kept with the address in the history: the
 * header offers the way back to it, which is Back.
 */
const from = createStore<string | undefined>(history.state?.jumpedFrom);
// Back and forward.
addEventListener("popstate", () => {
  path.set(location.pathname);
  from.set(history.state?.jumpedFrom);
});

export const address: Store<string> = path;
export const jumpedFrom: Store<string | undefined> = from;

/**
 * A prompt that the start of a new thread in `project` is to begin with (web/issues.ts), until the composer has taken
 * it. What was typed there stays after it, unless it is one of `others`, which nobody typed.
 */
export const begun = createStore<{ project: string; prompt: string; others: string[] } | undefined>(undefined);

/**
 * Goes to an address of this page, which may end in a part's anchor (`/settings#providers`), from the thread
 * `jumpedFrom` when ⌥J goes there. The history keeps that the address was reached from another of this page. Nothing
 * when the page is there already, at any of its parts.
 */
export function go(to: string, jumpedFrom?: string) {
  if (to === location.pathname || to === location.pathname + location.hash) return;
  history.pushState({ jumpedFrom, pushed: true }, "", to);
  path.set(location.pathname);
  from.set(jumpedFrom);
}

/**
 * Stays at an address of this page: what the start address shows may turn to another thread by itself, and what
 * names its thread does not.
 */
export function stay(at: string) {
  if (at === location.pathname) return;
  history.replaceState({ pushed: history.state?.pushed }, "", at);
  path.set(at);
}

/** Leaves a page for the address it was reached from, which is Back; for the start when it was loaded at its address. */
export function leave() {
  if (history.state?.pushed) history.back();
  else stay("/");
}
