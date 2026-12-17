// The agent's tools, with the fake provider making the calls: what each does in the thread's folder, what the model
// gets back, and how a command is bounded. Like the other tests of the host these run from source and against both
// executables. Every command runs in the folder of its test's host, and writes nowhere else.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stepsOf } from "../host/calls.ts";
import type { Thread } from "../host/contract.ts";
import { answerOf, liveOf, type ToolCall } from "../web/sync.ts";
import { start } from "./engine.ts";
import { png } from "./png.ts";
import { newFolder, until } from "./host.ts";
import type { Message, Reply } from "./provider.ts";

type Host = Awaited<ReturnType<typeof start>>;
type Tool = Extract<Reply["tool"], { name: string }>;

/** A reply that is one call of a tool. */
const call = (name: string, args: Tool["args"]): Reply => ({ chunks: [], tool: { name, args } });
const bash = (command: string, timeout?: number) =>
  call("bash", { command, description: "For the test.", ...(timeout !== undefined && { timeout }) });
/** A project whose threads run every command without asking: these tests are of what a command does. */
const allowAll = { allowAll: true };

/** Sends a prompt that the provider answers with `replies`, one for each request, and waits for the end of the work. */
async function run(host: Host, thread: Thread, ...replies: Reply[]) {
  host.provider.script(...replies);
  await host.sync.send(thread.id, "Go");
  return host.row(thread, (row) => row.state !== "working");
}

/** A message as a text: an image is its type, its width and its height, read from the header of the PNG. */
function textOf({ content }: Message): string {
  if (content === null || typeof content === "string") return content ?? "";
  return content
    .map((part) => {
      const png = /^data:image\/png;base64,(.{44})/.exec(part.image_url?.url ?? "")?.[1];
      if (!png) return part.text ?? "";
      const header = Buffer.from(png, "base64");
      return `image/png ${header.readUInt32BE(16)}x${header.readUInt32BE(20)}`;
    })
    .join("\n");
}
/** What the model got back for its tool calls, by the last request: the results in order. */
const results = (host: Host) =>
  host
    .requests()
    .at(-1)!
    .messages.filter((message) => message.role === "tool")
    .map(textOf);

/** The arguments of the last call of `plan` in a thread's view, as the page finds them. */
const lastPlan = ({ view }: Awaited<ReturnType<Host["watch"]>>) =>
  view.items
    .flatMap((item) => (item.kind === "entry" && item.entry.kind === "pi.assistant" ? item.entry.model! : []))
    .flatMap((message) => answerOf(message))
    .findLast((part) => typeof part !== "string" && part.name === "plan") as ToolCall;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Waits until the process is gone: one that was killed is there for a moment more, until the system has let go of it. */
const gone = (pid: number) =>
  until(
    () => alive(pid),
    (there) => !there,
  );

/**
 * A command that starts a child and waits far longer than any test: the child notes its process id in `child.pid`,
 * and writes the file `outlived` a second later, unless it is killed first. Killing the shell alone leaves it alive.
 */
const withChild = "(sleep 1; touch outlived) & echo $! > child.pid; echo started; sleep 60";
/** Waits for the child of `withChild` in `folder`, and returns its process id. */
async function childOf(folder: string) {
  const file = join(folder, "child.pid");
  await until(
    () => existsSync(file) && readFileSync(file, "utf8"),
    (pid) => Boolean(pid),
  );
  return Number(readFileSync(file, "utf8"));
}

/**
 * Opens the thread. `shown` waits until its view shows that the command of `withChild` has printed "started": the
 * output is then kept with the thread.
 */
async function watched(host: Host, thread: Thread) {
  const shown = Promise.withResolvers<void>();
  await host.watch(thread.id, (view) => {
    if (liveOf(view)?.tools?.[0]?.output?.includes("started")) shown.resolve();
  });
  return { shown: shown.promise };
}

