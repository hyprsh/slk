// Live Activities of the slk app on iOS (docs/architecture.md): the host starts one for a thread that has
// worked for a while, tells it what the thread is doing, and ends it, by ActivityKit's pushes. The app gives the
// tokens they are sent to, ends those the host could not (ios/Sources/SlkApp.swift), and draws them (ios/Widgets).
import { existsSync, readFileSync } from "node:fs";
import { commandOf, describe } from "./calls.ts";
import type { PermissionAsk, Thread } from "./contract.ts";
import type { Doing, Engine } from "./engine.ts";
import { log, logError, short } from "./log.ts";
import { onCard, showable, wants } from "./showable.ts";

/**
 * How long a thread works before it has an activity, in milliseconds: a short reply needs none. And how long one update
 * of what it is doing waits for the next: iOS slows down an app that sends many.
 */
const usual = { begins: 15_000, every: 10_000 };
/** An activity says that it has had no news after this long, in seconds, and gets the same again before that. */
const staleAfter = 15 * 60;
const again = 10 * 60_000;

/**
 * A token of ActivityKit's, as the host keeps it: of an activity of `thread`, or the one a device has to start
 * activities (`null`).
 */
export type LiveToken = { token: string; environment: "sandbox" | "production"; thread: string | null };

/** A thread that works: whether its activity was started, what it shows, what it needs, since when, and what is done next. */
type Work = { began: number; started: boolean; shows: string; needs: string; sent: number; timer: Timer | undefined };

/** `what` names it in the log. */
type Send = (
  to: LiveToken,
  payload: string,
  headers: Record<string, string>,
  what: string,
) => Promise<boolean | "gone">;

/**
 * What a call does, in the words of its page ("Running bun test"). One that names what a notification would not show
 * (host/showable.ts) is told without it ("Running a command"), since this is sent to Apple too.
 */
function words({ name, args }: Doing) {
  const shown = [args.path, args.command, args.query, args.url].every(
    (one) => typeof one !== "string" || showable(one),
  );
  return describe({ name, args: shown ? args : {}, state: "running" });
}

/**
 * Live Activities for the host whose file of tokens is `file`, sent with `send`, which says `gone` when a token is no
 * longer valid. `write` writes a file that only its owner can read. `wake` wakes the app on every device
 * when a thread has ended. `times` are the tests' in place of the usual ones.
 */
