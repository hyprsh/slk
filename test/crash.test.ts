// A host that is killed (`kill -9`) and started again: what it was doing goes on by
// itself, a command it ran is not run again and what that command started is ended, and work that keeps killing it
// ends. Like the other tests of the host these run from source and against both executables. Every command runs in
// the folder of its test's host, and every process a test starts is gone at its end.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PermissionAsk, Thread } from "../host/contract.ts";
import { liveOf, type TranscriptView } from "../web/sync.ts";
import { documentOf } from "../web/transcript.ts";
import { docs, partial, start, transcript } from "./engine.ts";
import { startHost, until, when } from "./host.ts";
import { png } from "./png.ts";
import type { Message, Reply } from "./provider.ts";

type Host = Awaited<ReturnType<typeof start>>;

/** A model's retry waits this long, not 2 seconds: a host that is killed during a request has it asked again. */
const quick = { SLK_TEST_RETRY_MS: "20" };

const bash = (command: string): Reply => ({
  chunks: [],
  tool: { name: "bash", args: { command, description: "For the test." } },
});
/** A reply that never ends. */
const endless = (): Reply => ({ chunks: ["Working", new Promise(() => {})] });

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Waits until the process is gone: one that was killed is there for a moment more. */
const gone = (pid: number) =>
  until(
    () => alive(pid),
    (there) => !there,
  );

/** Opens a thread, and returns what reads its newest view. */
async function open(host: Host, thread: Thread) {
  const opened = host.sync.open(thread.id);
  await when(opened, (copy) => copy.view !== undefined);
  return () => opened.get().view as TranscriptView;
}

/** What the model got back for its tool calls, by the last request. */
const results = (host: Host) =>
  host
    .requests()
    .at(-1)!
    .messages.filter((message: Message) => message.role === "tool")
    .map((message: Message) => String(message.content));

test("a reply that a killed host was writing is finished by itself at the next start", async () => {
  await using first = await start({ env: quick });
  const thread = await first.thread(await first.project());
  const view = await open(first, thread);
  first.provider.script(endless());
  await first.sync.send(thread.id, "Hello");
  await until(
    () => partial(view()),
    (text) => text === "Working",
  );
  // What was written of a reply is stored within a second.
  await Bun.sleep(1200);
  expect((await first.stop({ keep: true, crash: true })).exitCode).not.toBe(0);

  await using second = await start({ folder: first.folder, env: quick, replies: [{ chunks: ["Hi, at last."] }] });
  const row = await second.row(thread, (row) => row.state === "idle");
  expect(row).toMatchObject({ unread: true, lastLine: "Hi, at last.", title: "Hello" });
  expect(second.conversations()).toEqual([[{ role: "user", content: "Hello" }]]);
  // The thread shows the reply that was finished, in place of what the killed host had of it.
  const again = await open(second, thread);
  await until(
    () => documentOf(again()).items.at(-1),
    (item) => item?.kind === "reply" && item.state === "done",
  );
  expect(documentOf(again()).items.map((item) => (item.kind === "reply" ? item.text : item.kind))).toEqual([
    "prompt",
    "Hi, at last.",
  ]);
  // The thread holds both answers.
  expect(transcript(again())).toEqual(["Hello", "Working", "Hi, at last."]);
});

test("a command that a killed host ran is not run again: the model is told, with its output, and what it started is ended", async () => {
  await using first = await start({ env: quick });
  const project = await first.project("One", { allowAll: true });
  const thread = await first.thread(project);
  const view = await open(first, thread);
  // The command notes that it ran, and starts a child that would outlive it.
  first.provider.script(
    bash("echo ran >> runs; echo $$ > shell.pid; sleep 60 & echo $! > child.pid; echo started; sleep 60"),
  );
  await first.sync.send(thread.id, "Go");
  await until(
    () => liveOf(view())?.tools?.[0]?.output ?? "",
    (output) => output.includes("started"),
  );
  const [shell, child] = ["shell.pid", "child.pid"].map((name) =>
    Number(readFileSync(join(project.folder, name), "utf8")),
  );
  try {
    // What a command printed is stored within a second.
    await Bun.sleep(1200);
    expect((await first.stop({ keep: true, crash: true })).exitCode).not.toBe(0);
    // Nothing ended them: the host that would have was killed.
    expect([alive(shell!), alive(child!)]).toEqual([true, true]);
    expect(readdirSync(join(first.home, "running"))).toEqual([String(shell)]);
  } catch (error) {
    process.kill(-shell!, "SIGKILL");
    throw error;
  }

  await using second = await start({ folder: first.folder, env: quick, replies: [{ chunks: ["I see."] }] });
  // The next start ended them before it ran anything.
  await gone(shell!);
  await gone(child!);
  expect(readdirSync(join(second.home, "running"))).toEqual([]);
  expect((await second.row(thread, (row) => row.state === "idle")).lastLine).toBe("I see.");
  expect(results(second)).toEqual([
    "started\n\n<harness>\n[error] Tool bash was interrupted and may have partially run\n</harness>",
  ]);
  expect(readFileSync(join(project.folder, "runs"), "utf8")).toBe("ran\n");
});