test("read, write, edit and bash work in the thread's folder, and the model gets each result", async () => {
  await using host = await start();
  const project = await host.project("One", allowAll);
  const thread = await host.thread(project);
  writeFileSync(join(project.folder, "notes.txt"), "one\ntwo\nthree\n");
  const row = await run(
    host,
    thread,
    { chunks: ["I'll look."], tool: { name: "read", args: { path: "notes.txt" } } },
    call("edit", { path: "notes.txt", edits: [{ oldText: "two", newText: "2" }] }),
    call("write", { path: "made/new.txt", content: "hello\n" }),
    bash("pwd; cat notes.txt made/new.txt"),
    { chunks: ["All done."] },
  );
  expect(row).toMatchObject({ state: "idle", lastLine: "All done." });
  expect(readFileSync(join(project.folder, "notes.txt"), "utf8")).toBe("one\n2\nthree\n");
  expect(readFileSync(join(project.folder, "made/new.txt"), "utf8")).toBe("hello\n");
  // Each request carries the results of the calls before it, and the last one all four.
  expect(
    host.requests().map((request) => request.messages.filter((message) => message.role === "tool").length),
  ).toEqual([0, 1, 2, 3, 4]);
  expect(results(host)).toEqual([
    "one\ntwo\nthree\n",
    "Successfully replaced 1 block(s) in notes.txt.",
    "Successfully wrote to made/new.txt",
    `${realpathSync(project.folder)}\none\n2\nthree\nhello\n`,
  ]);
  // The thread keeps the folder it was created with.
  await host.sync.updateProject(project.id, { folder: host.folder });
  await run(host, thread, bash("pwd"), { chunks: ["Still there."] });
  expect(results(host).at(-1)).toBe(`${realpathSync(project.folder)}\n`);
});

test("a call that fails gives the model the error, and the work goes on", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project("One", allowAll));
  const row = await run(
    host,
    thread,
    call("read", { path: "missing.txt" }),
    call("edit", { path: "missing.txt", edits: [{ oldText: "a", newText: "b" }] }),
    bash("echo before; exit 3"),
    call("fly", {}),
    { chunks: ["I could not."] },
  );
  expect(row).toMatchObject({ state: "idle", lastLine: "I could not." });
  const [read, edit, command, unknown] = results(host);
  expect(read).toContain("[error] ENOENT: no such file or directory");
  expect(edit).toContain("[error] Could not edit file: missing.txt");
  expect(command).toBe("before\n\n<harness>\n[error] Command exited with code 3\n</harness>");
  expect(unknown).toContain("[error] Tool fly is not available");
});

test("a plan is kept with its reply, without asking, and outlives a stop and the host", async () => {
  await using first = await start();
  // Not "Allow all": a plan touches nothing.
  const thread = await first.thread(await first.project("One"));
  const steps = [
    { title: "Read the notes", state: "done" },
    { title: "Build the entry view", state: "active", file: "src/entry.ts" },
    { title: "Test it", state: "open" },
  ];
  const held = Promise.withResolvers<void>();
  const bad = [call("plan", { steps: [] }), call("plan", { steps: [{ title: " ", state: "open" }] })];
  first.provider.script(...bad, call("plan", { steps }), { chunks: ["I begin", held.promise] });
  await first.sync.send(thread.id, "Build it");
  await until(
    () => first.requests().length,
    (asked) => asked === 4,
  );
  const [empty, untitled, shown] = results(first);
  for (const refused of [empty, untitled]) expect(refused).toContain("[error] ");
  expect(shown).toBe("Shown.");
  await first.sync.stopThread(thread.id);
  await first.row(thread, (row) => row.state === "stopped");
  held.resolve();
  await first.stop({ keep: true });
  await using second = await start({ folder: first.folder });
  const { args } = lastPlan(await second.watch(thread.id));
  expect(stepsOf(args)).toEqual([
    { title: "Read the notes", state: "done", file: null },
    { title: "Build the entry view", state: "active", file: "src/entry.ts" },
    { title: "Test it", state: "open", file: null },
  ]);
});

test("the model is told the tools in less than 2,000 tokens, with slk's own prompt", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project("One", allowAll));
  await host.ask(thread, "Hello", "Hi.");
  const [request] = host.requests();
  expect((request!.tools as { function: { name: string } }[]).map((tool) => tool.function.name)).toEqual([
    "read",
    "write",
    "edit",
    "bash",
    "ask_user",
    "plan",
    "skill",
    "web_search",
    "web_fetch",
  ]);
  // Without an AGENTS.md or a skill of the user's, the system message is slk's own prompt alone: the lines on style,
  // then the list of skills with slk's own, house-style.
  const prompt = request!.messages.filter((message) => message.role === "system");
  expect(prompt).toHaveLength(1);
  expect(textOf(prompt[0]!)).toMatch(/^slk shows your replies as Markdown\.[\s\S]*\n- house-style: [^\n]+$/);
  // An estimate, as the budget is one: four characters are a token.
  const own = (JSON.stringify(prompt).length - 2) / 4;
  const tokens = (JSON.stringify(request!.tools).length + JSON.stringify(prompt).length - 2) / 4;
  console.log(`tokens: slk's own prompt ${own}, with the tools ${tokens}`);
  expect(own).toBeLessThan(500);
  expect(tokens).toBeGreaterThan(500);
  expect(tokens).toBeLessThan(2000);
});

