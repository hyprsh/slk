// The host's log: what it does, on stdout, and what went wrong, on stderr, a line with its time for each event. Under
// launchd both are `logs/slk.log` in the data folder (host/service.ts). Never in it: a whole token, a key, the sign-in
// link, a prompt, a reply, or what a command says. Nor what comes with each chunk of a reply.
import type { Thread } from "./contract.ts";
import type { Engine } from "./engine.ts";

/** The time on the Mac's clock, as `2026-12-17 14:40:12`. */
function time() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace("T", " ");
}

export const log = (text: string) => console.log(`${time()} slk: ${text}`);
export const logError = (text: string) => console.error(`${time()} slk: ${text}`);

/** A token as the log has it: its last 6 characters. */
export const short = (token: string) => `…${token.slice(-6)}`;

const refusals = new Map<string, number>();
/** Logs a refused request, the same one once a minute: anyone who reaches the port can send them. */
export function logRefused(route: string, why: string) {
  const text = `refused: ${route}, ${why}`;
  const now = performance.now();
  if (now - (refusals.get(text) ?? Number.NEGATIVE_INFINITY) < 60_000) return;
  refusals.set(text, now);
  log(text);
}

function doing({ state, waitsFor, failure }: Thread): string {
  if (state === "waiting") return `waits for ${waitsFor.join(" and ")}`;
  if (state === "failed") return `failed (${failure?.kind ?? "other"})`;
  return state === "idle" ? "finished" : state;
}

/** Logs each thread that begins to work, waits, finishes, fails or is stopped. */
export function logThreads(engine: Engine) {
  const known = new Map<string, { does: string; lastLine: string }>();
  const all = () => [...engine.threads(), ...engine.threads({ archived: true })];
  const look = () => {
    for (const thread of all()) {
      const { id } = thread;
      const lastLine = String(thread.lastLine);
      const before = known.get(id);
      const does = doing(thread);
      known.set(id, { does, lastLine });
      if (does !== before?.does) {
        // A new thread has not finished anything, nor has one that had ended before the host started.
        if (before || does === "working" || does.startsWith("waits")) log(`thread ${id}: ${does}`);
      } else if (does === "working" && lastLine !== before.lastLine) {
        // Its reply ended, and the next prompt was in the queue.
        log(`thread ${id}: finished, and works on`);
      }
    }
  };
  look();
  engine.subscribe(look);
}