test("a command that ends leaves no note, and a note of another process than the command's is left alone", async () => {
  await using first = await start();
  const thread = await first.thread(await first.project("One", { allowAll: true }));
  first.provider.script(bash("echo done"), { chunks: ["Done."] });
  await first.sync.send(thread.id, "Go");
  await first.row(thread, (row) => row.state === "idle");
  const notes = join(first.home, "running");
  expect(readdirSync(notes)).toEqual([]);
  expect(await first.stop({ keep: true })).toMatchObject({ exitCode: 0 });

  // Processes of the test's own, each a group of its own, as a command's shell is.
  const started = Array.from({ length: 3 }, () => spawn("sleep", ["60"], { detached: true, stdio: "ignore" }));
  try {
    const [command, other, elsewhere] = started.map((proc) => proc.pid!);
    // The id of a process that has ended.
    const ended = Bun.spawn(["true"]);
    await ended.exited;
    // A host that has ended noted them: one as it began, one an hour before it began, which is another process that
    // has the id of a command's that ended. And a host that runs noted the third.
    const now = Date.now();
    writeFileSync(join(notes, String(command)), `${ended.pid} ${now}`);
    writeFileSync(join(notes, String(other)), `${ended.pid} ${now - 3_600_000}`);
    writeFileSync(join(notes, String(elsewhere)), `${process.pid} ${now}`);
    // And a process that is not there.
    writeFileSync(join(notes, String(ended.pid)), `${ended.pid} ${now}`);

    await using second = await start({ folder: first.folder });
    await gone(command!);
    expect([alive(other!), alive(elsewhere!)]).toEqual([true, true]);
    // The notes of the host that runs are its own.
    expect(readdirSync(join(second.home, "running"))).toEqual([String(elsewhere)]);
  } finally {
    for (const proc of started) proc.kill("SIGKILL");
  }
});

/**
 * The read's task as the database of a running host has it: its status and how often crashes cut it off. Read with a
 * connection of its own that writes nothing.
 */
function storedRead(file: string) {
  const database = new Database(file);
  try {
    database.exec("PRAGMA query_only = 1");
    return database
      .query<{ status: string; restarts: number | null }, []>(
        "SELECT status, json_extract(record, '$.restarts') AS restarts FROM tasks WHERE kind = 'pi.tool' ORDER BY id DESC LIMIT 1",
      )
      .get();
  } finally {
    database.close();
  }
}

/**
 * Waits until a host whose image worker waits (SLK_TEST_IMAGE_DELAY_MS) can be killed so that the next start counts
 * one more cut of its read: the read has reached the worker, after which it commits nothing until the picture is
 * prepared, and the database has it running with the cuts so far. pi-durable counts a cut only of a task stored as
 * running, and starts the count over when a task commits a new state after a restart (#51).
 */
async function killable(host: { home: string; printed(text: string): Promise<unknown> }, cuts = 0) {
  await host.printed("slk: test: preparing a picture");
  await until(
    () => storedRead(join(host.home, "slk.db")),
    (read) => read?.status === "running" && (read.restarts ?? 0) === cuts,
  );
}

/** The address of a provider for a host that is killed before it asks one: nothing listens there. */
const unreachable = "http://127.0.0.1:9";