test("web_search and web_fetch ask the thread's model, with the provider's own tool, and give the model its answer", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project("One"));
  const row = await run(
    host,
    thread,
    call("web_search", { query: "bun latest version" }),
    { chunks: ["Bun 9 is out.\n- Bun blog: https://bun.sh/blog"] },
    call("web_fetch", { url: "https://bun.sh/blog", prompt: "The date" }),
    { chunks: ["2026-12-01"] },
    call("web_fetch", { url: "file:///etc/passwd" }),
    { chunks: ["Done."] },
  );
  expect(row.state).toBe("idle");
  const [, search, , fetch] = host.requests();
  // A request of its own: no tool of slk's, the provider's one, and the query or the page with what to find.
  expect(search!.tools).toEqual([{ type: "openrouter:web_search" }, { type: "openrouter:web_fetch" }]);
  expect(search!.messages.map((message) => message.role)).toEqual(["system", "user"]);
  expect(textOf(search!.messages[0]!)).toContain("Search the web");
  expect(textOf(search!.messages[1]!)).toBe("bun latest version");
  expect(fetch!.tools).toEqual([{ type: "openrouter:web_fetch" }]);
  expect(textOf(fetch!.messages[1]!)).toBe("URL: https://bun.sh/blog\n\nThe date");
  // No request for an address that is not of the web.
  expect(host.requests()).toHaveLength(6);
  expect(results(host)).toEqual([
    "Bun 9 is out.\n- Bun blog: https://bun.sh/blog",
    "2026-12-01",
    expect.stringContaining("The URL must be http or https."),
  ]);
});

test("a web call asks for a low effort, whatever the thread's: a model that thinks long makes a search take minutes", async () => {
  await using host = await start();
  const model = { provider: "fake", id: "thinking" };
  const thread = await host.thread(await host.project("One"), model);
  host.provider.script(
    { model: "thinking", ...call("web_search", { query: "zig" }) },
    { model: "thinking", chunks: ["Zig 0.17.1."] },
    { model: "thinking", chunks: ["Done."] },
  );
  await host.sync.send(thread.id, "Go");
  await host.row(thread, (row) => row.state !== "working");
  // Not the title's request, which can come before or after the reply's end, whenever the thread is first done.
  const calls = (host.provider.requests as { reasoning_effort?: string; tools?: unknown[] }[]).filter(
    (request) => !JSON.stringify(request).includes("Write a title of at most six words"),
  );
  const efforts = calls.map((request) => [
    (request.tools as { type: string }[] | undefined)?.[0]?.type.startsWith("openrouter:") ? "web" : "thread",
    request.reasoning_effort,
  ]);
  expect(efforts).toEqual([
    ["thread", "medium"],
    ["web", "low"],
    ["thread", "medium"],
  ]);
});

test("a web call that the provider refuses fails with the provider's reason, without its secrets", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project("One"));
  const row = await run(
    host,
    thread,
    call("web_search", { query: "anything" }),
    { chunks: [], error: { status: 400, message: "Web search is off for key sk-ant-api03-abcdefghijklmnop" } },
    { chunks: ["Done."] },
  );
  expect(row.state).toBe("idle");
  const [result] = results(host);
  expect(result).toContain("Web search is off for key");
  expect(result).not.toContain("abcdefghijklmnop");
});

test("the model is told how long a command may run: 2 minutes, or as long as its call asks, up to 10", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project("One", allowAll));
  await host.ask(thread, "Hello", "Hi.");
  const told = JSON.stringify((host.requests()[0]!.tools as { function: { name: string } }[])[3]);
  expect(told).toContain("Seconds until it is killed (default 120, at most 600)");
});

test("a command is killed when its time is up: the usual time, the time its call asks for, and never more than the most", async () => {
  await using host = await start({ commandLimits: [0.4, 0.8] });
  const thread = await host.thread(await host.project("One", allowAll));
  const began = performance.now();
  await run(host, thread, bash("echo a; sleep 30"), bash("echo b; sleep 30", 0.1), bash("echo c; sleep 30", 500), {
    chunks: ["They all ran out of time."],
  });
  expect(results(host)).toEqual([
    "a\n\n<harness>\n[error] Command timed out after 0.4 seconds\n</harness>",
    "b\n\n<harness>\n[error] Command timed out after 0.1 seconds\n</harness>",
    "c\n\n<harness>\n[error] Command timed out after 0.8 seconds\n</harness>",
  ]);
  // The three limits are 1.3 s together. Each command would run for 30 s.
  const took = performance.now() - began;
  expect(took).toBeGreaterThan(1200);
  expect(took).toBeLessThan(10_000);
});

