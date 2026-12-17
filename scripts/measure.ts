// `bun run measure`: measures every budget of docs/architecture.md (Budgets) against dist/slk, as `bun run build` left it,
// with the tests' fake provider (test/provider.ts), and the client's in the installed Google Chrome at 4× CPU
// throttling. Prints one table and writes the results to .measure/<time>.json.
//   bun run measure                    the full run, a few minutes: what the Budgets table reports
//   bun run measure --quick            fewer runs of each, about a minute: to see a change's direction
//   bun run measure --compare <json>   adds the numbers of an earlier run, and the difference
//   bun run measure --gate             what `bun run verify` checks before the tests start
// It exits 1 when a budget fails. Run it on a quiet machine: nothing else measures while it runs, and each part runs
// alone, so that the tests' load is not in its numbers.
//
// One clock: `performance.now()` of this process for what the host does (exec to the first line it prints, a chunk
// from the fake provider to a client of web/sync.ts in this process), `performance.now()` of the page for what Chrome
// does, and `ps`'s resident memory read 2 s after the last thing that happened.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, connect as tcp, type Socket } from "node:net";
import { cpus, loadavg, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { png } from "../test/png.ts";

const root = join(import.meta.dir, "..");
const binary = join(root, "dist/slk");
// The tests' hosts are dist/slk too (test/host.ts reads SLK_BINARY when it is loaded): from source by default.
process.env.SLK_BINARY = binary;
const { partial, start, transcript } = await import("../test/engine.ts");
const { command, environment, newFolder, until, when } = await import("../test/host.ts");
if (command.join(" ") !== binary) throw new Error(`the tests' hosts would be ${command.join(" ")}, not dist/slk`);
const argv = process.argv.slice(2);
const gate = argv.includes("--gate");
const quick = argv.includes("--quick");
const compare = argv.includes("--compare") ? argv[argv.indexOf("--compare") + 1] : undefined;
if (!existsSync(binary)) throw new Error("dist/slk is not there: run `bun run build` first");

/** How many times each part runs, in a full run and a quick one. */
const runs = quick
  ? {
      starts: 20,
      leftovers: 5,
      hosts: 3,
      rounds: 1,
      opens: 3,
      typing: 1,
      menus: 2,
      streams: 1,
      commands: 1,
      returns: 2,
    }
  : {
      starts: 100,
      leftovers: 20,
      hosts: 10,
      rounds: 3,
      opens: 7,
      typing: 3,
      menus: 6,
      streams: 6,
      commands: 3,
      returns: 7,
    };
/** The 4× CPU throttling of every measurement in Chrome. */
const throttling = 4;
/** How long the host settles before `ps` reads its memory. */
const settleMs = 2000;

type Summary = { n: number; p50: number; p95: number; p99: number; max: number };
/** Nearest-rank percentiles. */
function summary(values: number[]): Summary {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1)! };
}
const step = (text: string) => console.error(`    ${text}`);
const fixed = (value: number, digits = 1) => value.toFixed(digits);
/** Resident memory of a process, in MB (10⁶ bytes): `ps` counts KiB. */
function rss(pid: number) {
  const listed = Bun.spawnSync(["ps", "-o", "rss=", "-p", String(pid)]);
  const kib = Number(listed.stdout.toString().trim());
  if (listed.exitCode !== 0 || !(kib > 0)) throw new Error(`ps found no memory of process ${pid}: has it ended?`);
  return (kib * 1024) / 1e6;
}
/** Waits until `done` accepts what `read` returns, for `seconds` at most. */
async function within<T>(seconds: number, what: string, read: () => T | Promise<T>, done: (value: T) => boolean) {
  const deadline = Bun.sleep(seconds * 1000).then(() => {
    throw new Error(`${what} did not happen within ${seconds} s`);
  });
  return Promise.race([until(read, done), deadline]);
}

/** A row of the table: a budget, what was measured, and whether it is within. `value` is what `--compare` compares. */
type Row = {
  key: string;
  budget: string;
  limit: string;
  value: number;
  measured: string;
  pass: boolean;
  method: string;
};
const rows: Row[] = [];
/** Numbers that are no budget of their own: the open findings (#28). */
const findings: { key: string; text: string; value: number }[] = [];
const row = (entry: Row) => {
  rows.push(entry);
  console.error(`  ${entry.pass ? "pass" : "FAIL"}  ${entry.budget}: ${entry.measured}`);
};
const finding = (key: string, value: number, text: string) => {
  findings.push({ key, value, text });
  console.error(`  note  ${text}`);
};

// --- The host, with no browser ---------------------------------------------------------------------------------------

/** A data folder that one start of the host made, and the environment of a host in it: no keys, port 0. */
/** The hosts and processes this script started, which it kills when it ends, also on an error. */
const started = new Set<{ kill(signal?: number | NodeJS.Signals): unknown }>();
process.on("exit", () => {
  for (const proc of started) proc.kill("SIGKILL");
});