test("a read that a killed host was doing runs again, and one that keeps killing the host ends after the restart limit", async () => {
  await using first = await start({ env: quick });
  const project = await first.project();
  // 48 megapixels: fitting it takes the worker some hundred milliseconds, in which the host is killed.
  writeFileSync(join(project.folder, "photo.png"), png(8000, 6000));
  const thread = await first.thread(project);
  const view = await open(first, thread);
  const reading = () =>
    until(
      () => liveOf(view())?.tools?.[0]?.status,
      (status) => status === "running",
    );
  const read: Reply = { chunks: [], tool: { name: "read", args: { path: "photo.png" } } };
  first.provider.script(read);
  await first.sync.send(thread.id, "Look");
  await reading();
  await first.stop({ keep: true, crash: true });

  // It runs again, and the model gets the picture.
  await using second = await start({ folder: first.folder, env: quick, replies: [{ chunks: ["A gradient."] }] });
  expect((await second.row(thread, (row) => row.state === "idle")).lastLine).toBe("A gradient.");
  expect(results(second)).toEqual([
    "<harness>\n[info] Read image file [image/png]. Resized from 8000x6000 to 2000x1500. Multiply coordinates by 4.00 to map them to the original.\n</harness>",
  ]);

  await second.stop({ keep: true });

  // Killed while it reads, five times in a row: pi-durable's limit. The next start runs it no more, and tells the
  // model, which goes on. Every host from here has an image worker that waits a minute before the picture, so that
  // under any load the read is still under way when the host is killed; and it is killed once the database has the
  // read running, or the next start would not count it (#51).
  const slow = { ...quick, SLK_TEST_IMAGE_DELAY_MS: "60000" };
  await using third = await start({ folder: first.folder, env: slow, replies: [read] });
  await third.sync.send(thread.id, "Look again");
  await killable(third);
  await third.stop({ keep: true, crash: true });
  for (let cut = 2; cut <= 5; cut++) {
    // It reads again as the host starts, and is killed before it is done, with the count so far.
    await using host = await startHost({
      folder: first.folder,
      env: slow,
      engine: { provider: unreachable, title: false },
    });
    await killable(host, cut - 1);
    await host.stop({ keep: true, crash: true });
  }
  await using last = await start({ folder: first.folder, env: quick, replies: [{ chunks: ["I see."] }] });
  expect((await last.row(thread, (row) => row.state === "idle")).lastLine).toBe("I see.");
  expect(results(last).at(-1)).toBe(
    "<harness>\n[error] Tool read was interrupted 5 times in a row; it is not run again\n</harness>",
  );
  // Six hosts one after the other, each started and stopped: under the load of the whole suite that is more than the
  // usual 5 s.
}, 30_000);

test("a permission that waited when the host was killed still waits, and runs once when allowed", async () => {
  await using first = await start({ env: quick });
  const project = await first.project();
  const thread = await first.thread(project);
  const view = await open(first, thread);
  first.provider.script(bash("echo x >> allowed"));
  await first.sync.send(thread.id, "Go");
  const asked = () =>
    view().items.flatMap((item) =>
      item.kind === "entry" && item.entry.kind === "slk.permission"
        ? [{ ...(item.entry.data as PermissionAsk), id: Number(item.entry.id) }]
        : [],
    );
  const [ask] = await until(asked, (asks) => asks.length === 1);
  await first.row(thread, (row) => row.state === "waiting");
  expect((await first.stop({ keep: true, crash: true })).exitCode).not.toBe(0);

  await using second = await start({ folder: first.folder, env: quick, replies: [{ chunks: ["Done."] }] });
  expect(second.threads()[0]).toMatchObject({ state: "waiting", waitsFor: ["permission"] });
  await Bun.sleep(200);
  expect(existsSync(join(project.folder, "allowed"))).toBe(false);
  await second.sync.decide(thread.id, ask!.id, "once");
  expect((await second.row(thread, (row) => row.state === "idle")).lastLine).toBe("Done.");
  expect(readFileSync(join(project.folder, "allowed"), "utf8")).toBe("x\n");
});

test("a reply whose request keeps killing the host ends after the retries, and the thread has failed", async () => {
  await using first = await start({ env: quick, replies: [endless()] });
  const thread = await first.thread(await first.project());
  await first.sync.send(thread.id, "Hello");
  let host = first;
  // Each host is killed while the model answers: the first request, and the three retries.
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      await until(
        () => host.requests().length,
        (count) => count === 1,
      );
    } finally {
      await host.stop({ keep: true, crash: true });
      if (attempt > 1) await host.provider.stop();
    }
    host = await start({ folder: first.folder, env: quick, replies: [endless()] });
  }
  await using last = host;
  // The last start asks no more, and the thread fails.
  const row = await last.row(thread, (row) => row.state !== "working");
  expect(row.state).toBe("failed");
  const view = await open(last, thread);
  expect(docs(view())["pi.live"].runFailure).toMatchObject({ reason: "interrupted" });
  expect(documentOf(view()).items.at(-1)).toMatchObject({ kind: "reply", state: "failed" });
  await Bun.sleep(100);
  expect(last.requests()).toEqual([]);
});
