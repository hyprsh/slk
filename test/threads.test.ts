// The lists of threads that the navigation shows (web/threads.ts): the inbox's groups by the one rule, ⌥J's next
// thread, what a search finds and how long ago a thread was active.
import { expect, test } from "bun:test";
import type { Thread } from "../host/contract.ts";
import { ago, finds, inboxGroups, nextWaiting, reason } from "../web/threads.ts";

const row = (id: string, change: Partial<Thread> = {}): Thread => ({
  id,
  project: "p",
  folder: "/p",
  title: `Thread ${id}`,
  model: { provider: "fake", id: "scripted" },
  effort: "medium",
  state: "idle",
  waitsFor: [],
  failure: null,
  activity: 0,
  lastLine: "",
  unread: false,
  pinned: false,
  issues: [],
  archived: false,
  ...change,
});

const threads = [
  row("asks", { state: "waiting", waitsFor: ["answer"], unread: true }),
  row("read"),
  row("unread", { unread: true }),
  row("failed", { state: "failed", failure: { kind: "rate_limit", provider: "fake", key: "" } }),
  row("permission", { state: "waiting", waitsFor: ["permission", "answer"] }),
  row("archived", { archived: true, unread: true }),
  row("archived-waiting", { archived: true, state: "waiting", waitsFor: ["answer"] }),
];
const names = (rows: Thread[]) => rows.map((thread) => thread.id);

test("the inbox's groups follow the rule: what waits or failed, then what was not read, then the rest", () => {
  const groups = inboxGroups(threads);
  expect(groups.map((group) => [group.name, names(group.rows)])).toEqual([
    // A thread that waits counts once, as needing its user, also archived, as the header's count has it.
    ["Needs you", ["asks", "failed", "permission", "archived-waiting"]],
    // A reply that was not read in an archived thread is in no group.
    ["Unread", ["unread"]],
    ["Recent", ["read"]],
  ]);
  // The thread that is open is left out where it is asked to be.
  expect(names(inboxGroups(threads, "asks")[0]!.rows)).toEqual(["failed", "permission", "archived-waiting"]);
});

test("why a thread needs its user", () => {
  expect(threads.map(reason)).toEqual([
    "Asks you a question",
    undefined,
    undefined,
    "Failed",
    "Waiting for a permission",
    undefined,
    "Asks you a question",
  ]);
});

test("⌥J goes to the next thread that needs its user, from the first after the last, and nowhere when none other does", () => {
  expect(nextWaiting(threads, "read")?.id).toBe("asks");
  expect(nextWaiting(threads, "asks")?.id).toBe("failed");
  expect(nextWaiting(threads, "archived-waiting")?.id).toBe("asks");
  expect(nextWaiting(threads, undefined)?.id).toBe("asks");
  expect(nextWaiting([threads[0]!], "asks")).toBeUndefined();
  expect(nextWaiting([threads[1]!], "read")).toBeUndefined();
});

test("a search finds every word in the title, the last line or the project, whatever the case", () => {
  const thread = row("x", { title: "Trail map interactions", lastLine: "Keep the map still while scrolling" });
  expect(finds(thread, "Ridgeline", "")).toBe(true);
  expect(finds(thread, "Ridgeline", "MAP")).toBe(true);
  expect(finds(thread, "Ridgeline", "still trail")).toBe(true);
  expect(finds(thread, "Ridgeline", "ridge")).toBe(true);
  expect(finds(thread, "Ridgeline", "map journal")).toBe(false);
});

test("how long ago, as the design writes it", () => {
  const now = Date.UTC(2026, 11, 15, 12);
  const minutes = (count: number) => now - count * 60_000;
  expect([0, 0.5, 8, 59, 60, 179, 60 * 24, 60 * 24 * 6].map((count) => ago(minutes(count), now))).toEqual([
    "now",
    "now",
    "8m",
    "59m",
    "1h",
    "2h",
    "1d",
    "6d",
  ]);
  expect(ago(minutes(60 * 24 * 8), now)).toBe(
    new Date(minutes(60 * 24 * 8)).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
  );
});
