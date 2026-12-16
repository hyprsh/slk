// Runs the host for the tests: from source with the pinned Bun, or the executable that SLK_BINARY names.
// `bun run test` runs affected tests against dist/slk (or all tests with `bun run test:all`), in parallel worker
// processes. So no test may take a fixed port or a fixed file: every host has its own folder and port 0. The tests
// that need a browser run when SLK_CHROME is set (test/chrome.ts).
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { HostMessage } from "../host/contract.ts";
import { connect, type Store, type SyncOptions } from "../web/sync.ts";

const binary = process.env.SLK_BINARY;
export const command = binary ? [resolve(binary)] : [process.execPath, resolve(import.meta.dir, "../host/main.ts")];
/** Cached `<meta name="slk-build">` hash for this test worker's host binary. */
let cachedBuild: string | undefined;

// Every host gets a new empty folder. It runs in it, so that nothing it needs can come from the folder it runs in. Its
// data folder (SLK_HOME) is `data` in it, and its home is the folder itself, so that no test can reach the real ~/.slk,
// not even one that takes SLK_HOME away. Its temporary files are in the folder too: the whole output of a command.
export const newFolder = () => mkdtempSync(join(tmpdir(), "slk-test-"));
export const environment = (folder: string) => ({
  ...process.env,
  // Not the keys of whoever runs the tests: a test gives a host the ones it needs.
  ANTHROPIC_API_KEY: "",
  OPENAI_API_KEY: "",
  OPENROUTER_API_KEY: "",
  GEMINI_API_KEY: "",
  XAI_API_KEY: "",
  HOME: folder,
  SLK_HOME: join(folder, "data"),
  TMPDIR: folder,
  NO_COLOR: "1",
  FORCE_COLOR: undefined,
});

/** Runs the host with `args` until it exits. `wrote` lists what it left in its folder. */
export async function runHost(...args: string[]) {
  const folder = newFolder();
  const proc = Bun.spawn([...command, ...args], { cwd: folder, env: environment(folder), stderr: "inherit" });
  const [exitCode, stdout] = await Promise.all([proc.exited, proc.stdout.text()]);
  // Without Library: the Bun that runs the host from source keeps a cache there.
  const wrote = readdirSync(folder, { recursive: true }).filter((name) => !/^Library(\/|$)/.test(String(name)));
  rmSync(folder, { recursive: true });
  return { exitCode, stdout, wrote };
}

/**
 * The engine for the tests: the address of the fake provider, whose models `scripted` and `title` are those of the
 * engine's provider `fake`, and whether `title` writes the titles; otherwise the model of each thread does.
 */
export type TestEngine = { provider: string; title: boolean };

/** Waits until `done` accepts the value of a store of the client's, and returns that value. */
export function when<T>(store: Store<T>, done: (value: T) => boolean): Promise<T> {
  return new Promise((resolve) => {
    if (done(store.get())) return resolve(store.get());
    const end = store.subscribe(() => {
      if (!done(store.get())) return;
      end();
      resolve(store.get());
    });
  });
}

/** Reads with `read` every few milliseconds until `done` accepts what it returned: for what no store tells. */
export async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    await Bun.sleep(2);
  }
}

/**
 * Starts the host on a free port and waits until it listens. `folder` is the folder of an earlier host to start again
 * in; `env` changes the environment. With `engine` the host's models are those of the fake provider (SLK_TEST, see
 * host/main.ts). `unreadable` are folders that the host cannot read, as if they were not on the machine: macOS's
 * sandbox refuses it every file in them.
 */