async function prepared() {
  const folder = newFolder();
  const env = { ...environment(folder), SLK_PORT: "0" };
  const host = await launch(folder, env);
  host.proc.kill("SIGTERM");
  await host.proc.exited;
  return { folder, env };
}
/** Starts dist/slk, and returns once it has printed its first line: the time from the call to that line. */
async function launch(folder: string, env: Record<string, string | undefined>) {
  const began = performance.now();
  const proc = Bun.spawn([binary], { cwd: folder, env, stderr: "ignore" });
  started.add(proc);
  void proc.exited.then(() => started.delete(proc));
  const hung = setTimeout(() => proc.kill("SIGKILL"), 10_000);
  const reader = proc.stdout.getReader();
  let printed = "";
  while (!printed.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`dist/slk exited with ${await proc.exited} before it listened: ${printed}`);
    printed += new TextDecoder().decode(value);
  }
  const ms = performance.now() - began;
  clearTimeout(hung);
  if (!printed.startsWith("slk listening on ")) throw new Error(`dist/slk printed ${JSON.stringify(printed)}`);
  reader.releaseLock();
  return { proc, ms };
}
/** Exec to listening, `count` times after `warm` starts that are not counted, each stopped before the next. */
async function starts(count: number, warm: number, leftovers = 0) {
  const { folder, env } = await prepared();
  // A process that has ended: the host of the notes, which a killed host leaves.
  const dead = Bun.spawn(["true"]);
  await dead.exited;
  const times: number[] = [];
  for (let run = 0; run < warm + count; run++) {
    const left = Array.from({ length: leftovers }, () => {
      const proc = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      started.add(proc);
      mkdirSync(join(folder, "data/running"), { recursive: true, mode: 0o700 });
      writeFileSync(join(folder, "data/running", String(proc.pid)), `${dead.pid} ${Date.now()}`);
      return proc;
    });
    const { proc, ms } = await launch(folder, env);
    if (run >= warm) times.push(ms);
    proc.kill("SIGTERM");
    await proc.exited;
    for (const one of left) {
      one.kill("SIGKILL");
      started.delete(one);
    }
  }
  rmSync(folder, { recursive: true });
  return times;
}
/** Idle memory of `count` hosts, each in a data folder that a start made, read `settleMs` after the last listened. */
async function idleMemory(count: number) {
  const hosts = [];
  for (let i = 0; i < count; i++) {
    const { folder, env } = await prepared();
    hosts.push({ folder, ...(await launch(folder, env)) });
  }
  await Bun.sleep(settleMs);
  const memory = hosts.map((host) => rss(host.proc.pid));
  for (const host of hosts) {
    host.proc.kill("SIGTERM");
    await host.proc.exited;
    rmSync(host.folder, { recursive: true });
  }
  return memory;
}

/** The size of the client's scripts as the host sends them, brotli, as test/size.test.ts counts them. */
function scriptSizes() {
  const web = join(root, "dist/web");
  const withImports = (path: string, scripts = new Set<string>()): Set<string> => {
    if (scripts.has(path)) return scripts;
    scripts.add(path);
    const code = readFileSync(join(web, path), "utf8");
    for (const [, imported] of code.matchAll(/(?:\bfrom|\bimport)\s*"(\/assets\/[^"]+\.js)"/g))
      withImports(imported!, scripts);
    return scripts;
  };
  const sent = (scripts: Iterable<string>) =>
    [...scripts].reduce((sum, path) => {
      const file = join(web, path);
      return sum + readFileSync(existsSync(`${file}.br`) ? `${file}.br` : file).length;
    }, 0);
  const first = new Set<string>();
  for (const [, path] of readFileSync(join(web, "index.html"), "utf8").matchAll(/<script[^>]* src="(\/[^"]+\.js)"/g))
    withImports(path!, first);
  const script = (name: string) => `/${[...new Bun.Glob(`assets/${name}-*.js`).scanSync(web)][0]}`;
  const after = withImports(script("thread"))
    .union(withImports(script("composer")))
    .difference(first);
  return { firstPaint: sent(first), afterFirstPaint: sent(after) };
}

/** The event loop's delays of a host started with SLK_TEST_LOOP since the last call (host/main.ts). */
async function loopDelays(host: { pid: number }, file: string) {
  rmSync(file, { force: true });
  process.kill(host.pid, "SIGUSR2");
  await within(5, "the host's event-loop delays", () => existsSync(file), Boolean);
  return (JSON.parse(readFileSync(file, "utf8")) as number[]).map((delay) => Math.max(0, delay));
}

/**
 * Engine and wire: the fake provider writes `performance.now()` into each chunk, and a client of web/sync.ts in this
 * process notes when it sees it. So each number is the engine and the wire together, from the provider's write to
 * the client's store, for every chunk, also when several arrive together.
 */
