// What of the navigation is open (web/navigation.tsx, web/workspace.tsx, web/finder.tsx), and where it goes. Part of the
// menus' script.
import { useState, useSyncExternalStore } from "react";
import type { Project, Thread } from "../host/contract.ts";
import { address, go } from "./address.ts";
import { layout, pane, setPane, setPanel } from "./side.ts";
import { createStore } from "./sync.ts";
import { nextWaiting } from "./threads.ts";

/**
 * What is open: the logo's menu / mobile Hub (with its search, or not, and at the issues of a project by its id, or
 * where it was), the switcher, the palette, a dialog, or a controlled menu (`…` or `Your prompts`). One at a time.
 */
export type Surface =
  | { kind: "menu"; search: boolean; issues?: string }
  | { kind: "switcher" }
  | { kind: "palette" }
  | { kind: "rename"; thread: Thread }
  | { kind: "delete-project"; project: Project }
  | { kind: "more" }
  | { kind: "prompts" };

export const surface = createStore<Surface | null>(null);
/** The project whose issue's page is shown, by its id: the list that the issue is of is the way back from it. */
export const issueOf = () => /^\/project\/([^/]+)\/issue\//.exec(address.get())?.[1];
/** Whether the pane of threads is to take the keyboard into its search (web/phone.tsx), once it is there. */
export const paneSearch = createStore(false);
/** The project whose issues the pane is to list, until it does. */
export const paneIssues = createStore<string | undefined>(undefined);
/**
 * Opens one of them, and closes the one that was open. Where the threads are a pane beside the thread (web/side.ts),
 * the logo's menu is that pane: it is shown with the keyboard in its search or at a project's issues, or else hidden or
 * shown again. From an issue's page, the logo's menu is the list that the issue is of, as the pane is when it is shown.
 */
export function show(next: Surface) {
  if (next.kind !== "menu") return surface.set(next);
  if (!layout.get().panes)
    return surface.set({ ...next, issues: next.issues ?? (next.search ? undefined : issueOf()) });
  surface.set(null);
  setPane(next.search || next.issues !== undefined || !pane.get());
  paneSearch.set(next.search);
  paneIssues.set(next.issues);
}
export const hide = () => surface.set(null);
/**
 * Closes what was opened, when it is still what is open: an answer of the host that arrives after it was closed, and
 * something else opened, closes nothing. Whether it was.
 */
export function closeIf(opened: Surface) {
  if (surface.get() !== opened) return false;
  hide();
  return true;
}
export const useSurface = () => useSyncExternalStore(surface.subscribe, surface.get);

/** Whether the frame is the phone's (web/side.ts). */
export const useNarrow = () => useSyncExternalStore(layout.subscribe, () => layout.get().phone);

/** Whether the keys are the Mac's: ⌘ there, Ctrl elsewhere. */
export const mac = /Mac|iPhone|iPad/.test(navigator.platform);
/** How a key with the command key is written, as the design writes it: "⌘ ⇧ O", "Ctrl ⇧ O". */
export const withCommand = (keys: string) => `${mac ? "⌘" : "Ctrl"} ${keys}`;

const touch = matchMedia("(pointer: coarse)");
/** The composer's field, where the keyboard goes after a thread was chosen. Not on a touch device, where that would bring up the on-screen keyboard. */
export const composerField = () =>
  touch.matches ? undefined : (document.querySelector<HTMLElement>('[role="textbox"][contenteditable]') ?? undefined);

/** Goes to a thread, closing any open menu or compact Changes view. */
export function openThread(id: string) {
  hide();
  if (layout.get().phone && !layout.get().panes) setPanel(false);
  go(`/thread/${id}`);
}

/** Goes to a page of the main column (web/pages.tsx): `/settings`, `/projects/new`, `/project/<id>/settings` or an issue's. */
export function openPage(to: string) {
  hide();
  if (layout.get().phone) setPanel(false);
  go(to);
}

/** Starts a new thread in a project, with the keyboard in the composer's field. */
export function newThread(project: string) {
  hide();
  if (layout.get().phone) setPanel(false);
  go(`/project/${project}/new`);
  requestAnimationFrame(() => composerField()?.focus());
}

/**
 * Goes to the next thread that needs its user (⌥J), and has the header offer the way back to the one it came from.
 * Nothing when no other thread needs its user.
 */
export function jumpToNext(threads: readonly Thread[], from: string | undefined) {
  const next = nextWaiting(threads, from);
  if (!next) return;
  hide();
  go(`/thread/${next.id}`, from);
}

/**
 * How many times something was opened: a key for what it shows, which begins anew each time. A popup that is opened
 * again while it still closes is the same element, and would keep what was typed into it.
 */
export function useOpenings(open: boolean) {
  const [state, setState] = useState({ open, count: open ? 1 : 0 });
  if (state.open === open) return state.count;
  const next = { open, count: state.count + (open ? 1 : 0) };
  setState(next);
  return next.count;
}