export function createLive(
  file: string,
  send: Send,
  write: (path: string, text: string) => void,
  wake: (thread: string) => Promise<void>,
  times: { begins: number; every: number } = usual,
) {
  let tokens: LiveToken[] | undefined;
  const works = new Map<string, Work>();
  let engine: Engine;
  let shown: (thread: string) => boolean;

  const stored = () => (tokens ??= existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as LiveToken[]) : []);
  function keep(next: LiveToken[]) {
    tokens = next;
    write(file, JSON.stringify(next));
  }

  const all = () => [...engine.threads(), ...engine.threads({ archived: true })];
  const active = (thread: Thread) => thread.state === "working" || thread.state === "waiting";

  /** What a thread is doing (the step of its plan, or else the call), what it waits for, or how it ended. */
  function lineOf({ id, state, waitsFor }: Thread): string {
    if (state === "working") {
      const step = engine.step(id);
      // Judged whole, and then cut: the beginning of a secret is not seen as one.
      if (step !== undefined && showable(step)) return commandOf(step);
      const call = engine.doing(id);
      return call ? words(call) : "Thinking…";
    }
    if (state === "waiting") return waitsFor[0] === "permission" ? "Waiting for permission" : "Asks you a question";
    return state === "failed" ? "Failed" : state === "stopped" ? "Stopped" : "Finished";
  }
  /** Whether a thread waits for its user, and for which permission. */
  const needOf = ({ id, state }: Thread) => (state === "waiting" ? `waits ${engine.asked(id) ?? ""}` : "");
  const showsOf = (thread: Thread) => `${lineOf(thread)}\n${String(thread.title)}\n${needOf(thread)}`;

  /** The permission that a thread waits for, which the activity has buttons for. */
  async function askOf({ id, state }: Thread) {
    const entry = state === "waiting" ? engine.asked(id) : undefined;
    if (entry === undefined) return;
    const { items } = await engine.entries(id, { minEntryId: entry, maxEntryId: entry, order: "ascending" }, 1);
    const asked = items[0]!.data as PermissionAsk;
    return { line: wants[asked.tool], ask: { id: entry, ...onCard(asked) } };
  }
  /** The last `askOf`: the next waits for it, so that no event overtakes one that had to read what is asked. */
  let asking: ReturnType<typeof askOf> = Promise.resolve(undefined);

  /**
   * Sends an event of a thread's activity to some tokens, and forgets those that are gone. `began`, in seconds, is for a
   * start. The names are those of `ThreadAttributes` in ios/Shared.
   */
  async function tell(to: LiveToken[], event: "start" | "update" | "end", thread: Thread, now: boolean, began = 0) {
    const timestamp = Math.floor(Date.now() / 1000);
    const title = String(thread.title);
    const waits = thread.state === "waiting";
    const start = event === "start";
    const project = engine.projects().find((one) => one.id === thread.project)?.name ?? "slk";
    const does = lineOf(thread);
    asking = asking.catch(() => undefined).then(() => askOf(thread));
    const { line, ask } = (await asking) ?? { line: does, ask: undefined };
    const payload = JSON.stringify({
      aps: {
        timestamp,
        event,
        "content-state": { title, line, waits, ask },
        // Of several, the Dynamic Island shows one that waits.
        "relevance-score": waits ? 100 : 50,
        "stale-date": timestamp + staleAfter,
        // Off the lock screen at once: that it finished or failed is a notification.
        "dismissal-date": event === "end" ? timestamp : undefined,
        "attributes-type": start ? "ThreadAttributes" : undefined,
        attributes: start ? { thread: thread.id, project, began } : undefined,
        // iOS wants an alert for a start. Without a sound.
        alert: start ? { title: `${project} · ${title || "New thread"}`, body: line } : undefined,
        "input-push-token": start ? 1 : undefined,
      },
    });
    const headers = {
      "apns-push-type": "liveactivity",
      "apns-priority": now ? "10" : "5",
      "apns-expiration": String(timestamp + 3600),
    };
    const what = `Live Activity ${event} of thread ${thread.id}`;
    const results = await Promise.all(to.map((one) => send(one, payload, headers, what)));
    const gone = to.filter((_, index) => results[index] === "gone");
    if (gone.length > 0) keep(stored().filter((one) => !gone.includes(one)));
  }
  const failed = (error: unknown) => logError(`push: a Live Activity failed: ${(error as Error).message}`);

  /** Starts the activity of a thread that still works on every device, unless a page shows the thread: then later. */
  function begin(id: string, work: Work) {
    const thread = all().find((one) => one.id === id);
    if (!thread || thread.state !== "working" || shown(id)) {
      work.timer = thread && active(thread) ? setTimeout(() => begin(id, work), times.begins) : undefined;
      return;
    }
    noted(thread, work);
    work.started = true;
    const devices = stored().filter((one) => one.thread === null);
    tell(devices, "start", thread, true, Math.floor(work.began / 1000)).catch(failed);
  }

  /** Notes what an activity is sent, which it gets again after a while without a change. */
  function noted(thread: Thread, work: Work) {
    const { id } = thread;
    clearTimeout(work.timer);
    work.shows = showsOf(thread);
    work.needs = needOf(thread);
    work.sent = Number(Date.now());
    work.timer = setTimeout(() => update(id, work), again);
  }

  function update(id: string, work: Work) {
    const thread = all().find((one) => one.id === id);
    if (!thread || !active(thread)) return;
    const urgent = work.needs !== needOf(thread);
    noted(thread, work);
    const to = stored().filter((one) => one.thread === id);
    tell(to, "update", thread, urgent).catch(failed);
  }

  /** Looks at every thread after a change: begins, updates and ends. */
  function look() {
    if (stored().length === 0 && works.size === 0) return;
    const now = Number(Date.now());
    for (const thread of all()) {
      const { id } = thread;
      let work = works.get(id);
      if (!active(thread)) {
        clearTimeout(work?.timer);
        works.delete(id);
        const own = stored().filter((one) => one.thread === id);
        // iOS gives an activity's token once the user has allowed it, and to an app that runs. Where there is none, the app
        // ends the activity itself when it is woken, or opened.
        if (work?.started && own.length < stored().filter((one) => one.thread === null).length) wake(id).catch(failed);
        if (own.length === 0) continue;
        keep(stored().filter((one) => one.thread !== id));
        tell(own, "end", thread, true).catch(failed);
        continue;
      }
      if (!work) {
        // One that has an activity already: from before the host started again.
        const started = stored().some((one) => one.thread === id);
        const made: Work = { began: now, started, shows: "", needs: "", sent: 0, timer: undefined };
        works.set(id, made);
        if (!started) made.timer = setTimeout(() => begin(id, made), times.begins);
        work = made;
      }
      if (!work.started || showsOf(thread) === work.shows) continue;
      const changed = work;
      const due = changed.needs === needOf(thread) ? Math.max(0, changed.sent + times.every - now) : 0;
      clearTimeout(changed.timer);
      changed.timer = setTimeout(() => update(id, changed), due);
    }
  }

  return {
    /**
     * Keeps a token that the app gives. An activity's gets at once what is so by now: one of a thread that has ended, or
     * that works again and has no activity for that yet, is of an earlier run, and ends.
     */
    take(given: LiveToken) {
      const { token, thread: id } = given;
      if (stored().some((one) => one.token === token)) return;
      const thread = all().find((one) => one.id === id);
      if (id !== null && !thread) throw new Error("There is no such thread.");
      const its = id === null ? "to start Live Activities" : `of the Live Activity of thread ${id}`;
      log(`push: the token ${short(token)} ${its} arrived`);
      const work = id === null ? undefined : works.get(id);
      if (thread && (!active(thread) || (work && !work.started))) {
        tell([given], "end", thread, true).catch(failed);
        return;
      }
      keep([...stored(), given]);
      if (thread && work) tell([given], "update", thread, thread.state === "waiting").catch(failed);
      else look();
    },

    /** Follows the engine's threads. `visible` says whether a visible page shows a thread. */
    follow(opened: Engine, visible: (thread: string) => boolean) {
      engine = opened;
      shown = visible;
      // What fails here must not fail the call that a thread makes.
      const safely = () => void Promise.try(look).catch(failed);
      engine.subscribe(safely);
      engine.subscribeDoing(safely);
      // What ended while no host ran. Not while the host starts.
      setTimeout(safely, 1000);
    },
  };
}
