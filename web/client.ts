// The client's session: whether this browser is signed in, and its connection to the host once it is. Without React.
import type { SignIn } from "../host/contract.ts";
import { connect, createStore, type Store, type Sync } from "./sync.ts";

const signedIn = createStore<Sync | null | undefined>(undefined);
/**
 * The connection of a signed-in browser. `null` when the browser is not signed in, and `undefined` until the host has
 * said which it is.
 */
export const session: Store<Sync | null | undefined> = signedIn;

function open(): Sync {
  return connect({
    socket() {
      const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/ws`);
      // The host refuses a socket whose cookie is not its token, and the page cannot see why a socket failed. So one
      // that closes before it opened asks the host: after a new token, the page is back at the sign-in.
      let opened = false;
      socket.addEventListener("open", () => (opened = true));
      socket.addEventListener("close", () => {
        if (!opened) void check();
      });
      return socket;
    },
    build: document.querySelector<HTMLMetaElement>('meta[name="slk-build"]')!.content,
  });
}

/** The checks so far. The answer to an earlier one may come after the answer to a later one, and then counts no more. */
let checks = 0;

/**
 * Asks the host whether this browser is signed in, and returns whether it is. Only the host's no signs the browser
 * out, and deletes what the device kept of the host's state (web/kept.ts): while the host does not answer, the
 * connection goes on trying, and every try that fails asks again. A host that has not answered in 3 s, as a Mac that
 * sleeps behind the tailnet, counts as one that does not answer: the page shows what the device kept.
 */
async function check(): Promise<boolean> {
  const mine = ++checks;
  const response = await fetch("/api/session", { signal: AbortSignal.timeout(3000) }).catch(() => undefined);
  if (mine !== checks) return signedIn.get() != null;
  if (response?.status === 401) {
    signedIn.get()?.stop();
    signedIn.set(null);
    indexedDB.deleteDatabase("slk");
    return false;
  }
  if (!signedIn.get()) signedIn.set(open());
  return true;
}

/**
 * Signs in with a token. Returns nothing when the browser is signed in, and otherwise what to tell the user. It
 * throws when the host does not answer.
 */
export async function signIn(token: string): Promise<string | undefined> {
  const response = await fetch("/api/signin", { method: "POST", body: JSON.stringify({ token } satisfies SignIn) });
  if (response.status === 401) return "That token is wrong.";
  if (!response.ok) throw new Error(`slk answered ${response.status}`);
  // The host signs a browser in by a cookie, which the browser may refuse to keep.
  if (!(await check())) return "The browser did not keep the sign-in. It may be blocking cookies.";
}

/**
 * Signs in with the token of the address, if it has one. The link slk prints carries it after the `#`, which no
 * request sends. It leaves the address at once, so that it is not kept in the history or copied with the link.
 */
async function takeLink() {
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  if (token) {
    history.replaceState(null, "", location.pathname + location.search);
    if ((await signIn(token).catch(() => "no answer")) === undefined) return;
  }
  // Without a token, or with one that is wrong, the browser may still be signed in.
  await check();
}

// A link that is pasted into a tab which is already open changes only what follows the `#`, and loads nothing.
addEventListener("hashchange", () => {
  void takeLink();
});
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && signedIn.get()?.wake());
addEventListener("online", () => signedIn.get()?.wake());
void takeLink();
