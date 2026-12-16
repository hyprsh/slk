// The lists of threads that the navigation shows (web/workspace.tsx, web/finder.tsx): the inbox's groups by the one
// rule of host/inbox.ts, what a search finds, how long ago a thread was active, and why one needs its user. Without
// React, so that the tests run it as it is.
import type { Thread } from "../host/contract.ts";
import { needs } from "../host/inbox.ts";

/** A group of the inbox: the threads that need their user, those with a reply that was not read, and the rest. */
export type Group = { name: "Needs you" | "Unread" | "Recent"; rows: Thread[] };

/**
 * The inbox, grouped as the header counts it: a thread by what it needs most. Needs you has a thread that waits or
 * failed wherever it is, the archive too, as the header's count has it; Unread and Recent are the threads that are not
 * archived. Each keeps the order of the lists, pinned first. `leave` is a thread left out, the one that is open.
 */
export function inboxGroups(threads: readonly Thread[], leave?: string): Group[] {
  const groups: Group[] = [
    { name: "Needs you", rows: [] },
    { name: "Unread", rows: [] },
    { name: "Recent", rows: [] },
  ];
  for (const thread of threads) {
    if (thread.id === leave) continue;
    const [first] = needs(thread);
    if (first === "unread") groups[1]!.rows.push(thread);
    else if (first !== undefined) groups[0]!.rows.push(thread);
    else if (!thread.archived) groups[2]!.rows.push(thread);
  }
  return groups;
}

/**
 * The thread that ⌥J goes to: the next one that needs its user after `current` in the inbox's order, from the first
 * again after the last. Nothing when no other thread needs its user.
 */
export function nextWaiting(threads: readonly Thread[], current: string | undefined): Thread | undefined {
  const [waiting] = inboxGroups(threads);
  const rows = waiting!.rows;
  const at = rows.findIndex((thread) => thread.id === current);
  for (let step = 1; step <= rows.length; step++) {
    const next = rows[(at + step) % rows.length]!;
    if (next.id !== current) return next;
  }
}

const haystacks = new WeakMap<Thread, { title: string; lastLine: string; project: string; text: string }>();
let lastQuery = "";
let lastWords: string[] = [];

/**
 * Whether a thread is found by a search: every word of it is in the title, the last line or the project's name,
 * without regard to case. Searching the whole text of threads is for later.
 */
export function finds(thread: Thread, project: string, query: string) {
  if (query !== lastQuery) {
    lastQuery = query;
    lastWords = query.toLowerCase().split(/\s+/).filter(Boolean);
  }
  if (lastWords.length === 0) return true;
  let cached = haystacks.get(thread);
  if (!cached || cached.project !== project || cached.title !== thread.title || cached.lastLine !== thread.lastLine) {
    cached = {
      title: thread.title,
      lastLine: thread.lastLine,
      project,
      text: `${thread.title}\n${thread.lastLine}\n${project}`.toLowerCase(),
    };
    haystacks.set(thread, cached);
  }
  for (let i = 0; i < lastWords.length; i++) {
    if (!cached.text.includes(lastWords[i]!)) return false;
  }
  return true;
}

/** Why a thread needs its user, in a few words, or nothing when it needs nobody or only has a reply to read. */
export function reason(thread: Thread): string | undefined {
  const [first] = needs(thread);
  if (first === "permission") return "Waiting for a permission";
  if (first === "answer") return "Asks you a question";
  // What failed is on the thread's card: the titles are in the card's script (host/failure-titles.ts).
  if (first === "failed") return "Failed";
}

/** How long ago `at` was, as the design writes it: "now", "8m", "3h", "2d", and a date after a week. */
export function ago(at: number, now = Date.now()) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / 60 / 24)}d`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