async function streaming() {
  const loop = join(tmpdir(), `slk-measure-loop-${process.pid}.json`);
  await using engine = await start({ env: { SLK_TEST_LOOP: loop } });
  const project = await engine.project("One", { allowAll: true });
  const other = engine.client();
  await when(other.status, (status) => status === "connected");
  const stamped = Array.from({ length: 300 }, () => () => `${performance.now()}|`);

  /** Streams 300 chunks 10 ms apart into each of `count` new threads, open in `clients`; returns their latencies. */
  async function round(count: number, clients: (typeof engine.sync)[]) {
    const threads = await Promise.all(Array.from({ length: count }, () => engine.thread(project)));
    const first: number[] = [];
    const rest: number[] = [];
    /** How many chunks each client has seen of each thread. */
    const counts: number[] = [];
    for (const thread of threads) {
      for (const client of clients) {
        const opened = client.open(thread.id);
        const at = counts.push(0) - 1;
        let seen = 0;
        opened.subscribe(() => {
          const now = performance.now();
          const view = opened.get().view;
          if (!view) return;
          // The reply as it streams, and once it is stored: its last chunks may come with the entry.
          const text = partial(view) || (transcript(view).at(-1) ?? "");
          if (text.length <= seen || !text.includes("|")) return;
          const stamps = text.slice(seen).split("|").filter(Boolean).map(Number);
          for (const [i, stamp] of stamps.entries()) (seen === 0 && i === 0 ? first : rest).push(now - stamp);
          counts[at]! += stamps.length;
          seen = text.length;
        });
      }
    }
    await Bun.sleep(200);
    await loopDelays(engine, loop);
    for (const thread of threads) {
      engine.provider.script({ chunks: stamped, everyMs: 10 });
      await engine.sync.send(thread.id, "Stream");
    }
    for (const thread of threads) await engine.row(thread, (row) => row.state === "idle");
    const delays = await loopDelays(engine, loop);
    await within(
      10,
      "every chunk at every client",
      () => counts,
      (all) => all.every((count) => count === 300),
    );
    for (const thread of threads) for (const client of clients) client.close(thread.id);
    return { first, rest, delays };
  }

  // A round that is not counted: the process's first requests load code.
  await round(1, [engine.sync]);
  const one = { first: [] as number[], rest: [] as number[] };
  for (let i = 0; i < runs.rounds + 2; i++) {
    const result = await round(1, [engine.sync]);
    one.first.push(...result.first);
    one.rest.push(...result.rest);
  }
  const eight = { rest: [] as number[], delays: [] as number[] };
  for (let i = 0; i < runs.rounds; i++) {
    const result = await round(8, [engine.sync, other]);
    eight.rest.push(...result.rest, ...result.first);
    eight.delays.push(...result.delays);
  }

  // The tokens of the first request, as test/tools.test.ts counts them: four characters are a token.
  const [request] = engine.requests();
  const prompt = request!.messages.filter((message) => message.role === "system");
  const tokens = (JSON.stringify(request!.tools).length + JSON.stringify(prompt).length - 2) / 4;

  // A read of a grainy picture whose copy fitted for the model is about 4 MB, while two threads stream.
  writeFileSync(join(project.folder, "photo.png"), png(3000, 2000, true));
  const image: number[][] = [];
  for (let i = 0; i < runs.rounds; i++) {
    const streams = [await engine.thread(project), await engine.thread(project)];
    const reader = await engine.thread(project);
    engine.sync.open(reader.id);
    for (const thread of streams) {
      engine.provider.script({ chunks: Array(400).fill("word "), everyMs: 10 });
      await engine.sync.send(thread.id, "Stream");
    }
    await Bun.sleep(500);
    await loopDelays(engine, loop);
    engine.provider.script({ chunks: [], tool: { name: "read", args: { path: "photo.png" } } }, { chunks: ["Done."] });
    await engine.sync.send(reader.id, "Read the photo");
    await engine.row(reader, (row) => row.state === "idle");
    image.push(await loopDelays(engine, loop));
    for (const thread of streams) await engine.row(thread, (row) => row.state === "idle");
    engine.sync.close(reader.id);
  }
  other.stop();
  rmSync(loop, { force: true });
  return { one, eight, tokens, prompt: (JSON.stringify(prompt).length - 2) / 4, image };
}

/** The memory of an idle thread: `count` threads that each had a turn and are open in a client. */
async function threadMemory(count: number) {
  await using engine = await start();
  const project = await engine.project("One");
  await Bun.sleep(settleMs);
  const before = rss(engine.pid);
  for (let i = 0; i < count; i++) {
    const thread = await engine.thread(project);
    await engine.ask(thread, `Prompt ${i}`, `A reply of some length. ${"The trail goes on. ".repeat(60)}`);
    await engine.watch(thread.id);
  }
  await Bun.sleep(settleMs);
  return (rss(engine.pid) - before) / count;
}

// --- The client, in Chrome -------------------------------------------------------------------------------------------

/** A reply as the model writes one: prose, a list and code, in about `count` chunks of a word or two. */
function reply(count: number) {
  const section = (n: number) =>
    [
      `### Part ${n}`,
      `The landing page loads the journal before the map, so the first screen shows the latest entries while the tiles are still on their way. ${"Each entry keeps its own date and place. ".repeat(3)}`,
      "- The header stays fixed\n- The map takes the rest of the width\n- Entries load in pages of twenty\n- A failed tile is drawn again",
      "```ts\nexport function entries(journal: Journal, page: number) {\n  const from = page * 20;\n  return journal.entries.slice(from, from + 20).map((entry) => ({ ...entry, day: day(entry.at) }));\n}\n```",
    ].join("\n\n");
  let text = "";
  for (let n = 1; (text.match(/\S+\s*/g) ?? []).length < count; n++) text += `${section(n)}\n\n`;
  return (text.match(/\S+\s*/g) ?? []).slice(0, count);
}
/** A reply long enough that a few of them fill a window, which ends with `end`. */
const long = (name: string, end = "") =>
  Array.from({ length: 6 }, (_, p) => `${name}, paragraph ${p + 1}. ${"The trail goes on. ".repeat(12)}`).join("\n\n") +
  end;

/**
 * Waits until 5 s after the page's navigation began. Chrome draws its own window at fixed times after it, about 1 s
 * (reading mode's test of the page) and 4 s, and the page then gets no frame for two vsyncs while its main thread is
 * idle, which is no frame of slk's.
 */
const settled = async (page: Page) =>
  page.waitForTimeout(Math.max(0, 5000 - ((await page.evaluate("performance.now()")) as number)));

/** In the page: frame intervals from now until `stop()`, by requestAnimationFrame. */
const recordFrames = `(() => { window.frames_ = []; let last = performance.now(); const tick = (now) => { window.frames_.push(now - last); last = now; window.raf_ = requestAnimationFrame(tick); }; window.raf_ = requestAnimationFrame(tick); })()`;
const stopFrames = `(cancelAnimationFrame(window.raf_), window.frames_.slice(1))`;

/**
 * The main thread's work of each key in the composer: from the key's press to the end of its input
 * event, and from the start of the next frame to the end of the task after it, without the wait for the frame.
 */
