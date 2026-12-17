// A project's open issues on GitHub, as the host lists them (`issues`, host/contract.ts): the copy that the list
// (web/issue-list.tsx) and an issue's page (web/issue.tsx) share, which threads are on one, and what a search finds.
import { useEffect, useSyncExternalStore } from "react";
import type { Issue, Thread } from "../host/contract.ts";
import { begun } from "./address.ts";
import { newThread } from "./navigate.ts";
import { createStore, type Sync } from "./sync.ts";
import { ago, reason } from "./threads.ts";

/** The issues once the host has listed them, and why it could not the last time. Neither while it is first asked. */
type Listed = { issues?: readonly Issue[]; problem?: string };

function createList(sync: Sync, project: string) {
  const store = createStore<Listed>({});
  let asking = false;
  async function load() {
    if (asking) return;
    asking = true;
    const { issues } = store.get();
    store.set({ issues });
    try {
      store.set({ issues: await sync.issues(project) });
    } catch (error) {
      store.set({ issues, problem: (error as Error).message });
    }
    asking = false;
  }
  return { get: store.get, subscribe: store.subscribe, load };
}
const lists = new WeakMap<Sync, Map<string, ReturnType<typeof createList>>>();
export function listOf(sync: Sync, project: string) {
  let projects = lists.get(sync);
  if (!projects) lists.set(sync, (projects = new Map()));
  let list = projects.get(project);
  if (!list) projects.set(project, (list = createList(sync, project)));
  return list;
}

/**
 * The project's issues. The host is asked whenever they are first shown, in the list or on an issue's page: what is
 * there stays shown meanwhile.
 */
export function useIssues(sync: Sync, project: string) {
  const list = listOf(sync, project);
  const connected = useSyncExternalStore(sync.status.subscribe, () => sync.status.get() === "connected");
  useEffect(() => {
    if (connected) void list.load();
  }, [list, connected]);
  return { ...useSyncExternalStore(list.subscribe, list.get), load: list.load };
}

/** How a thread is doing, in a few words: what it needs of its user, as the inbox says it, else what it does. */
export function standing(thread: Thread): string {
  const why = reason(thread);
  if (why) return why;
  if (thread.state === "working") return "Working";
  if (thread.archived) return "Archived";
  return thread.state === "stopped" ? "Stopped" : "Done";
}

/** The threads that are for an issue of their project: first one that needs its user, then one that works. */
export function threadsOn(threads: readonly Thread[], project: string, issue: number): Thread[] {
  const order = ["Working", "Done", "Stopped", "Archived"];
  // What needs its user is none of these, and comes first.
  const rank = (thread: Thread) => order.indexOf(standing(thread));
  return threads
    .filter((thread) => thread.project === project && thread.issues.includes(issue))
    .sort((a, b) => rank(a) - rank(b));
}

/** An issue of the list, with the thread on it that counts most, if there is one. */
type IssueRow = { issue: Issue; thread: Thread | undefined };
/**
 * The issues by what can be done with them: those a thread is on, those that can be started, and those that wait for
 * another issue. An archived thread is over: its issue is listed as one without.
 */
export function issueGroups(issues: readonly Issue[], threads: readonly Thread[], project: string) {
  const groups: { name: "In a thread" | "Ready" | "Blocked"; rows: IssueRow[] }[] = [
    { name: "In a thread", rows: [] },
    { name: "Ready", rows: [] },
    { name: "Blocked", rows: [] },
  ];
  for (const issue of issues) {
    const [thread] = threadsOn(threads, project, issue.number);
    const on = thread && standing(thread) !== "Archived";
    groups[on ? 0 : issue.blockedBy.length > 0 ? 2 : 1]!.rows.push({ issue, thread });
  }
  return groups;
}

const texts = new WeakMap<Issue, string>();
/** Whether a search finds an issue: every word is in its number, title, people, labels or text, without regard to case. */
export function findsIssue(issue: Issue, query: string) {
  let text = texts.get(issue);
  if (text === undefined) {
    const { number, title, author, assignees, labels, body } = issue;
    text = [`#${number}`, title, author, ...assignees, ...labels, body].join("\n").toLowerCase();
    texts.set(issue, text);
  }
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** "Blocked by #117 and #128". */
export const blockers = ({ blockedBy }: Issue) =>
  `Blocked by ${new Intl.ListFormat("en").format(blockedBy.map(({ number }) => `#${number}`))}`;

/** How long ago an issue changed or a comment was written, in a sentence: "just now", "8m ago", "on Dec 2". */
export function since(time: string) {
  const when = ago(Date.parse(time));
  return when === "now" ? "just now" : /^\d+[mhd]$/.test(when) ? `${when} ago` : `on ${when}`;
}

export const issuePath = (project: string, issue: number) => `/project/${project}/issue/${issue}`;

/**
 * The prompt for an issue. Its title is a stranger's: an `@` in it names no file or thread of the user's, which the host
 * would add to the prompt (host/names.ts), with a word joiner before it, which nobody sees.
 */
const promptFor = ({ number, title, url }: Issue) =>
  `Work on issue #${number}: ${title.replace(/(?<=^|\s)@/g, "\u2060@")}\n${url}`;
/** Opens the start of a new thread with a prompt for one of the project's issues, which is not sent by itself. */
export function startOn(project: string, issue: Issue, issues: readonly Issue[]) {
  begun.set({ project, prompt: promptFor(issue), others: issues.map(promptFor) });
  newThread(project);
}
