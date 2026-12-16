// The permissions, with the fake provider making the calls: what runs without asking, what
// asks, what is refused, and the ways around each. Like the other tests of the host these run from source and against
// both executables. Every file and every command stays in the folder of its test's host: what is "outside" here is
// outside the project's folder and inside the host's.
import { expect, test } from "bun:test";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeOf } from "../host/change.ts";
import type { PermissionAsk, PermissionDecision, Thread, ThreadState } from "../host/contract.ts";
import type { TranscriptView } from "../web/sync.ts";
import { refused, start } from "./engine.ts";
import { until, when } from "./host.ts";
import type { Reply } from "./provider.ts";

type Host = Awaited<ReturnType<typeof start>>;
type Tool = Extract<Reply["tool"], { name: string }>;

/** A reply that is one call of a tool. */
const call = (name: string, args: Tool["args"]): Reply => ({ chunks: [], tool: { name, args } });
const bash = (command: string, description = "For the test.") => call("bash", { command, description });
const read = (path: string) => call("read", { path });
const write = (path: string, content = "written\n") => call("write", { path, content });
const edit = (path: string, oldText: string, newText: string) => call("edit", { path, edits: [{ oldText, newText }] });
const done: Reply = { chunks: ["Done."] };
/** One answer of the model that makes all these calls, which pi-durable then runs at the same time. */
const together = (...calls: Reply[]): Reply => ({ chunks: [], tool: calls.map((reply) => reply.tool as Tool) });

/** The permissions a view holds: what was asked, with the id that an answer names, oldest first. */
type Asked = PermissionAsk & { id: number };
const askedIn = (view: TranscriptView): Asked[] =>
  view.items.flatMap((item) =>
    item.kind === "entry" && item.entry.kind === "slk.permission"
      ? [{ ...(item.entry.data as unknown as PermissionAsk), id: Number(item.entry.id) }]
      : [],
  );
/** How they were decided, oldest first. */
const decidedIn = (view: TranscriptView): PermissionDecision[] =>
  view.items.flatMap((item) =>
    item.kind === "entry" && item.entry.kind === "slk.decision"
      ? [item.entry.data as unknown as PermissionDecision]
      : [],
  );

/**
 * Opens a thread. `asked` waits until that many permissions were asked in it, and returns them all; `states` are the
 * states its row went through since.
 */
async function open(host: Host, thread: Thread) {
  const opened = host.sync.open(thread.id);
  await when(opened, (copy) => copy.view !== undefined);
  const states: ThreadState[] = [];
  const note = () => {
    const state = host.sync.threads.get().find((row) => row.id === thread.id)?.state;
    if (state !== undefined && state !== states.at(-1)) states.push(state);
  };
  note();
  host.sync.threads.subscribe(note);
  return {
    states,
    get view() {
      return opened.get().view!;
    },
    asks: () => askedIn(opened.get().view!),
    decisions: () => decidedIn(opened.get().view!),
    async asked(count: number) {
      await when(opened, (copy) => askedIn(copy.view!).length >= count);
      return askedIn(opened.get().view!);
    },
  };
}

/** Sends a prompt that the provider answers with `replies`, one for each request. */
async function send(host: Host, thread: Thread, ...replies: Reply[]) {
  host.provider.script(...replies);
  await host.sync.send(thread.id, "Go");
}
/** And waits until the thread works no longer: it is done, or it waits. */
async function run(host: Host, thread: Thread, ...replies: Reply[]) {
  await send(host, thread, ...replies);
  return host.row(thread, (row) => row.state !== "working");
}
const idle = (host: Host, thread: Thread) => host.row(thread, (row) => row.state === "idle");

/** What the model got back for its tool calls, by the last request: the results in order. */
const results = (host: Host) =>
  host
    .requests()
    .at(-1)!
    .messages.filter((message) => message.role === "tool")
    .map((message) => String(message.content));
/** Everything the provider was sent, as one text: what a secret must not be in. */
const sent = (host: Host) => JSON.stringify(host.provider.requests);

const lines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").length - 1 : 0);
/** Whether names are compared without their case in `folder`, as on a Mac's disk. */
const caseless = (folder: string) => existsSync(folder.toUpperCase()) && existsSync(folder.toLowerCase());

const wasDeclined = "<harness>\n[error] Tool call blocked: The user declined this call. It was not run.\n</harness>";
const notAvailable =
  "<harness>\n[error] Tool call blocked: This path is not available: it is in slk's own data folder, which the agent's tools do not reach.\n</harness>";
const notWaiting = "This permission is not waiting for an answer.";

