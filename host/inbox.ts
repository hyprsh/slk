// Who needs the user, and why: the one rule of the inbox, which the header's counts, the app's
// badge and push all follow, so that they cannot disagree. The host and the client both import this file, so it
// imports types alone.
import type { Thread } from "./contract.ts";

/** Why a thread needs its user: a permission or a question waits, it failed, or it finished and was not read. */
export type Need = "permission" | "answer" | "failed" | "unread";

/**
 * What a thread needs its user for, the most pressing first: what waits, in the order the row has it, then a failure,
 * then a finished reply that was not read. Nothing for a thread that needs nobody. A thread that waits or failed needs
 * its user wherever it is listed, an archived one too; a reply that was not read is in the inbox only while the thread
 * is not archived.
 */
export function needs(thread: Thread): Need[] {
  const list: Need[] = thread.state === "waiting" ? [...thread.waitsFor] : [];
  if (thread.state === "failed") list.push("failed");
  if (thread.unread && !thread.archived) list.push("unread");
  return list;
}

/**
 * The inbox's counts: the threads that need the user, by what they need most. A thread that waits or failed and also
 * has a reply that was not read counts once, as needing the user. The app's badge is the two together.
 */
export function inbox(threads: readonly Thread[]) {
  let needsYou = 0;
  let unread = 0;
  for (const thread of threads) {
    const [first] = needs(thread);
    if (first === "unread") unread += 1;
    else if (first !== undefined) needsYou += 1;
  }
  return { needsYou, unread };
}