export async function startHost(
  options: { folder?: string; env?: Record<string, string>; engine?: TestEngine; unreadable?: string[] } = {},
) {
  const folder = options.folder ?? newFolder();
  const env = {
    ...environment(folder),
    SLK_PORT: "0",
    ...(options.engine && { SLK_TEST: options.engine.provider }),
    ...(options.engine?.title && { SLK_TEST_TITLE: "1" }),
    ...options.env,
  };
  const denied = options.unreadable?.map((path) => `(subpath ${JSON.stringify(path)})`).join(" ");
  const sandbox = denied ? ["sandbox-exec", "-p", `(version 1)(allow default)(deny file-read* ${denied})`] : [];
  const proc = Bun.spawn([...sandbox, ...command], {
    cwd: folder,
    env,
    stderr: "pipe",
  });

  let stdout = "";
  const stderr = proc.stderr.text();
  const listening = Promise.withResolvers<string>();
  /** Reads what the host prints until it exits. The first line is the address it listens at. */
  const reading = (async () => {
    for await (const text of proc.stdout.pipeThrough(new TextDecoderStream())) {
      stdout += text;
      if (stdout.includes("\n")) listening.resolve(stdout.slice(0, stdout.indexOf("\n")));
    }
    listening.reject(new Error(`the host exited with code ${await proc.exited}: ${stdout}${await stderr}`));
  })();

  const line = await listening.promise;
  const [, url, port] = /^slk listening on (http:\/\/127\.0\.0\.1:(\d+))\/$/.exec(line) ?? [];
  // Its output is no terminal, so the link with the token is in the data folder alone.
  const link = url && readFileSync(join(env.SLK_HOME || join(folder, ".slk"), "link"), "utf8");
  const [, linked, token] = (link && /^(\S+)\/#token=([\w-]+)\n$/.exec(link)) || [];
  if (!url || linked !== url || !token) {
    proc.kill();
    throw new Error(
      `the host printed ${JSON.stringify(line)} and wrote ${JSON.stringify(link)}, not its address and link`,
    );
  }
  // The build of the client, as the client reads it: from its page (cached per worker since the binary is fixed).
  const build = (cachedBuild ??= /<meta name="slk-build" content="([^"]+)"/.exec(await (await fetch(url)).text())![1]!);
  /** The cookie of a browser that signed in. */
  const cookie = `slk_${createHash("sha256").update(token).digest("hex").slice(0, 16)}=${token}`;

  const clients: { stop(): void }[] = [];
  /**
   * Connects a client (web/sync.ts) as the page of a signed-in browser does. `sockets` are the sockets it opened and
   * `messages` what the host sent it, oldest first. `offline` cuts its connection until `online`, which also tells the
   * client that the network is back, unless `wake` is false. After `deafen` nothing that its socket receives reaches
   * the client, as on a connection that is failing.
   */
  function client(options: Partial<SyncOptions> = {}) {
    const sockets: WebSocket[] = [];
    const messages: HostMessage[] = [];
    let reachable = true;
    const deaf = new Set<WebSocket>();
    const sync = connect({
      build,
      socket() {
        // Nothing listens on port 1: the socket closes at once, as without a network.
        const address = reachable ? `ws://127.0.0.1:${port}/api/ws` : "ws://127.0.0.1:1/";
        const socket = new WebSocket(address, { headers: { Cookie: cookie } });
        // Before the client sets its own listener, so that this one can keep a message from it.
        socket.addEventListener("message", (event) => {
          if (deaf.has(socket)) event.stopImmediatePropagation();
          else messages.push(JSON.parse(event.data));
        });
        sockets.push(socket);
        return socket;
      },
      ...options,
    });
    clients.push(sync);
    let requests = 1_000_000;
    return Object.assign(sync, {
      sockets,
      messages,
      /**
       * Sends a request on the socket as it is, and returns its answer, or throws its error: for what web/sync.ts does
       * not ask, or asks only in a checked form.
       */
      async request(method: string, args: unknown): Promise<unknown> {
        const id = ++requests;
        sockets.at(-1)!.send(JSON.stringify({ type: "request", id, method, args }));
        const reply = await until(
          () =>
            messages.find((message) => (message.type === "answer" || message.type === "error") && message.id === id),
          (found) => found !== undefined,
        );
        if (reply!.type === "error") throw new Error(reply!.error);
        return (reply as { result: unknown }).result;
      },
      deafen: () => void deaf.add(sockets.at(-1)!),
      offline() {
        reachable = false;
        sockets.at(-1)!.close();
      },
      online({ wake = true } = {}) {
        reachable = true;
        if (wake) sync.wake();
      },
    });
  }

  let stopped: Promise<{ stdout: string; stderr: string; exitCode: number }> | undefined;
  /**
   * Stops the clients and the host, once, and returns all the host printed. `keep` leaves its folder for the next host.
   * `crash` kills the host as `kill -9` does, which it cannot clean up after.
   */
  const stop = ({ keep = false, crash = false } = {}) =>
    (stopped ??= (async () => {
      for (const client of clients) client.stop();
      proc.kill(crash ? "SIGKILL" : "SIGTERM");
      await reading.catch(() => {});
      const exitCode = await proc.exited;
      if (!keep) rmSync(folder, { recursive: true });
      return { stdout, stderr: await stderr, exitCode };
    })());
  return {
    url,
    port: Number(port),
    token,
    build,
    cookie,
    pid: proc.pid,
    folder,
    /** The data folder, unless `env` changed it. */
    home: join(folder, "data"),
    client,
    stop,
    /** Waits until the host has printed `text`, after its address. Fails when the host has ended without it. */
    printed: (text: string) =>
      Promise.race([
        until(
          () => stdout,
          (printed) => printed.includes(text),
        ),
        proc.exited.then((code) => {
          if (stdout.includes(text)) return stdout;
          throw new Error(`the host exited with code ${code} before it printed ${JSON.stringify(text)}`);
        }),
      ]),
    // For `await using`, which stops the host of a test that fails too.
    async [Symbol.asyncDispose]() {
      await stop();
    },
  };
}