test("when its time is up, the command's whole process group is killed", async () => {
  await using host = await start({ commandLimits: [0.3, 0.3] });
  const project = await host.project("One", allowAll);
  const thread = await host.thread(project);
  await run(host, thread, bash(withChild), { chunks: ["It ran out of time."] });
  expect(results(host)).toEqual(["started\n\n<harness>\n[error] Command timed out after 0.3 seconds\n</harness>"]);
  // The child the command started is gone with it, and so never writes its file.
  await gone(await childOf(project.folder));
  await Bun.sleep(1200);
  expect(existsSync(join(project.folder, "outlived"))).toBe(false);
});

test("a command that ends takes what it left in the background with it", async () => {
  await using host = await start();
  const project = await host.project("One", allowAll);
  const thread = await host.thread(project);
  // The shell ends at once, and its child would write its file a second later.
  await run(host, thread, bash("(sleep 1; touch outlived) & echo $! > child.pid; echo started"), {
    chunks: ["It is done."],
  });
  expect(results(host)).toEqual(["started\n"]);
  await gone(await childOf(project.folder));
  await Bun.sleep(1200);
  expect(existsSync(join(project.folder, "outlived"))).toBe(false);
});

test("stop kills the command's whole process group", async () => {
  await using host = await start();
  const project = await host.project("One", allowAll);
  const thread = await host.thread(project);
  host.provider.script(bash(withChild));
  const { shown } = await watched(host, thread);
  await host.sync.send(thread.id, "Go");
  const child = await childOf(project.folder);
  expect(alive(child)).toBe(true);
  // What a command has printed is kept every tenth of a second, and a call that is stopped has what was kept.
  await shown;
  await host.sync.stopThread(thread.id);
  expect((await host.row(thread, (row) => row.state !== "working")).state).toBe("stopped");
  await gone(child);
  await Bun.sleep(1200);
  expect(existsSync(join(project.folder, "outlived"))).toBe(false);
  // The next prompt tells the model how the call ended.
  await run(host, thread, { chunks: ["I see."] });
  expect(results(host)).toEqual(["started\n\n<harness>\n[error] Tool bash was aborted\n</harness>"]);
});

test("closing the host kills a command that runs, and the next start tells the model that the call was cut off", async () => {
  await using first = await start();
  const project = await first.project("One", allowAll);
  const thread = await first.thread(project);
  first.provider.script(bash(withChild));
  const { shown } = await watched(first, thread);
  await first.sync.send(thread.id, "Go");
  const child = await childOf(project.folder);
  await shown;
  expect(await first.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
  await gone(child);

  // The command is not run again: the model gets what there was of it, and decides.
  await using second = await start({ folder: first.folder, replies: [{ chunks: ["I see."] }] });
  expect((await second.row(thread, (row) => row.state === "idle")).lastLine).toBe("I see.");
  expect(results(second)).toEqual([
    "started\n\n<harness>\n[error] Tool bash was interrupted and may have partially run\n</harness>",
  ]);
  expect(await childOf(project.folder)).toBe(child);
  expect(existsSync(join(project.folder, "outlived"))).toBe(false);
});

test("a command that waits for input gets none", async () => {
  await using host = await start({ commandLimits: [5, 5] });
  const thread = await host.thread(await host.project("One", allowAll));
  const began = performance.now();
  await run(host, thread, bash('read line; echo "line: [$line]"; cat; echo end'), { chunks: ["Nothing to read."] });
  // Its input is empty, so it reads the end at once and does not wait for its time to be up.
  expect(results(host)).toEqual(["line: []\nend\n"]);
  expect(performance.now() - began).toBeLessThan(4000);
});

test("the model gets the end of a long output, and is told that the rest was dropped and where all of it is", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project("One", allowAll));
  await run(host, thread, bash('for i in $(seq 1 30000); do echo "line $i of the output"; done'), {
    chunks: ["Long."],
  });
  const [result] = results(host);
  const [output, note] = result!.split("\n<harness>\n");
  // The last 2,000 lines, which are less than 50 KB.
  expect(output!.split("\n").slice(0, 2)).toEqual(["line 28001 of the output", "line 28002 of the output"]);
  expect(output!.endsWith("line 30000 of the output\n")).toBe(true);
  const [, file] =
    /^\[info\] Full output: (\S+)\n\[warn\] Output truncated to its end: 28000 lines, \d+ bytes dropped\n<\/harness>$/.exec(
      note!,
    )!;
  expect(readFileSync(file!, "utf8").split("\n").length).toBe(30001);
  // The file is the host's own temporary one, which the tests keep in the host's folder.
  expect(file!.startsWith(host.folder) || realpathSync(file!).startsWith(realpathSync(host.folder))).toBe(true);
});