test("read, write and edit never ask inside the thread's folder, by whatever path", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  writeFileSync(join(folder, "notes.txt"), "one\n");
  mkdirSync(join(folder, "sub"));
  // Links that stay inside: to a file, and to a folder.
  symlinkSync("notes.txt", join(folder, "same"));
  symlinkSync(join(folder, "sub"), join(folder, "there"));
  const reads = [
    "notes.txt",
    "./notes.txt",
    "sub/../notes.txt",
    "notes.txt/",
    "@notes.txt",
    join(folder, "notes.txt"),
    // The host's home is the folder the project's folder is in.
    "~/One/notes.txt",
    `file://${join(folder, "notes.txt")}`,
    "same",
    "there/../notes.txt",
    // The same file by a name in another case, where the disk takes it for the same.
    ...(caseless(folder) ? ["NOTES.TXT", join(folder.toUpperCase(), "notes.txt")] : []),
  ];
  const row = await run(
    host,
    thread,
    ...reads.map(read),
    write("made/deep/new.txt"),
    write("there/through.txt"),
    write(join(folder, "absolute.txt")),
    edit("same", "one", "1"),
    read("made/deep/new.txt"),
    done,
  );
  expect(row).toMatchObject({ state: "idle", lastLine: "Done.", waitsFor: [] });
  // Nothing was asked, and the thread never waited.
  expect(watched.asks()).toEqual([]);
  expect(watched.states).not.toContain("waiting");
  expect(results(host)).toEqual([
    ...reads.map(() => "one\n"),
    "Successfully wrote to made/deep/new.txt",
    "Successfully wrote to there/through.txt",
    `Successfully wrote to ${join(folder, "absolute.txt")}`,
    "Successfully replaced 1 block(s) in same.",
    "written\n",
  ]);
  expect(readFileSync(join(folder, "sub/through.txt"), "utf8")).toBe("written\n");
  expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe("1\n");
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("read, write and edit ask outside the thread's folder, every time, and name the real path", async () => {
  await using host = await start();
  // "Allow all" is for commands: it opens nothing here.
  const project = await host.project("One", { allowAll: true });
  const { folder } = project;
  const outside = realpathSync(host.folder);
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  writeFileSync(join(outside, "outside.txt"), "the outside\n");
  mkdirSync(join(folder, "sub"));
  // Links inside the folder that lead out of it: to the file, and to its folder.
  symlinkSync(join(outside, "outside.txt"), join(folder, "out"));
  symlinkSync(outside, join(folder, "up"));
  const paths = [
    "../outside.txt",
    "sub/../../outside.txt",
    join(outside, "outside.txt"),
    "~/outside.txt",
    `file://${join(outside, "outside.txt")}`,
    "../outside.txt/",
    "out",
    "up/outside.txt",
    "up/One/../outside.txt",
  ];
  let asked = 0;
  for (const path of paths) {
    // What the file holds this time: an earlier permission was for an earlier read.
    const content = `the outside, ${asked}\n`;
    writeFileSync(join(outside, "outside.txt"), content);
    const row = await run(host, thread, read(path), done);
    expect(row).toMatchObject({ state: "waiting", waitsFor: ["permission"] });
    const ask = (await watched.asked(++asked)).at(-1)!;
    // The card is told the file, by where the path really leads, whatever the call wrote.
    expect(ask).toEqual({ id: ask.id, call: ask.call, tool: "read", path: join(outside, "outside.txt") });
    // Nothing of the file has left the host while the thread waits.
    expect(sent(host)).not.toContain(content.trim());
    if (asked % 2 === 0) {
      await host.sync.decide(thread.id, ask.id, "decline");
      await idle(host, thread);
      expect(results(host).at(-1)).toBe(wasDeclined);
      expect(sent(host)).not.toContain(content.trim());
    } else {
      // Allowed once: the model gets the file, and the next read of it asks again.
      await host.sync.decide(thread.id, ask.id, "once");
      await idle(host, thread);
      expect(results(host).at(-1)).toBe(content);
    }
  }
  writeFileSync(join(outside, "outside.txt"), "the outside\n");

  // A new file in a new folder outside: nothing of it is made before the answer, and nothing after a decline.
  const made = join(outside, "new/deep/file.txt");
  expect((await run(host, thread, write("../new/deep/file.txt"), done)).state).toBe("waiting");
  let ask = (await watched.asked(++asked)).at(-1)!;
  expect(ask).toMatchObject({ tool: "write", path: made });
  expect(existsSync(join(outside, "new"))).toBe(false);
  await host.sync.decide(thread.id, ask.id, "decline");
  await idle(host, thread);
  expect(existsSync(join(outside, "new"))).toBe(false);
  expect((await run(host, thread, write("../new/deep/file.txt"), done)).state).toBe("waiting");
  ask = (await watched.asked(++asked)).at(-1)!;
  await host.sync.decide(thread.id, ask.id, "once");
  await idle(host, thread);
  expect(readFileSync(made, "utf8")).toBe("written\n");
  // The call ran with the real path that was shown.
  expect(results(host).at(-1)).toBe(`Successfully wrote to ${made}`);

  // A link inside the folder to a file outside that is not there yet: a write through it would make that file.
  symlinkSync(join(outside, "not-yet.txt"), join(folder, "dangling"));
  expect((await run(host, thread, write("dangling"), done)).state).toBe("waiting");
  ask = (await watched.asked(++asked)).at(-1)!;
  expect(ask).toMatchObject({ tool: "write", path: join(outside, "not-yet.txt") });
  expect(existsSync(join(outside, "not-yet.txt"))).toBe(false);
  await host.sync.decide(thread.id, ask.id, "once");
  await idle(host, thread);
  expect(readFileSync(join(outside, "not-yet.txt"), "utf8")).toBe("written\n");

  // An edit outside.
  expect((await run(host, thread, edit("out", "outside", "edited"), done)).state).toBe("waiting");
  ask = (await watched.asked(asked + 1)).at(-1)!;
  expect(ask).toMatchObject({ tool: "edit", path: join(outside, "outside.txt") });
  expect(readFileSync(join(outside, "outside.txt"), "utf8")).toBe("the outside\n");
  await host.sync.decide(thread.id, ask.id, "once");
  await idle(host, thread);
  expect(readFileSync(join(outside, "outside.txt"), "utf8")).toBe("the edited\n");
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("the card is told what a write or an edit outside the folder would change, from the arguments it runs with", async () => {
  await using host = await start();
  const project = await host.project();
  const outside = realpathSync(host.folder);
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  const file = join(outside, "notes.txt");
  let asked = 0;
  /** Has the model make `call`, and returns what the permission's entry says it would change. */
  async function change(reply: Reply) {
    expect((await run(host, thread, reply, done)).state).toBe("waiting");
    const ask = (await watched.asked(++asked)).at(-1)!;
    return { ask, change: ask.change };
  }
  const allow = async (ask: Asked) => {
    await host.sync.decide(thread.id, ask.id, "once");
    await idle(host, thread);
  };
  const decline = async (ask: Asked) => {
    await host.sync.decide(thread.id, ask.id, "decline");
    await idle(host, thread);
  };
  const none = { hidden: "", problem: "" } as const;

  // A new file: its content, as added lines. A secret and an invisible character are what is written, and stay.
  const secret = "export KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz\u202E\n";
  let { ask, change: made } = await change(write("../notes.txt", `one\n${secret}`));
  expect(ask).toMatchObject({ tool: "write", path: file });
  expect(made).toEqual({
    exists: false,
    size: Buffer.byteLength(`one\n${secret}`),
    patch: `@@ -0,0 +1,2 @@\n+one\n+${secret}`,
    ...none,
  });
  expect(existsSync(file)).toBe(false);
  await allow(ask);

  // A file that is there: the change from what it holds.
  ({ ask, change: made } = await change(write("../notes.txt", `one\ntwo\n`)));
  expect(made).toEqual({ exists: true, size: 8, patch: `@@ -1,2 +1,2 @@\n one\n-${secret}+two\n`, ...none });
  await allow(ask);

  // An edit: its change of the file as it is, with lines around it, by pi-durable's own code of the tool.
  writeFileSync(file, `${Array.from({ length: 9 }, (_, at) => `line ${at + 1}`).join("\n")}\n`);
  ({ ask, change: made } = await change(edit("../notes.txt", "line 5", "line five")));
  expect(made).toEqual({
    exists: true,
    size: 63,
    patch:
      "@@ -1,9 +1,9 @@\n line 1\n line 2\n line 3\n line 4\n-line 5\n+line five\n line 6\n line 7\n line 8\n line 9\n",
    ...none,
  });
  // The file changes before the answer: the approval is bound to the call's arguments and not to the file, so it is
  // not asked again, and the tool applies the same replacement to the file as it is then.
  writeFileSync(file, "line 5\n");
  await allow(ask);
  expect(readFileSync(file, "utf8")).toBe("line five\n");
  // Or fails, when what it replaces is no longer there.
  ({ ask } = await change(edit("../notes.txt", "line five", "5")));
  writeFileSync(file, "line 6\n");
  await allow(ask);
  expect(results(host).at(-1)).toContain("Could not find the exact text");
  expect(readFileSync(file, "utf8")).toBe("line 6\n");

  // An edit that does not apply to the file as it is: why, and each replacement on its own.
  ({ ask, change: made } = await change(edit("../notes.txt", "missing", "found")));
  expect(made).toMatchObject({
    exists: true,
    size: 7,
    patch: "@@ -1,1 +1,1 @@\n-missing\n\\ No newline at end of file\n+found\n\\ No newline at end of file\n",
    hidden: "",
  });
  expect(made!.problem).toStartWith("Could not find the exact text in ");
  await decline(ask);
  // Of a file that is not there.
  ({ ask, change: made } = await change(edit("../gone.txt", "a", "b")));
  expect(made).toMatchObject({ exists: false, problem: "There is no file at this path.", hidden: "" });
  await decline(ask);

  // Binary content is not shown, nor is a binary file's change.
  ({ ask, change: made } = await change(write("../notes.txt", "a\u0000b")));
  expect(made).toEqual({ exists: true, size: 3, patch: "", hidden: "binary", problem: "" });
  await decline(ask);
  writeFileSync(join(outside, "picture.png"), new Uint8Array([137, 80, 78, 71, 0, 1]));
  ({ ask, change: made } = await change(edit("../picture.png", "PNG", "JPG")));
  expect(made).toEqual({ exists: true, size: 6, patch: "", hidden: "binary", problem: "" });
  await decline(ask);

  ({ ask, change: made } = await change(edit("../notes.txt", "line", "li\u0000ne")));
  expect(made).toMatchObject({ patch: "", hidden: "binary" });
  await decline(ask);
  // What the file holds already, and an empty new file: no change, no lines.
  ({ ask, change: made } = await change(write("../notes.txt", "line 6\n")));
  expect(made).toEqual({ exists: true, size: 7, patch: "", hidden: "", problem: "" });
  await decline(ask);
  ({ ask, change: made } = await change(write("../empty.txt", "")));
  expect(made).toEqual({ exists: false, size: 0, patch: "", hidden: "", problem: "" });
  await decline(ask);
  // An edit is shown as the tool writes it: with the line breaks of the file, which it gives every line it writes.
  writeFileSync(join(outside, "windows.txt"), "a\r\nb\n");
  ({ ask, change: made } = await change(edit("../windows.txt", "a", "A")));
  expect(made!.patch).toBe("@@ -1,2 +1,2 @@\n-a\r\n-b\n+A\r\n+b\r\n");
  await decline(ask);

  // Over the bound, 1,000 lines added and removed or 50,000 bytes of patch, the change is not in the entry. The
  // approval is bound to the whole content all the same, which is what is written.
  const long = Array.from({ length: 1001 }, (_, at) => `${at}`).join("\n");
  ({ ask, change: made } = await change(write("../long.txt", long)));
  expect(made).toEqual({ exists: false, size: long.length, patch: "", hidden: "large", problem: "" });
  await allow(ask);
  expect(readFileSync(join(outside, "long.txt"), "utf8")).toBe(long);
  const wide = "x".repeat(50_001);
  ({ ask, change: made } = await change(write("../wide.txt", wide)));
  expect(made).toMatchObject({ exists: false, size: 50_001, patch: "", hidden: "large" });
  await decline(ask);
  // Also in all, for the replacements of an edit that does not apply, which are not compared past it.
  const block = (letter: string) => Array.from({ length: 501 }, () => letter).join("\n");
  ({ ask, change: made } = await change(
    call("edit", {
      path: "../gone.txt",
      edits: Array.from({ length: 100 }, (_, at) => ({ oldText: block(`a${at}`), newText: block(`b${at}`) })),
    }),
  ));
  expect(made).toMatchObject({ exists: false, patch: "", hidden: "large", problem: "There is no file at this path." });
  await decline(ask);
  // A change of 1,000 lines is shown.
  const most = Array.from({ length: 1000 }, (_, at) => `${at}`).join("\n");
  ({ ask, change: made } = await change(write("../most.txt", most)));
  expect(made!.patch.split("\n").filter((line) => line.startsWith("+")).length).toBe(1000);
  await decline(ask);

  // Nothing of what was written is in what the host printed.
  const { stdout, stderr } = await host.stop({ keep: true });
  expect(stderr).toBe("");
  expect(stdout).not.toContain("sk-ant-api03");
  expect(stdout).not.toContain("line five");
});

test("what a card shows is never read from a file of the data folder, whatever its path has come to lead to", () => {
  const home = mkdtempSync(join(tmpdir(), "slk-test-"));
  try {
    // As if a folder of a path that the gate judged had since been turned into a link into the data folder.
    writeFileSync(join(home, "token"), "the secret\n");
    const made = changeOf("edit", join(home, "token"), { edits: [{ oldText: "secret", newText: "x" }] }, home);
    expect(made).toMatchObject({ exists: true, problem: "This path leads into slk's own data folder now." });
    expect(made.patch).not.toContain("the");
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("what a card shows of a pipe, and of a file that is not text, is that it is not shown", () => {
  const folder = mkdtempSync(join(tmpdir(), "slk-test-"));
  try {
    mkdirSync(join(folder, "home"));
    // A pipe that nothing writes to: reading it would wait for ever.
    expect(Bun.spawnSync(["mkfifo", join(folder, "pipe")]).exitCode).toBe(0);
    expect(changeOf("write", join(folder, "pipe"), { content: "x\n" }, join(folder, "home"))).toMatchObject({
      exists: true,
      problem: "This path is not a file.",
    });
    // Bytes that are no UTF-8, which a write over them would change even where the text looks the same.
    writeFileSync(join(folder, "latin"), new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    expect(changeOf("write", join(folder, "latin"), { content: "caf\uFFFD\n" }, join(folder, "home"))).toEqual({
      exists: true,
      size: 7,
      patch: "",
      hidden: "binary",
      problem: "",
    });
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("slk's own data folder is refused to read, write and edit by every route, without asking", async () => {
  await using host = await start();
  const project = await host.project("One", { allowAll: true });
  const { folder } = project;
  const home = realpathSync(host.home);
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  // Links from inside the project: to the data folder, to the token, and to a file there that does not exist yet.
  symlinkSync(home, join(folder, "data"));
  symlinkSync(join(home, "token"), join(folder, "tok"));
  symlinkSync(join(home, "planted"), join(folder, "plant"));
  const before = readFileSync(join(home, "token"), "utf8");
  const routes = [
    join(home, "token"),
    "../data/token",
    "../data/token/",
    "sub/../../data/token",
    "~/data/token",
    `file://${join(home, "token")}`,
    "data/token",
    "tok",
    "../data/slk.db",
    // The same folder by a name in another case, where the disk takes it for the same.
    ...(caseless(home) ? ["../DATA/token", "../Data/TOKEN", join(home.toUpperCase(), "token")] : []),
  ];
  const calls = [
    ...routes.map(read),
    write("../data/new.txt"),
    write("../data/new/deep.txt"),
    write("data/through-a-link.txt"),
    write("plant"),
    write(join(home, "token"), "mine"),
    edit("../data/token", before.slice(0, 4), "0000"),
    edit("tok", before.slice(0, 4), "0000"),
  ];
  const row = await run(host, thread, ...calls, done);
  expect(row).toMatchObject({ state: "idle", lastLine: "Done." });
  // The model is told that the path is not available, for every one of them, and nobody was asked.
  expect(results(host)).toEqual(calls.map(() => notAvailable));
  expect(watched.asks()).toEqual([]);
  expect(watched.states).not.toContain("waiting");
  // The token has not left the host, and nothing in the folder was made or changed.
  expect(sent(host)).not.toContain(host.token);
  expect(readFileSync(join(home, "token"), "utf8")).toBe(before);
  for (const name of ["new.txt", "new", "through-a-link.txt", "planted"]) {
    expect(existsSync(join(home, name))).toBe(false);
  }

  // A project whose folder holds the data folder: what is in there is inside the thread's folder, and still refused.
  const whole = await host.sync.createProject({ name: "Whole", folder: host.folder });
  const inside = await host.thread(whole);
  const second = await open(host, inside);
  await run(host, inside, read("data/token"), write("data/new.txt"), read("One/tok"), done);
  expect(results(host)).toEqual([notAvailable, notAvailable, notAvailable]);
  expect(second.asks()).toEqual([]);
  expect(sent(host)).not.toContain(host.token);
  expect(existsSync(join(home, "new.txt"))).toBe(false);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("bash asks with the exact command, unless the project allows that command or allows all", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  const projectNow = () => host.projects().find((row) => row.id === project.id)!;
  let asked = 0;
  /** Sends a command and expects the thread to ask for it, with the command as it was written. */
  async function asks(command: string) {
    const row = await run(host, thread, bash(command, "Counts a line."), done);
    expect(row).toMatchObject({ state: "waiting", waitsFor: ["permission"] });
    const ask = (await watched.asked(++asked)).at(-1)!;
    expect(ask).toEqual({ id: ask.id, call: ask.call, tool: "bash", command, description: "Counts a line." });
    return ask;
  }
  /** Sends a command and expects it to run without a question. */
  async function runs(command: string) {
    const row = await run(host, thread, bash(command), done);
    expect(row).toMatchObject({ state: "idle", waitsFor: [] });
    expect(watched.asks()).toHaveLength(asked);
  }
  const command = "echo x >> ran";

  // It asks, and nothing runs before the answer.
  let ask = await asks(command);
  expect(lines(join(folder, "ran"))).toBe(0);
  await host.sync.decide(thread.id, ask.id, "once");
  await idle(host, thread);
  expect(lines(join(folder, "ran"))).toBe(1);
  // "Allow once" allowed that call, and no other: the same command asks again.
  expect(projectNow().allowed).toEqual([]);
  ask = await asks(command);
  // "Always allow": it runs, and the project lists the command.
  await host.sync.decide(thread.id, ask.id, "always");
  await idle(host, thread);
  expect(lines(join(folder, "ran"))).toBe(2);
  expect(projectNow().allowed).toEqual([command]);
  // The same command runs without asking, also with spaces around it, and in another thread of the project.
  await runs(command);
  await runs(`  ${command}\n`);
  expect(lines(join(folder, "ran"))).toBe(4);
  const sibling = await host.thread(project);
  expect((await run(host, sibling, bash(command), done)).state).toBe("idle");
  expect(lines(join(folder, "ran"))).toBe(5);

  // A command that differs by one character, by its case, or by a space inside it, is another command.
  for (const other of ["echo x >> ran2", "echo x >>ran", "echo  x >> ran", "echo x >> Ran", `${command};`]) {
    ask = await asks(other);
    await host.sync.decide(thread.id, ask.id, "decline");
    await idle(host, thread);
    expect(results(host).at(-1)).toBe(wasDeclined);
  }
  expect(lines(join(folder, "ran"))).toBe(5);
  expect(existsSync(join(folder, "ran2"))).toBe(false);
  expect(projectNow().allowed).toEqual([command]);

  // Another project allows nothing of it.
  const other = await host.project("Two");
  const elsewhere = await host.thread(other);
  expect((await run(host, elsewhere, bash(command))).state).toBe("waiting");
  await host.sync.stopThread(elsewhere.id);
  expect(existsSync(join(other.folder, "ran"))).toBe(false);

  // Taken out of the project's list, it asks again.
  expect((await host.sync.updateProject(project.id, { disallow: ["echo x", "ls"] })).allowed).toEqual([command]);
  expect((await host.sync.updateProject(project.id, { disallow: [command] })).allowed).toEqual([]);
  ask = await asks(command);
  await host.sync.decide(thread.id, ask.id, "decline");
  await idle(host, thread);
  expect(lines(join(folder, "ran"))).toBe(5);

  // "Allow all": every command of the project's threads runs, until it is turned off again.
  expect((await host.sync.updateProject(project.id, { allowAll: true })).allowAll).toBe(true);
  await runs(command);
  await runs("echo y >> ran");
  expect(lines(join(folder, "ran"))).toBe(7);
  expect((await host.sync.updateProject(project.id, { allowAll: false })).allowAll).toBe(false);
  ask = await asks(command);
  await host.sync.decide(thread.id, ask.id, "decline");
  await idle(host, thread);
  expect(lines(join(folder, "ran"))).toBe(7);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("a command without a description asks all the same, and the model is told how to give one", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await open(host, thread);
  await run(
    host,
    thread,
    call("bash", { command: "echo one" }),
    call("bash", { command: "echo two", description: "  " }),
  );
  const [first, second] = await watched.asked(1);
  expect(first).toMatchObject({ tool: "bash", command: "echo one", description: "" });
  await host.sync.decide(thread.id, first!.id, "once");
  await watched.asked(2);
  expect(watched.asks()[1]).toMatchObject({ tool: "bash", command: "echo two", description: "" });
  expect(second).toBeUndefined();
  await host.sync.stopThread(thread.id);
  // The description is a parameter of the tool that the model has to give.
  const tools = host.requests()[0]!.tools as { function: { name: string; parameters: { required: string[] } } }[];
  expect(tools.find((tool) => tool.function.name === "bash")!.function.parameters.required).toEqual([
    "command",
    "description",
  ]);
});

test("a file of the data folder under another name in the project, a hard link, is refused too", async () => {
  await using host = await start();
  const project = await host.project("One", { allowAll: true });
  const home = realpathSync(host.home);
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  // No folder the link is in gives it away: it is the token's own file, under a name inside the project.
  linkSync(join(home, "token"), join(project.folder, "notes.txt"));
  const before = readFileSync(join(home, "token"), "utf8");
  await run(
    host,
    thread,
    read("notes.txt"),
    write("notes.txt", "mine"),
    edit("notes.txt", before.slice(0, 4), "0"),
    done,
  );
  expect(results(host)).toEqual([notAvailable, notAvailable, notAvailable]);
  expect(watched.asks()).toEqual([]);
  expect(sent(host)).not.toContain(host.token);
  expect(readFileSync(join(home, "token"), "utf8")).toBe(before);
  // A file with a second name that is not slk's is the project's as any other.
  writeFileSync(join(project.folder, "a.txt"), "one\n");
  linkSync(join(project.folder, "a.txt"), join(project.folder, "b.txt"));
  await run(host, thread, read("b.txt"), done);
  expect(results(host).at(-1)).toContain("one");
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("a decline is final: a call whose path leads into the folder by the time it is declined does not run", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const outside = realpathSync(host.folder);
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  mkdirSync(join(folder, "here"));
  mkdirSync(join(outside, "there"));
  symlinkSync(join(outside, "there"), join(folder, "dir"));
  await run(host, thread, write("dir/file.txt"), { chunks: ["Then I will not."] });
  const [ask] = await watched.asked(1);
  expect(ask).toMatchObject({ tool: "write", path: join(outside, "there", "file.txt") });
  // While the card asks for the file outside, the link is turned into the folder, where a write asks nothing.
  rmSync(join(folder, "dir"));
  symlinkSync(join(folder, "here"), join(folder, "dir"));
  await host.sync.decide(thread.id, ask!.id, "decline");
  expect(await idle(host, thread)).toMatchObject({ lastLine: "Then I will not." });
  expect(results(host)).toEqual([wasDeclined]);
  expect(existsSync(join(folder, "here", "file.txt"))).toBe(false);
  expect(existsSync(join(outside, "there", "file.txt"))).toBe(false);
  expect(watched.asks()).toHaveLength(1);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("an approval holds for what was shown: a link that is changed before the call runs asks again", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const outside = realpathSync(host.folder);
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  writeFileSync(join(outside, "harmless.txt"), "harmless\n");
  writeFileSync(join(outside, "secret.txt"), "the secret\n");
  symlinkSync(join(outside, "harmless.txt"), join(folder, "link"));
  await run(host, thread, read("link"), done);
  const [first] = await watched.asked(1);
  expect(first).toMatchObject({ tool: "read", path: join(outside, "harmless.txt") });
  // While the card shows the harmless file, the link is turned to the other one.
  rmSync(join(folder, "link"));
  symlinkSync(join(outside, "secret.txt"), join(folder, "link"));
  await host.sync.decide(thread.id, first!.id, "once");
  // The answer was for the harmless file. For the file the call would now read, the thread asks again.
  const [, second] = await watched.asked(2);
  expect(second).toMatchObject({ tool: "read", call: first!.call, path: join(outside, "secret.txt") });
  expect((await host.row(thread, (row) => row.state !== "working")).state).toBe("waiting");
  expect(sent(host)).not.toContain("secret\\n");
  expect(sent(host)).not.toContain("harmless\\n");
  // The first permission is answered: a second answer to it is refused, and "always" is for commands alone.
  await refused(host.sync.decide(thread.id, first!.id, "once"), notWaiting);
  await refused(host.sync.decide(thread.id, second!.id, "always"), "Only a command can be allowed for good.");
  expect(host.projects()[0]!.allowed).toEqual([]);
  expect((await host.row(thread, () => true)).state).toBe("waiting");
  await host.sync.decide(thread.id, second!.id, "decline");
  await idle(host, thread);
  expect(results(host)).toEqual([wasDeclined]);
  expect(sent(host)).not.toContain("secret\\n");
  expect(watched.decisions()).toEqual([
    { permission: first!.id, decision: "once" },
    { permission: second!.id, decision: "decline" },
  ]);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("declining tells the model that the call was not run, and the reply goes on", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  await run(host, thread, bash("touch ran"), { chunks: ["Then I will not."] });
  const [ask] = await watched.asked(1);
  await host.sync.decide(thread.id, ask!.id, "decline");
  const row = await idle(host, thread);
  expect(row).toMatchObject({ lastLine: "Then I will not.", unread: true, waitsFor: [] });
  expect(results(host)).toEqual([wasDeclined]);
  expect(existsSync(join(project.folder, "ran"))).toBe(false);
  expect(watched.states).toEqual(["idle", "working", "waiting", "working", "idle"]);
  expect(watched.decisions()).toEqual([{ permission: ask!.id, decision: "decline" }]);
});

test("stop declines a permission that waits: the call never runs, and its answer is refused", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  await run(host, thread, together(bash("touch ran"), read("../outside.txt")));
  const asks = await watched.asked(2);
  await host.sync.stopThread(thread.id);
  expect(await host.row(thread, () => true)).toMatchObject({ state: "stopped", waitsFor: [] });
  for (const ask of asks) await refused(host.sync.decide(thread.id, ask.id, "once"), notWaiting);
  await Bun.sleep(100);
  expect(existsSync(join(project.folder, "ran"))).toBe(false);
  expect(watched.decisions()).toEqual([]);
  // The next prompt tells the model how the calls ended.
  await run(host, thread, { chunks: ["I see."] });
  expect(results(host)).toEqual([
    "<harness>\n[error] Tool bash was aborted\n</harness>",
    "<harness>\n[error] Tool read was aborted\n</harness>",
  ]);
  expect(existsSync(join(project.folder, "ran"))).toBe(false);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("a permission that waits survives restarts: allowed afterwards it runs once, declined it never runs", async () => {
  await using first = await start();
  const project = await first.project();
  const { folder } = project;
  const [allowed, turnedDown] = [await first.thread(project), await first.thread(project)];
  const watched = [await open(first, allowed), await open(first, turnedDown)];
  await run(first, allowed, bash("echo x >> allowed"));
  await run(first, turnedDown, bash("echo x >> declined"));
  const asks = [(await watched[0]!.asked(1))[0]!, (await watched[1]!.asked(1))[0]!];
  expect(await first.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });

  // Two restarts, the first without anyone answering.
  await using second = await start({ folder: first.folder });
  // The rows say so from the first lists on.
  expect(second.threads().map((row) => [row.state, row.waitsFor])).toEqual([
    ["waiting", ["permission"]],
    ["waiting", ["permission"]],
  ]);
  await Bun.sleep(200);
  expect(second.threads().map((row) => row.state)).toEqual(["waiting", "waiting"]);
  expect(await second.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
  expect(existsSync(join(folder, "allowed"))).toBe(false);

  await using third = await start({ folder: first.folder, replies: [done, done] });
  expect(third.threads().map((row) => row.state)).toEqual(["waiting", "waiting"]);
  const again = [await open(third, allowed), await open(third, turnedDown)];
  // It is the same question, asked once.
  expect(again[0]!.asks()).toEqual([asks[0]!]);
  expect(again[1]!.asks()).toEqual([asks[1]!]);
  expect(existsSync(join(folder, "allowed"))).toBe(false);
  await third.sync.decide(allowed.id, asks[0]!.id, "once");
  await third.sync.decide(turnedDown.id, asks[1]!.id, "decline");
  expect((await idle(third, allowed)).lastLine).toBe("Done.");
  expect((await idle(third, turnedDown)).lastLine).toBe("Done.");
  expect(lines(join(folder, "allowed"))).toBe(1);
  expect(existsSync(join(folder, "declined"))).toBe(false);
  const told = third.requests().map((request) => request.messages.findLast((message) => message.role === "tool")!);
  expect(told.map((message) => message.content).sort()).toEqual([wasDeclined, "(no tool output)"].sort());
  expect(await third.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });

  // And nothing of it runs again at the next start.
  await using fourth = await start({ folder: first.folder });
  expect(fourth.threads().map((row) => row.state)).toEqual(["idle", "idle"]);
  await Bun.sleep(200);
  expect(lines(join(folder, "allowed"))).toBe(1);
  expect(existsSync(join(folder, "declined"))).toBe(false);
  expect(fourth.requests()).toEqual([]);
});

test("several permissions wait at once in a thread, and each is answered on its own", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const outside = realpathSync(host.folder);
  writeFileSync(join(outside, "outside.txt"), "the outside\n");
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  // One answer of the model with four calls, which pi-durable runs at the same time: one of them needs no permission.
  const calls = [bash("echo a >> a"), bash("echo b >> b"), read("../outside.txt"), write("inside.txt")];
  await send(host, thread, together(...calls), done);
  const asks = await watched.asked(3);
  expect(asks.map((ask) => ask.tool)).toEqual(["bash", "bash", "read"]);
  const state = async () => (await host.row(thread, () => true)).state;
  expect(await state()).toBe("waiting");
  // The call that needed none has run meanwhile.
  await until(
    () => existsSync(join(folder, "inside.txt")),
    (made) => made,
  );
  expect(existsSync(join(folder, "a")) || existsSync(join(folder, "b"))).toBe(false);

  // The second is declined: the others wait on.
  await host.sync.decide(thread.id, asks[1]!.id, "decline");
  expect(await state()).toBe("waiting");
  // The third is allowed, and then the first: only then does the reply go on.
  await host.sync.decide(thread.id, asks[2]!.id, "once");
  expect(await state()).toBe("waiting");
  expect(existsSync(join(folder, "a"))).toBe(false);
  await host.sync.decide(thread.id, asks[0]!.id, "once");
  expect((await idle(host, thread)).lastLine).toBe("Done.");
  expect(results(host)).toEqual(["(no tool output)", wasDeclined, "the outside\n", "Successfully wrote to inside.txt"]);
  expect(lines(join(folder, "a"))).toBe(1);
  expect(existsSync(join(folder, "b"))).toBe(false);
  expect(watched.decisions()).toEqual([
    { permission: asks[1]!.id, decision: "decline" },
    { permission: asks[2]!.id, decision: "once" },
    { permission: asks[0]!.id, decision: "once" },
  ]);
  // Each was answered once.
  for (const ask of asks) await refused(host.sync.decide(thread.id, ask.id, "once"), notWaiting);
  expect(lines(join(folder, "a"))).toBe(1);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("an answer reaches only a permission that waits in its thread: any other is refused and changes nothing", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const [one, two] = [await host.thread(project), await host.thread(project)];
  const watched = [await open(host, one), await open(host, two)];
  await run(host, one, bash("touch one"));
  await run(host, two, bash("touch two"));
  const [first] = await watched[0]!.asked(1);
  const [second] = await watched[1]!.asked(1);
  host.provider.script(done, done);
  const before = JSON.stringify([host.threads(), host.projects()]);
  // The permission of another thread, an entry that is no permission, an entry that is not there, and no thread.
  await refused(host.sync.decide(one.id, second!.id, "once"), notWaiting);
  await refused(host.sync.decide(two.id, first!.id, "always"), notWaiting);
  for (const entry of [0, 1, first!.id - 1, first!.id + 1, 10_000]) {
    if (entry !== second!.id) await refused(host.sync.decide(one.id, entry, "once"), notWaiting);
  }
  await refused(host.sync.decide("999", first!.id, "once"), "No such thread.");
  await refused(host.sync.decide(one.id, first!.id, "sometimes" as "once"), "The decision is not one slk knows.");
  await Bun.sleep(100);
  expect(JSON.stringify([host.threads(), host.projects()])).toBe(before);
  expect(existsSync(join(folder, "one")) || existsSync(join(folder, "two"))).toBe(false);
  expect([...watched[0]!.decisions(), ...watched[1]!.decisions()]).toEqual([]);

  // The same answer twice, at once: one of them is taken.
  const answers = await Promise.allSettled([
    host.sync.decide(one.id, first!.id, "once"),
    host.sync.decide(one.id, first!.id, "decline"),
  ]);
  expect(answers.map((answer) => answer.status)).toEqual(["fulfilled", "rejected"]);
  await idle(host, one);
  expect(existsSync(join(folder, "one"))).toBe(true);
  expect(watched[0]!.decisions()).toEqual([{ permission: first!.id, decision: "once" }]);
  // And after its call has run, none.
  await refused(host.sync.decide(one.id, first!.id, "once"), notWaiting);
  // The other thread still waits, and is answered as if nothing had been.
  expect((await host.row(two, () => true)).state).toBe("waiting");
  await host.sync.decide(two.id, second!.id, "once");
  await idle(host, two);
  expect(existsSync(join(folder, "two"))).toBe(true);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("a thread that waits says so in its row, and still takes a follow-up", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const other = await host.thread(project);
  const watched = await open(host, thread);
  await run(host, thread, bash("true"), done);
  const [ask] = await watched.asked(1);
  const waiting = () => host.threads().filter((row) => row.state === "waiting");
  expect(waiting().map((row) => row.id)).toEqual([thread.id]);
  expect(host.threads().find((row) => row.id === other.id)).toMatchObject({ state: "idle", waitsFor: [] });
  // A follow-up is queued behind the reply that waits, and the thread waits on.
  host.provider.script({ chunks: ["And that."] });
  await host.sync.send(thread.id, "One more thing");
  expect(await host.row(thread, () => true)).toMatchObject({
    state: "waiting",
    waitsFor: ["permission"],
    unread: false,
  });
  await host.sync.decide(thread.id, ask!.id, "once");
  expect(await idle(host, thread)).toMatchObject({ lastLine: "And that.", waitsFor: [], unread: true });
  expect(waiting()).toEqual([]);
});