async function keyWork(page: Page, text: string) {
  await page.evaluate(`(() => {
    window.works_ = [];
    window.measuring_?.abort();
    const stop = new AbortController();
    window.measuring_ = stop;
    let pressed = 0;
    addEventListener("keydown", () => (pressed = performance.now()), { capture: true, signal: stop.signal });
    addEventListener("input", () => {
      const handling = performance.now() - pressed;
      requestAnimationFrame(() => {
        const frame = performance.now();
        setTimeout(() => window.works_.push(handling + (performance.now() - frame)));
      });
    }, { signal: stop.signal });
  })()`);
  for (const key of text) {
    await page.keyboard.type(key);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(200);
  const works = (await page.evaluate("window.works_")) as number[];
  if (works.length !== text.length) throw new Error(`${works.length} of ${text.length} keys were measured`);
  return works;
}

/**
 * The frame that first draws `selector` after `key`, and the time from the key to it. Frame 0 is the first frame that
 * begins after the key, or the one the key was handled in: Chrome handles input at the start of a frame, and its
 * callbacks of requestAnimationFrame then run after the key, in the same frame. What they find is drawn in that frame.
 */
async function frameOf(page: Page, key: string, selector: string) {
  // From the letter's keydown, not the modifier's, which Playwright sends first.
  const code = `Key${key.at(-1)!.toUpperCase()}`;
  await page.evaluate(`window.frame_ = new Promise((resolve) => {
    const stop = new AbortController();
    addEventListener("keydown", (event) => {
      if (event.code !== ${JSON.stringify(code)}) return;
      stop.abort();
      const pressed = performance.now();
      let frame = 0;
      const look = (began) => {
        if (document.querySelector(${JSON.stringify(selector)})) return resolve({ frame, ms: performance.now() - pressed });
        if (began > pressed) frame += 1;
        if (frame > 60) return resolve(null);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, { capture: true, signal: stop.signal });
  }); undefined`);
  await page.keyboard.press(key);
  const found = (await page.evaluate("window.frame_")) as { frame: number; ms: number } | null;
  if (!found) throw new Error(`${key} drew no ${selector} within 60 frames`);
  return found;
}

/** A TCP proxy to `port`, whose connections `cut()` ends and which `refuse(true)` lets no one through. */
async function proxy(port: number) {
  const open = new Set<Socket>();
  let refusing = false;
  const server = createServer((client) => {
    if (refusing) return client.destroy();
    const upstream = tcp(port, "127.0.0.1");
    // One side's end or error ends the other.
    for (const [socket, peer] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      open.add(socket);
      socket.on("close", () => {
        open.delete(socket);
        peer.destroy();
      });
      socket.on("error", () => {});
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const cut = () => {
    for (const socket of open) socket.destroy();
  };
  return {
    port: (server.address() as { port: number }).port,
    refuse: (refuse: boolean) => void (refusing = refuse),
    cut,
    close: () => {
      cut();
      server.close();
    },
  };
}

/**
 * Chrome as Playwright starts it, without `DeferRendererTasksAfterInput`: after a key, that runs no other task until a
 * frame is drawn, and for some keys a frame more, so the task that ends a key's work waited one frame with the main
 * thread idle. Chrome reads only the last `--disable-features`: Playwright's, as Chrome got
 * them, are read from chrome://version, and this one is added to them.
 */
async function chrome() {
  const { chromium } = await import("playwright-core");
  const plain = await chromium.launch({ channel: "chrome" });
  let line: string | null;
  try {
    const page = await plain.newPage();
    await page.goto("chrome://version");
    line = await page.locator("#command_line").textContent();
  } finally {
    await plain.close();
  }
  const theirs = line?.split(" ").findLast((arg) => arg.startsWith("--disable-features="));
  if (!theirs) throw new Error("Chrome was started without --disable-features");
  return chromium.launch({
    channel: "chrome",
    ignoreDefaultArgs: [theirs],
    args: [`${theirs},DeferRendererTasksAfterInput`],
  });
}

async function client() {
  const browser = await chrome();
  try {
    return await inChrome(browser);
  } finally {
    await browser.close();
  }
}

async function inChrome(browser: Browser) {
  const throttled = async (page: Page) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttling });
    return cdp;
  };
  const newPage = async () => (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const results: Record<string, unknown> = { chrome: browser.version() };

  {
    // A thread of 100 entries, of which the page gets the newest 50.
    await using engine = await start();
    const project = await engine.project("Ridgeline", { allowAll: true });
    const thread = await engine.thread(project);
    for (let i = 1; i <= 50; i++)
      await engine.ask(thread, `Prompt ${i}`, long(`Reply ${i}`, i === 50 ? " The end." : ""));
    const at = `${engine.url}/thread/${thread.id}`;
    const page = await newPage();
    await page.goto(`${at}#token=${engine.token}`);
    await page.getByText("The end.").waitFor();
    await throttled(page);

    step("warm open");
    // Warm open: from navigation to the frame in which the end of the thread is on screen, with the scripts cached.
    const ended = `(() => {
      const view = document.querySelector("[data-view]");
      const last = [...document.querySelectorAll("[data-reply]")].at(-1);
      return view && last?.textContent.includes("The end.") && view.scrollHeight - view.scrollTop - view.clientHeight < 2 && performance.now();
    })()`;
    const opens: number[] = [];
    for (let i = 0; i <= runs.opens; i++) {
      await page.goto(at, { waitUntil: "commit" });
      const ms = (await (await page.waitForFunction(ended, null, { polling: "raf" })).jsonValue()) as number;
      if (i > 0) opens.push(ms);
    }
    results.open = opens;

    step("composer");
    // A key in the composer with 5,000 characters in it, at its end, with this thread on screen. The text is a draft,
    // which the composer takes as it is: 54 lines that name 108 files, which it colours.
    const draft = "The trail map in @index.html keeps its place on the ridge, and @src/ridge.ts holds the line.\n";
    await page.evaluate(
      `localStorage.setItem("slk-draft:thread:${thread.id}", ${JSON.stringify(draft.repeat(54).slice(0, 5000))})`,
    );
    await page.goto(at);
    const field = page.getByRole("textbox", { name: "Message" });
    await field.click();
    await page.keyboard.press("Meta+ArrowDown");
    const keys: number[] = [];
    for (let i = 0; i < runs.typing; i++)
      keys.push(...(await keyWork(page, "the trail goes on and on, ".repeat(3).slice(0, 65))));
    results.composer = keys;
    await page.evaluate(`localStorage.clear()`);
    await page.close();

    step("streams");
    // The longest frame while a reply of 911 chunks streams, 10 ms apart, at the end of a thread of 10 entries.
    // Recording begins once the reply's first heading is on screen (matching `commands` below), so the frame that
    // mounts the sent prompt is not counted as a streaming frame.
    const streams: number[][] = [];
    for (let i = 0; i < runs.streams; i++) {
      const streamed = await engine.thread(project);
      for (let p = 1; p <= 5; p++) await engine.ask(streamed, `Prompt ${p}`, long(`Reply ${p}`));
      const page = await newPage();
      await page.goto(`${engine.url}/thread/${streamed.id}#token=${engine.token}`);
      await page.getByRole("heading", { name: "Prompt 5" }).waitFor();
      await throttled(page);
      await settled(page);
      engine.provider.script({ chunks: reply(911), everyMs: 10 });
      await engine.sync.send(streamed.id, "Write it out");
      await page.locator('[data-reply="writing"]').getByRole("heading", { name: "Part 1" }).waitFor();
      await page.evaluate(recordFrames);
      await engine.row(streamed, (row) => row.state === "idle");
      await page.waitForTimeout(100);
      streams.push((await page.evaluate(stopFrames)) as number[]);
      await page.context().close();
    }
    results.streams = streams;

    step("commands");
    // The longest frame while a command prints 1,000 lines a second for 10 s (3 s in a quick run), its output open.
    const seconds = quick ? 3 : 10;
    const command = `i=0; while [ $i -lt ${seconds * 1000} ]; do echo "line $i of the output of a command that builds the journal"; i=$((i+1)); if [ $((i % 100)) -eq 0 ]; then sleep 0.094; fi; done`;
    const commands: number[][] = [];
    for (let i = 0; i < runs.commands; i++) {
      const building = await engine.thread(project);
      for (let p = 1; p <= 10; p++) await engine.ask(building, `Prompt ${p}`, long(`Reply ${p}`));
      const page = await newPage();
      await page.goto(`${engine.url}/thread/${building.id}#token=${engine.token}`);
      await page.getByRole("heading", { name: "Prompt 10" }).waitFor();
      await throttled(page);
      await settled(page);
      engine.provider.script({ chunks: [], tool: { name: "bash", args: { command } } }, { chunks: ["Built."] });
      await engine.sync.send(building.id, "Build");
      await page.locator('.activity[data-activity="working"]').waitFor();
      await page.locator(".activity > button").last().click();
      await page.locator(".output").waitFor();
      await page.evaluate(recordFrames);
      await engine.row(building, (row) => row.state === "idle");
      await page.waitForTimeout(200);
      commands.push((await page.evaluate(stopFrames)) as number[]);
      await page.context().close();
    }
    results.commands = commands;

    step("returning");
    // Back to the app: the connection is cut and cannot be made again, as a phone's in the background, and a reply
    // arrives meanwhile. 4 s later the page is told it is visible again, as when the app comes back, which makes it
    // connect at once; its next try of its own would be 2 s after that (web/sync.ts). From that moment to the frame in
    // which the reply's end is on screen.
    const way = await proxy(engine.port);
    const returns: number[] = [];
    try {
      const away = await engine.thread(project);
      await engine.ask(away, "Prompt 1", long("Reply 1"));
      const page = await newPage();
      await page.goto(`http://127.0.0.1:${way.port}/thread/${away.id}#token=${engine.token}`);
      await page.getByRole("heading", { name: "Prompt 1" }).waitFor();
      await throttled(page);
      for (let i = 0; i <= runs.returns; i++) {
        const end = `Away ${i} ends here.`;
        await page.waitForTimeout(300);
        way.refuse(true);
        way.cut();
        await engine.ask(away, `Prompt away ${i}`, long(`Away ${i}`, ` ${end}`));
        await page.waitForTimeout(4000);
        way.refuse(false);
        // In the page, by its clock: the frame in which the reply's end is in the page and the view at its end.
        const took = (await page.evaluate(`new Promise((resolve) => {
          const began = performance.now();
          document.dispatchEvent(new Event("visibilitychange"));
          const look = () => {
            const view = document.querySelector("[data-view]");
            const last = [...document.querySelectorAll("[data-reply]")].at(-1);
            const shown = last?.textContent.includes(${JSON.stringify(end)}) && view.scrollHeight - view.scrollTop - view.clientHeight < 2;
            if (shown || performance.now() - began > 2000) return resolve(shown ? performance.now() - began : null);
            requestAnimationFrame(look);
          };
          look();
        })`)) as number | null;
        // Its own next try is 2 s later: what takes longer is not the wake's.
        if (took === null) throw new Error("the page did not show the reply within 2 s of its return");
        if (i > 0) returns.push(took);
      }
      await page.context().close();
    } finally {
      way.close();
    }
    results.returns = returns;
  }

  {
    step("200 threads");
    // 200 threads in 4 projects, for the logo's menu, the switcher and the palette.
    await using engine = await start();
    const projects = [];
    for (const name of ["Ridgeline", "slk", "Atlas", "Field guide"]) projects.push(await engine.project(name));
    const words =
      "trail map journal import sign in command menu drafts keyboard shortcuts cover export light scene".split(" ");
    const pick = (i: number, n: number) =>
      Array.from({ length: n }, (_, k) => words[(i * 7 + k * 3) % words.length]).join(" ");
    let first = "";
    for (let i = 0; i < 200; i++) {
      const thread = await engine.thread(projects[i % 4]!);
      await engine.sync.updateThread(thread.id, {
        title: `${pick(i, 3)} ${i}`,
        unread: i % 5 === 0,
        pinned: i % 37 === 0,
      });
      first ||= thread.id;
    }
    const page = await newPage();
    await page.goto(`${engine.url}/thread/${first}#token=${engine.token}`);
    await page.waitForFunction(`document.querySelector('[data-slot="popover-trigger"]')`);
    await page.waitForTimeout(500);
    await throttled(page);
    const opened: Record<string, { frame: number; ms: number }[]> = { palette: [], switcher: [], menu: [] };
    const typed: Record<string, number[][]> = { palette: [], switcher: [], menu: [] };
    const dialog = '[role="dialog"] [role="listbox"]';
    // The first opening of each is not counted: the browser compiles what it runs then.
    for (let run = 0; run <= runs.menus; run++) {
      const keep = <T>(list: T[], value: T) => run > 0 && list.push(value);
      await page.locator("main").click({ position: { x: 5, y: 5 } });
      keep(opened.palette!, await frameOf(page, "Meta+k", dialog));
      keep(typed.palette!, await keyWork(page, "trail map journal 1"));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      keep(opened.switcher!, await frameOf(page, "Meta+j", dialog));
      keep(typed.switcher!, await keyWork(page, "command menu 3"));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      keep(opened.menu!, await frameOf(page, "Meta+Shift+b", '[data-slot="popover-content"] [data-row]'));
      await page.getByRole("textbox", { name: "Search threads" }).click();
      await page.waitForTimeout(200);
      keep(typed.menu!, await keyWork(page, "keyboard light 4"));
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
    results.opened = opened;
    results.typed = typed;
    await page.close();
  }
  return results as {
    chrome: string;
    open: number[];
    composer: number[];
    streams: number[][];
    commands: number[][];
    returns: number[];
    opened: Record<string, { frame: number; ms: number }[]>;
    typed: Record<string, number[][]>;
  };
}

// --- The gate of `bun run verify` ----------------------------------------------------------------------------------

if (gate) {
  // Before the tests start, so that their load is not in it. The least of 20 starts and the memory of one host,
  // against 1.5× the budgets (headroom for a noisy machine): under the tests' load the median start is near 30 ms,
  // and the least start stays under 21 ms.
  const { folder, env } = await prepared();
  const host = await launch(folder, env);
  const listened = performance.now();
  const startTimes = await starts(20, 3);
  await Bun.sleep(listened + settleMs - performance.now());
  const memory = rss(host.proc.pid);
  host.proc.kill("SIGTERM");
  await host.proc.exited;
  rmSync(folder, { recursive: true });
  const least = Math.min(...startTimes);
  const failed = [
    least > 30 && `the quickest of 20 starts took ${fixed(least)} ms, over 30 ms (1.5× the budget of 20 ms)`,
    memory > 60 && `an idle host holds ${fixed(memory)} MB, over 60 MB (1.5× the budget of 40 MB)`,
  ].filter(Boolean);
  console.log(`budgets: exec to listening ${fixed(least)} ms at least of 20, idle memory ${fixed(memory)} MB`);
  if (failed.length > 0) {
    console.error(`error: ${failed.join("; ")}. \`bun run measure\` measures it in full.`);
    process.exit(1);
  }
  process.exit(0);
}

// --- The full measurement ------------------------------------------------------------------------------------------

const commit = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: root }).stdout.toString().trim();
const dirty = Bun.spawnSync(["git", "status", "--porcelain"], { cwd: root }).stdout.toString().trim() !== "";
const machine = {
  cpu: Bun.spawnSync(["sysctl", "-n", "machdep.cpu.brand_string"]).stdout.toString().trim(),
  cores: cpus().length,
  memoryGB: Math.round(totalmem() / 1e9),
  macOS: Bun.spawnSync(["sw_vers", "-productVersion"]).stdout.toString().trim(),
  bun: Bun.version,
  load: loadavg()
    .map((load) => fixed(load, 2))
    .join(" "),
  commit: `${commit}${dirty ? " with changes" : ""}`,
  date: new Date().toISOString(),
  run: quick ? "quick" : "full",
  chrome: "",
};
console.error(
  `Measuring dist/slk (${machine.run} run) on ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGB} GB, macOS ${machine.macOS}, Bun ${machine.bun}, load ${machine.load}, at ${machine.commit}`,
);

const ms = (value: number) => `${fixed(value, 2)} ms`;

const size = statSync(binary).size;
row({
  key: "binary",
  budget: "Binary",
  limit: "< 80 MB",
  value: size / 1e6,
  measured: `${fixed(size / 1e6)} MB (${size.toLocaleString("en")} bytes)`,
  pass: size < 80e6,
  method: "dist/slk's size, 10⁶ bytes",
});

const startList = await starts(runs.starts, 5);
const startTimes = summary(startList);
row({
  key: "start",
  budget: "Cold start, exec to listening",
  limit: "< 20 ms",
  value: startTimes.p50,
  measured: `${ms(startTimes.p50)} median, ${ms(startTimes.p95)} p95, ${ms(Math.min(...startList))} least`,
  pass: startTimes.p50 < 20,
  method: `spawn to the first line, median of ${runs.starts} after 5 not counted, a data folder of one start`,
});
const leftList = await starts(runs.leftovers, 2, 3);
const leftTimes = summary(leftList);
row({
  key: "start-leftovers",
  budget: "Cold start, with 3 commands a killed host left",
  limit: "< 20 ms",
  value: leftTimes.p50,
  measured: `${ms(leftTimes.p50)} median, ${ms(leftTimes.p95)} p95`,
  pass: leftTimes.p50 < 20,
  method: `as above, 3 notes of live process groups, median of ${runs.leftovers}`,
});

const idleList = await idleMemory(runs.hosts);
const idle = summary(idleList);
row({
  key: "idle-memory",
  budget: "Idle memory, no threads",
  limit: "< 40 MB",
  value: idle.p50,
  measured: `${fixed(idle.p50)} MB median, ${fixed(idle.max)} max`,
  pass: idle.p50 < 40,
  method: `RSS ${settleMs / 1000} s after listening, ${runs.hosts} hosts, no keys`,
});

const perThread = await threadMemory(16);
row({
  key: "thread-memory",
  budget: "Each extra idle thread",
  limit: "< 3 MB",
  value: perThread,
  measured: `${fixed(perThread, 2)} MB`,
  pass: perThread < 3,
  method: `RSS growth for 16 threads, each after a turn and open in a client, ÷ 16`,
});

const stream = await streaming();
const firstToken = summary(stream.one.first);
const perChunk = summary(stream.one.rest);
const wire = summary(stream.eight.rest);
const loop = summary(stream.eight.delays);
row({
  key: "first-token",
  budget: "Engine overhead to first token",
  limit: "< 5 ms",
  value: firstToken.p50,
  measured: `${ms(firstToken.p50)} median, ${ms(firstToken.max)} max`,
  pass: firstToken.p50 < 5,
  method: `provider's write to a client's store, engine and wire, ${firstToken.n} replies`,
});
row({
  key: "chunk",
  budget: "Engine overhead per streamed chunk (p95)",
  limit: "< 2 ms",
  value: perChunk.p95,
  measured: `${ms(perChunk.p95)} p95, ${ms(perChunk.p50)} median, ${ms(perChunk.max)} max`,
  pass: perChunk.p95 < 2,
  method: `as above, 1 thread, 1 client, ${perChunk.n} chunks 10 ms apart`,
});
row({
  key: "wire",
  budget: "Chunk on the wire after the engine commits it",
  limit: "< 5 ms",
  value: wire.p95,
  measured: `${ms(wire.p95)} p95, ${ms(wire.p50)} median, ${ms(wire.max)} max`,
  pass: wire.p95 < 5,
  method: `as above, 8 threads streaming to 2 clients each, ${wire.n} chunks`,
});
row({
  key: "event-loop",
  budget: "Event-loop delay, 8 threads streaming (p99)",
  limit: "< 3 ms",
  value: loop.p99,
  measured: `${ms(loop.p99)} p99, ${ms(loop.max)} max`,
  pass: loop.p99 < 3,
  method: "lateness of a 1 ms timer in the host (SLK_TEST_LOOP), the 8 threads above",
});
const images = stream.image.map(summary);
const imageP99 = Math.max(...images.map((one) => one.p99));
const imageMax = Math.max(...images.map((one) => one.max));
finding(
  "image-loop-p99",
  imageP99,
  `Reading a picture whose fitted copy is about 4 MB beside 2 streaming threads: event-loop p99 ${images.map((one) => fixed(one.p99, 2)).join(", ")} ms and longest delay ${images.map((one) => fixed(one.max, 1)).join(", ")} ms in ${images.length} run(s) (budget 3 ms at p99)`,
);
findings.push({ key: "image-loop-max", value: imageMax, text: "" });
row({
  key: "prompt",
  budget: "System prompt of slk's own",
  limit: "< 500 tokens",
  value: stream.prompt,
  measured: `${stream.prompt} tokens`,
  pass: stream.prompt < 500,
  method: "the request's system messages, 4 characters a token",
});
row({
  key: "tokens",
  budget: "System prompt plus tool definitions",
  limit: "< 2,000 tokens",
  value: stream.tokens,
  measured: `${Math.round(stream.tokens)} tokens`,
  pass: stream.tokens < 2000,
  method: "the request's tools and system messages, 4 characters a token",
});

const sizes = scriptSizes();
row({
  key: "first-paint",
  budget: "JavaScript for first paint, brotli",
  limit: "< 100 KB",
  value: sizes.firstPaint / 1000,
  measured: `${fixed(sizes.firstPaint / 1000)} KB (${sizes.firstPaint.toLocaleString("en")} bytes)`,
  pass: sizes.firstPaint < 100_000,
  method: "the page's scripts and their imports, as sent",
});
findings.push({ key: "after-first-paint", value: sizes.afterFirstPaint, text: "" });
console.error(
  `  note  the thread's document and the composer, fetched beside the first paint: ${sizes.afterFirstPaint.toLocaleString("en")} bytes (gate 60,000)`,
);

console.error("Measuring in Chrome…");
const page = await client();
machine.chrome = page.chrome;
const open = summary(page.open);
row({
  key: "open",
  budget: "Warm open to cached transcript on screen",
  limit: "< 300 ms",
  value: open.p50,
  measured: `${fixed(open.p50)} ms median, ${fixed(open.max)} max`,
  pass: open.p50 < 300,
  method: `navigation to the frame with the end of 100 entries on screen, cached scripts, ${open.n} opens`,
});
const composer = summary(page.composer);
row({
  key: "composer",
  budget: "Composer keystroke: main-thread work (p95), 5,000 characters",
  limit: "< 8 ms",
  value: composer.p95,
  measured: `${ms(composer.p95)} p95, ${ms(composer.p50)} median, ${ms(composer.max)} max`,
  pass: composer.p95 < 8,
  method: `keydown to end of input, plus next frame's task, ${composer.n} keys 60 ms apart`,
});
// Each field on its own: pooled, the menu's slow keys would hide among the others' quick ones.
const fields = Object.entries(page.typed).map(([name, texts]) => ({ name, texts, work: summary(texts.flat()) }));
const worst = fields.reduce((one, other) => (other.work.p95 > one.work.p95 ? other : one));
row({
  key: "navigation",
  budget: "Navigation: main-thread work of a key that filters 200 threads (p95)",
  limit: "< 8 ms",
  value: worst.work.p95,
  measured: fields
    .map(({ name, work }) => `${name} ${ms(work.p95)} p95, ${ms(work.p50)} median, ${ms(work.max)} max`)
    .join("; "),
  pass: worst.work.p95 < 8,
  method: `as the composer, in the palette's, switcher's and logo menu's fields, ${fields.map(({ work }) => work.n).join(", ")} keys`,
});
finding(
  "navigation-slow-texts",
  fields.reduce((sum, { texts }) => sum + texts.filter((text) => text.some((work) => work > 8)).length, 0),
  `Typing among 200 threads: texts with a key over 8 ms, of ${worst.texts.length} typed in each field: ${fields
    .map(({ name, texts }) => {
      const slow = texts.flatMap((text) =>
        text.flatMap((work, at) => (work > 8 ? [`key ${at + 1} ${fixed(work)} ms`] : [])),
      );
      return `${name} ${texts.filter((text) => text.some((work) => work > 8)).length} (${slow.join(", ") || "none"})`;
    })
    .join("; ")}`,
);
const frames = Object.entries(page.opened).map(([name, opens]) => ({
  name,
  frame: Math.max(...opens.map((one) => one.frame)),
  ms: summary(opens.map((one) => one.ms)),
}));
const late = frames.filter((one) => one.frame > 0);
row({
  key: "menus",
  budget: "Logo menu, switcher, palette: from the key to the frame that draws them",
  limit: "one frame",
  value: Math.max(...frames.map((one) => one.frame)) + 1,
  measured: frames
    .map((one) => `${one.name} frame ${one.frame + 1}, ${fixed(one.ms.p50)} ms median, ${fixed(one.ms.max)} max`)
    .join("; "),
  pass: late.length === 0,
  method: `the latest of ${runs.menus} opens; frame 1 is the first after the key, and ms are from the key to it`,
});
finding(
  "menu-ms",
  frames.find((one) => one.name === "menu")!.ms.p50,
  `Logo menu: drawn in frame ${frames.find((one) => one.name === "menu")!.frame + 1} after the key, which begins ${fixed(frames.find((one) => one.name === "menu")!.ms.p50)} ms after it at the median: one long frame of the key's work`,
);
for (const [key, list, budget, what] of [
  [
    "stream-frame",
    page.streams,
    "Longest frame while a reply streams",
    `a reply of 911 chunks 10 ms apart, once streaming begins, ${page.streams.length} streams`,
  ],
  [
    "command-frame",
    page.commands,
    "Longest frame while a command's output streams",
    `1,000 lines a second for ${quick ? 3 : 10} s, output open, ${page.commands.length} runs`,
  ],
] as const) {
  const longest = list.map((frames) => Math.max(...frames));
  const skipped = longest.filter((frame) => frame >= 32).length;
  row({
    key,
    budget,
    limit: "< 32 ms",
    value: Math.max(...longest),
    measured: `${fixed(Math.max(...longest))} ms longest, ${fixed(summary(list.flat()).p99)} ms p99; ${skipped} of ${list.length} over 32 ms`,
    pass: skipped === 0,
    method: `requestAnimationFrame intervals from 5 s after the navigation, ${what}`,
  });
  finding(
    `${key}-skipped`,
    skipped,
    `${key === "stream-frame" ? "Reply streaming" : "Command output"}: ${skipped} of ${list.length} ${key === "stream-frame" ? "streams" : "commands"} with a frame over 32 ms; their longest frames ${longest.map((frame) => fixed(frame)).join(", ")} ms`,
  );
}
const returns = summary(page.returns);
row({
  key: "return",
  budget: "Transcript current after returning to the app",
  limit: "< 500 ms",
  value: returns.p50,
  measured: `${fixed(returns.p50)} ms median, ${fixed(returns.max)} max`,
  pass: returns.p50 < 500,
  method: `socket cut and refused 4 s, a reply meanwhile: visibilitychange to the reply in the page, ${returns.n} runs`,
});

/** Every number measured, for a closer look and for `--compare`. */
const samples = { start: startList, leftovers: leftList, idle: idleList, perThread, stream, page };

// --- The table -----------------------------------------------------------------------------------------------------

const before = compare
  ? (JSON.parse(readFileSync(compare, "utf8")) as { rows: Row[]; machine: typeof machine })
  : undefined;
const earlier = new Map(before?.rows.map((one) => [one.key, one]));
const lines = [
  `dist/slk, ${machine.run} run, ${machine.date}: ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGB} GB, macOS ${machine.macOS}, Bun ${machine.bun}, Chrome ${machine.chrome}, load ${machine.load} at the start and ${loadavg()[0]!.toFixed(2)} at the end, ${machine.commit}`,
  "Clock: performance.now() of the measuring process for the host and of the page for Chrome; memory is ps's RSS 2 s after the last event. Chrome at 4× CPU throttling. MB and KB are 10⁶ and 10³ bytes.",
  "",
  `| Budget | Limit | Measured | | Method |${before ? ` Before (${before.machine.date.slice(0, 16)}) |` : ""}`,
  `| --- | --- | --- | --- | --- |${before ? " --- |" : ""}`,
  ...rows.map((one) => {
    const old = earlier.get(one.key);
    const delta = old
      ? ` ${old.measured} (${one.value - old.value >= 0 ? "+" : ""}${fixed(one.value - old.value, 2)}) |`
      : before
        ? " |"
        : "";
    return `| ${one.budget} | ${one.limit} | ${one.measured} | ${one.pass ? "pass" : "**FAIL**"} | ${one.method} |${delta}`;
  }),
  "",
  "Findings:",
  ...findings.filter((one) => one.text).map((one) => `- ${one.text}`),
];
console.log(lines.join("\n"));
mkdirSync(join(root, ".measure"), { recursive: true });
const out = join(root, ".measure", `${machine.date.replace(/[:.]/g, "-")}${quick ? "-quick" : ""}.json`);
writeFileSync(out, `${JSON.stringify({ machine, runs, rows, findings, samples }, null, 2)}\n`);
console.log(`\nWritten to ${out}`);
if (rows.some((one) => !one.pass)) process.exit(1);