test("two threads run commands at the same time, and neither gets the other's output", async () => {
  await using host = await start();
  const project = await host.project("One", allowAll);
  const names = ["first", "second"];
  const threads = [await host.thread(project), await host.thread(project)];
  const lines = (name: string) => Array.from({ length: 40 }, (_, index) => `${name} ${index + 1}\n`).join("");
  // What each thread's view shows of the command's output while it runs.
  const shown: string[][] = [[], []];
  for (const [index, thread] of threads.entries()) {
    await host.watch(thread.id, (view) => {
      const output = liveOf(view)?.tools?.[0]?.output;
      if (output !== undefined) shown[index]!.push(output);
    });
  }
  for (const [index, thread] of threads.entries()) {
    // Each command prints its first line, and goes on when the file `go` is there.
    const name = names[index]!;
    host.provider.script(
      bash(
        `echo "${name} 1"; while [ ! -e go ]; do sleep 0.02; done; for i in $(seq 2 40); do echo "${name} $i"; done`,
      ),
    );
    await host.sync.send(thread.id, name);
    // The provider answers a request with the next reply, so the second thread asks once the first has its call.
    await until(
      () => host.requests().length,
      (count) => count > index,
    );
  }
  // Both run now: each has shown its first line, and neither can end before the other has.
  for (const index of [0, 1]) {
    await until(
      () => shown[index]!.at(-1),
      (output) => output === `${names[index]} 1\n`,
    );
  }
  for (const thread of host.threads()) expect(thread.state).toBe("working");
  host.provider.script({ chunks: ["Counted."] }, { chunks: ["Counted."] });
  writeFileSync(join(project.folder, "go"), "");
  for (const thread of threads) await host.row(thread, (row) => row.state === "idle");
  for (const [index, name] of names.entries()) {
    const request = host
      .requests()
      .findLast((request) => request.messages.find((message) => message.role === "user")!.content === name)!;
    expect(request.messages.filter((message) => message.role === "tool").map(textOf)).toEqual([lines(name)]);
    // Every step that was shown was a beginning of this thread's own output.
    for (const output of shown[index]!) expect(lines(name).startsWith(output)).toBe(true);
  }
});

test("an image the agent reads is fitted to the model's limits in a worker thread, and the model gets it", async () => {
  // How late the host's own 1 ms timer fired meanwhile (SLK_TEST_LOOP, host/main.ts): the main thread's stalls, as the
  // host sees them, and not the time a request takes to and from this process, which the machine's load stretches.
  const folder = newFolder();
  const loop = join(folder, "loop.json");
  // An executable finds the worker and the WebAssembly in itself: it cannot read the folder they were built from.
  await using host = await start({
    folder,
    unreadable: process.env.SLK_BINARY ? [join(import.meta.dir, "../node_modules")] : undefined,
    env: { SLK_TEST_LOOP: loop },
  });
  const delays = async () => {
    rmSync(loop, { force: true });
    process.kill(host.pid, "SIGUSR2");
    await until(() => existsSync(loop), Boolean);
    return JSON.parse(readFileSync(loop, "utf8")) as number[];
  };
  const project = await host.project("One", allowAll);
  const thread = await host.thread(project);
  // 24 megapixels: fitting it takes the worker more than 100 ms.
  writeFileSync(join(project.folder, "photo.png"), png(6000, 4000));
  await delays();
  const row = await run(host, thread, call("read", { path: "photo.png" }), { chunks: ["A gradient."] });
  const during = await delays();
  expect(during.length).toBeGreaterThan(10);
  const slowest = Math.max(...during);
  expect(row.state).toBe("idle");
  expect(host.conversations().at(-1)!.slice(2).map(textOf)).toEqual([
    "<harness>\n[info] Read image file [image/png]. Resized from 6000x4000 to 2000x1333. Multiply coordinates by 3.00 to map them to the original.\n</harness>",
    "Attached image(s) from tool result:\nimage/png 2000x1333",
  ]);
  // Fitted on the main thread, the picture holds it up for more than 100 ms, where it is late by 2 to 12 ms here. And slk
  // has no such path: without its worker the read fails (host/images.ts).
  expect(slowest).toBeLessThan(80);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});
