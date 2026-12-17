// The transport: the WebSocket between a client (web/sync.ts) and the host (host/transport.ts). Like the other tests of
// the host these run from source and against both executables.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { connect as connectTcp, type Socket } from "node:net";
import { join } from "node:path";
import type { HostMessage, Thread } from "../host/contract.ts";
import type { Engine, ThreadChange } from "../host/engine.ts";
import type { Providers } from "../host/providers.ts";
import type { Push } from "../host/push.ts";
import { createTransport } from "../host/transport.ts";
import { connect, type Gap, liveOf, Lost, toolResultOf, type TranscriptView } from "../web/sync.ts";
import { partial, start, transcript } from "./engine.ts";
import { until, when } from "./host.ts";

type Host = Awaited<ReturnType<typeof start>>;
const connected = (status: string) => status === "connected";
/** The ids of the entries of a transcript, with a text for each of the other items. */
const items = (view: TranscriptView) => view.items.map((item) => (item.kind === "entry" ? item.entry.id : item.kind));

/**
 * A WebSocket of a signed-in browser without the client module, for what the module never sends. `next` returns the
 * next message of the host's, and `ask` sends one first.
 */
async function rawSocket(host: Host) {
  const socket = new WebSocket(`ws://127.0.0.1:${host.port}/api/ws`, { headers: { Cookie: host.cookie } });
  const received: HostMessage[] = [];
  let waiting: ((message: HostMessage) => void) | undefined;
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data) as HostMessage;
    if (waiting) waiting(message);
    else received.push(message);
    waiting = undefined;
  };
  const closed = new Promise<number>((resolve) => {
    socket.onclose = (event) => resolve(event.code);
  });
  await new Promise((resolve) => {
    socket.onopen = resolve;
  });
  const next = () => {
    const message = received.shift();
    return message ? Promise.resolve(message) : new Promise<HostMessage>((resolve) => (waiting = resolve));
  };
  return {
    closed,
    next,
    ask(message: unknown) {
      socket.send(typeof message === "string" ? message : JSON.stringify(message));
      return next();
    },
    close: () => socket.close(),
  };
}

test("refuses every message that is not as the contract says, and takes the next one", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const lists = { type: "lists" as const, projects: [...host.projects()], threads: host.threads() };
  const socket = await rawSocket(host);
  let lastId = 0;
  /** Expects the host to refuse the request with this error. */
  async function refused(method: unknown, args: unknown, error: string) {
    const id = ++lastId;
    expect(await socket.ask({ type: "request", id, method, args })).toEqual({ type: "error", id, error });
  }
  const model = { provider: "fake", id: "scripted" };
  const long = (length: number) => "x".repeat(length);

  // Before the hello nothing is taken.
  expect(await socket.ask({ type: "request", id: 1, method: "deleteProject", args: { id: project.id } })).toEqual({
    type: "error",
    error: "Say hello first.",
  });
  expect(await socket.ask("no JSON")).toEqual({ type: "error", error: "The message is not JSON." });
  expect(await socket.ask("null")).toEqual({ type: "error", error: "The message is not an object." });
  expect(await socket.ask('"hello"')).toEqual({ type: "error", error: "The message is not an object." });
  expect(await socket.ask({ type: "hello", build: host.build })).toEqual({
    type: "models",
    models: [...host.sync.models.get()],
  });
  expect(await socket.next()).toEqual({ type: "settings", settings: host.sync.settings.get()! });
  expect(await socket.next()).toEqual(lists);
  expect(await socket.ask({ type: "hello", build: host.build })).toEqual({
    type: "error",
    error: "Hello was said before.",
  });

  // A message that is no request.
  expect(await socket.ask({})).toEqual({ type: "error", error: "Unknown message type." });
  expect(await socket.ask([])).toEqual({ type: "error", error: "Unknown message type." });
  expect(await socket.ask({ type: "open", thread: thread.id })).toEqual({
    type: "error",
    error: "Unknown message type.",
  });
  for (const id of [undefined, null, "1", -1, 1.5, 2 ** 60]) {
    expect(await socket.ask({ type: "request", id, method: "deleteProject", args: { id: project.id } })).toEqual({
      type: "error",
      error: "The request has no id.",
    });
  }

  // The method, and the arguments as a whole.
  for (const method of [undefined, "", "delete", "toString", "__proto__", "projects", 1, ["send"]]) {
    await refused(method, { id: project.id }, "Unknown method.");
  }
  for (const args of [undefined, null, "1", 1, [], [project.id]]) {
    await refused("deleteProject", args, "The arguments are missing.");
  }
  await refused("deleteProject", { id: project.id, more: 1 }, "Unknown argument: more");
  await refused("send", { thread: thread.id, prompt: "Hello", [long(100)]: 1 }, `Unknown argument: ${long(40)}`);
  await refused(
    "createProject",
    { name: "Two", folder: project.folder, __proto__: null, id: "9" },
    "Unknown argument: id",
  );

  // Ids: of a project, of a thread, of an entry.
  for (const id of [undefined, null, 1, "", "one", "1.5", "-1", " 1", "1\n", long(16).replaceAll("x", "1"), ["1"]]) {
    await refused("deleteProject", { id }, "The project must be an id.");
    await refused("updateProject", { id, name: "Two" }, "The project must be an id.");
    await refused("createThread", { project: id, model, effort: "low" }, "The project must be an id.");
    await refused("updateThread", { id, pinned: true }, "The thread must be an id.");
    await refused("send", { thread: id, prompt: "Hello" }, "The thread must be an id.");
    await refused("editFollowUp", { thread: id, id: 1, prompt: "Hello" }, "The thread must be an id.");
    await refused("removeFollowUp", { thread: id, id: 1 }, "The thread must be an id.");
    await refused("sendFollowUps", { thread: id }, "The thread must be an id.");
    await refused("sent", { thread: id, key: "key" }, "The thread must be an id.");
    await refused("stop", { thread: id }, "The thread must be an id.");
    await refused("open", { thread: id }, "The thread must be an id.");
    await refused("close", { thread: id }, "The thread must be an id.");
    await refused("entries", { thread: id, order: "ascending", limit: 1 }, "The thread must be an id.");
  }
  for (const key of [null, 1, "", "a key", long(65)]) {
    await refused("send", { thread: thread.id, prompt: "Hello", key }, "The key must be 1 to 64 letters or digits.");
    await refused("sent", { thread: thread.id, key }, "The key must be 1 to 64 letters or digits.");
  }
  const whole = `must be a whole number from 0 to ${Number.MAX_SAFE_INTEGER}.`;
  for (const entry of [null, "1", -1, 1.5, 2 ** 60, Number.NaN]) {
    await refused("open", { thread: thread.id, from: entry }, `The entry ${whole}`);
    const page = { thread: thread.id, order: "ascending", limit: 1 };
    await refused("entries", { ...page, minEntryId: entry }, `The first entry ${whole}`);
    await refused("entries", { ...page, maxEntryId: entry }, `The last entry ${whole}`);
    await refused("editFollowUp", { thread: thread.id, id: entry, prompt: "Hello" }, `The follow-up ${whole}`);
    await refused("removeFollowUp", { thread: thread.id, id: entry }, `The follow-up ${whole}`);
  }
  // An id that is none of a project or of a thread: the engine says so.
  await refused("deleteProject", { id: "99" }, "No such project.");
  await refused("updateProject", { id: "99", name: "Two" }, "No such project.");
  await refused("createThread", { project: "99", model, effort: "low" }, "No such project.");
  await refused("updateThread", { id: "99", pinned: true }, "No such thread.");
  await refused("send", { thread: "99", prompt: "Hello" }, "No such thread.");
  await refused("editFollowUp", { thread: "99", id: 1, prompt: "Hello" }, "No such thread.");
  await refused("removeFollowUp", { thread: "99", id: 1 }, "No such thread.");
  await refused("sendFollowUps", { thread: "99" }, "No such thread.");
  await refused("stop", { thread: "99" }, "No such thread.");
  await refused("stop", { thread: thread.id, now: true }, "Unknown argument: now");
  await refused("sendFollowUps", { thread: thread.id, id: 1 }, "Unknown argument: id");
  await refused("removeFollowUp", { thread: thread.id, id: 1, prompt: "" }, "Unknown argument: prompt");
  await refused("open", { thread: "99" }, "No such thread.");
  await refused("entries", { thread: "99", order: "ascending", limit: 1 }, "No such thread.");

  // Texts, and their lengths.
  for (const name of [undefined, null, 1, ["Two"], { name: "Two" }]) {
    await refused("createProject", { name, folder: project.folder }, "The name must be a text.");
    await refused("createProject", { name: "Two", folder: name }, "The folder must be a text.");
    await refused("updateThread", { id: thread.id, title: name ?? 1 }, "The title must be a text.");
    await refused("send", { thread: thread.id, prompt: name }, "The prompt must be a text.");
    await refused("editFollowUp", { thread: thread.id, id: 1, prompt: name }, "The prompt must be a text.");
    await refused(
      "updateThread",
      { id: thread.id, model: { provider: name, id: "scripted" } },
      "The provider must be a text.",
    );
    await refused(
      "updateThread",
      { id: thread.id, model: { provider: "fake", id: name } },
      "The model must be a text.",
    );
    await refused(
      "createThread",
      { project: project.id, model: { provider: name, id: "scripted" }, effort: "low" },
      "The provider must be a text.",
    );
    await refused(
      "createThread",
      { project: project.id, model: { provider: "fake", id: name }, effort: "low" },
      "The model must be a text.",
    );
  }
  await refused("updateProject", { id: project.id, name: 1 }, "The name must be a text.");
  await refused("updateProject", { id: project.id, folder: null }, "The folder must be a text.");
  await refused(
    "createProject",
    { name: long(201), folder: project.folder },
    "The name is longer than 200 characters.",
  );
  await refused("createProject", { name: "Two", folder: long(4097) }, "The folder is longer than 4096 characters.");
  await refused("updateProject", { id: project.id, name: long(201) }, "The name is longer than 200 characters.");
  await refused("updateProject", { id: project.id, folder: long(4097) }, "The folder is longer than 4096 characters.");
  await refused("updateThread", { id: thread.id, title: long(201) }, "The title is longer than 200 characters.");
  await refused("send", { thread: thread.id, prompt: long(262_145) }, "The prompt is longer than 262144 characters.");
  await refused(
    "editFollowUp",
    { thread: thread.id, id: 1, prompt: long(262_145) },
    "The prompt is longer than 262144 characters.",
  );
  await refused(
    "createThread",
    { project: project.id, model: { provider: long(201), id: "scripted" }, effort: "low" },
    "The provider is longer than 200 characters.",
  );

  // The other arguments.
  for (const flag of [null, 0, 1, "true", "", []]) {
    await refused("updateThread", { id: thread.id, pinned: flag }, "The pin must be true or false.");
    await refused("updateThread", { id: thread.id, archived: flag }, "The archive must be true or false.");
    await refused("updateThread", { id: thread.id, unread: flag }, "The unread mark must be true or false.");
  }
  for (const effort of [undefined, null, "", "extreme", "toString", 1, ["low"]]) {
    await refused("createThread", { project: project.id, model, effort }, "The effort is not one slk knows.");
    if (effort !== undefined)
      await refused("updateThread", { id: thread.id, effort }, "The effort is not one slk knows.");
  }
  for (const given of [undefined, null, "fake/scripted", ["fake", "scripted"]]) {
    await refused("createThread", { project: project.id, model: given, effort: "low" }, "The arguments are missing.");
    if (given !== undefined)
      await refused("updateThread", { id: thread.id, model: given }, "The arguments are missing.");
  }
  await refused("updateThread", { id: thread.id, model: { ...model, name: "Scripted" } }, "Unknown argument: name");
  await refused(
    "createThread",
    { project: project.id, model: { ...model, name: "Scripted" }, effort: "low" },
    "Unknown argument: name",
  );
  for (const order of [undefined, null, "", "up", 1]) {
    await refused("entries", { thread: thread.id, order, limit: 1 }, "The order is missing.");
  }
  for (const limit of [undefined, null, "1", -1, 1.5, 101]) {
    await refused(
      "entries",
      { thread: thread.id, order: "ascending", limit },
      "The limit must be a whole number from 0 to 100.",
    );
  }
  await refused("entries", { thread: thread.id, order: "ascending", limit: 0 }, "The limit must be at least 1.");

  // Open threads: not twice, not more than 16, and none is closed that is not open.
  await refused("close", { thread: thread.id }, "This thread is not open.");
  const others: Thread[] = [];
  for (let i = 0; i < 16; i++) others.push(await host.thread(project));
  // The lists that tell of the new threads.
  for (let i = 0; i < 16; i++) expect(await socket.next()).toMatchObject({ type: "lists" });
  for (const [index, other] of others.entries()) {
    const opened = await socket.ask({ type: "request", id: 1000 + index, method: "open", args: { thread: other.id } });
    expect(opened).toMatchObject({ type: "answer", id: 1000 + index, result: { entries: [] } });
  }
  await refused("open", { thread: others[0]!.id }, "This thread is already open.");
  await refused("open", { thread: thread.id }, "Too many threads are open.");
  expect(await socket.ask({ type: "request", id: 2000, method: "close", args: { thread: others[0]!.id } })).toEqual({
    type: "answer",
    id: 2000,
    result: null,
  });
  expect(await socket.ask({ type: "request", id: 2001, method: "open", args: { thread: thread.id } })).toMatchObject({
    type: "answer",
    id: 2001,
  });

  // Nothing of all that reached the engine, and the socket still takes a request.
  expect(host.projects()).toEqual(lists.projects);
  expect(host.threads().slice(16)).toEqual(lists.threads);
  const id = ++lastId;
  const changed = await socket.ask({
    type: "request",
    id,
    method: "updateThread",
    args: { id: thread.id, pinned: true },
  });
  expect(changed).toMatchObject({ type: "lists", projects: lists.projects });
  expect((changed as { threads: Thread[] }).threads[0]).toEqual({ ...thread, pinned: true });
  expect(await socket.next()).toEqual({ type: "answer", id, result: { ...thread, pinned: true } });
  await when(host.sync.threads, (rows) => rows[0]!.pinned);

  // A message of more than 1 MiB closes the socket that sent it, and no other.
  void socket.ask({ type: "request", id: 1, method: "send", args: { thread: thread.id, prompt: long(1024 * 1024) } });
  expect(await socket.closed).toBe(1009);
  expect(host.sync.sockets).toHaveLength(1);
  expect((await host.sync.updateThread(thread.id, { pinned: false })).pinned).toBe(false);
  expect(host.requests()).toEqual([]);
  expect(await host.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
});

test("the lists that a request changed arrive before its answer", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  host.provider.script({ chunks: ["Hi."] });
  await host.sync.send(thread.id, "Hello");
  await host.sync.updateThread(thread.id, { pinned: true });
  await host.sync.deleteProject(project.id);

  const { messages } = host.sync;
  const answers = messages.flatMap((message, index) => (message.type === "answer" ? [index] : []));
  expect(answers).toHaveLength(5);
  /** The lists the client had when the answer came. */
  const listsAt = (answer: number) =>
    messages.slice(0, answers[answer]).findLast((message) => message.type === "lists");
  expect(listsAt(0)).toMatchObject({ projects: [project], threads: [] });
  expect(listsAt(1)).toMatchObject({ threads: [thread] });
  expect(listsAt(2)).toMatchObject({ threads: [{ title: "Hello", state: "working" }] });
  expect(listsAt(3)).toMatchObject({ threads: [{ pinned: true }] });
  expect(listsAt(4)).toMatchObject({ projects: [{ deleted: true }], threads: [{ archived: true }] });
});

test("two clients see each other's changes, and follow the same reply to the same text", async () => {
  await using host = await start();
  const [one, two] = [host.sync, host.client()];
  await when(two.status, connected);

  const project = await host.project();
  expect(await when(two.projects, (projects) => projects.length === 1)).toEqual([project]);
  const thread = await two.createThread({
    project: project.id,
    model: { provider: "fake", id: "scripted" },
    effort: "low",
  });
  expect(await when(one.threads, (rows) => rows.length === 1)).toEqual([thread]);

  // Every text each of them shows of the reply while it is written.
  const shown = [new Set<string>(), new Set<string>()];
  const opened = [one.open(thread.id), two.open(thread.id)];
  for (const [index, copy] of opened.entries()) {
    copy.subscribe(() => shown[index]!.add(partial(copy.get().view!)));
  }
  const chunks = Array.from({ length: 30 }, (_, index) => `word${index} `);
  host.provider.script({ chunks, everyMs: 10 });
  await one.send(thread.id, "Hello");
  for (const [index, client] of [one, two].entries()) {
    const rows = await when(client.threads, (rows) => rows[0]!.state === "idle");
    expect(rows[0]).toMatchObject({ title: "Hello", unread: true, lastLine: chunks.join("").trim() });
    const view = (await when(opened[index]!, (copy) => transcript(copy.view!).length === 2)).view!;
    expect(transcript(view)).toEqual(["Hello", chunks.join("")]);
    expect(partial(view)).toBe("");
    // In parts, each one the text before it and more.
    const parts = [...shown[index]!].filter((text) => text !== "");
    expect(parts.length).toBeGreaterThan(10);
    for (const part of parts) expect(part).toBe(chunks.join("").slice(0, part.length));
    for (const [at, part] of parts.entries()) expect(part.length).toBeGreaterThan(parts[at - 1]?.length ?? 0);
  }
  expect(opened[0]!.get().view).toEqual(opened[1]!.get().view!);
});

test("what did not change keeps its identity", async () => {
  await using host = await start();
  const project = await host.project();
  const [first, second] = [await host.thread(project), await host.thread(project)];
  const [projects, threads] = [host.sync.projects.get(), host.sync.threads.get()];
  const copy = host.sync.open(first.id);
  const { view } = await when(copy, (copy) => copy.view !== undefined);

  await host.sync.updateThread(first.id, { title: "Renamed" });
  expect(host.sync.projects.get()).toBe(projects);
  expect(host.sync.threads.get()).not.toBe(threads);
  expect(host.sync.threads.get()).toEqual([second, { ...first, title: "Renamed" }]);
  expect(host.sync.threads.get()[0]).toBe(threads[0]!);
  // Not a change of the transcript.
  expect(copy.get().view).toBe(view);
  expect(host.sync.open(first.id)).toBe(copy);

  // A change that changes nothing.
  const renamed = host.sync.threads.get();
  await host.sync.updateThread(first.id, { title: "Renamed" });
  expect(host.sync.messages.at(-2)).toMatchObject({ type: "lists" });
  expect(host.sync.threads.get()).toBe(renamed);
});

test("a client that was away catches up with what it missed, and with nothing else", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  await host.ask(thread, "First", "One.");
  const reader = host.client();
  const copy = reader.open(thread.id);
  const first = (await when(copy, (copy) => copy.view !== undefined)).view!;
  expect(transcript(first)).toEqual(["First", "One."]);
  /** The views the host answered the reader's `open` with: all of the thread at first, later what the reader asked for. */
  const views = () =>
    reader.messages.flatMap((message) =>
      message.type === "answer" ? [message.result as { before?: number; entries: { id: number }[] }] : [],
    );
  // The prompt, what the first prompt of a thread tells the model of its tools, and the reply.
  expect(views()).toHaveLength(1);
  expect(views()[0]!.entries.map((entry) => entry.id)).toEqual(items(first) as number[]);
  expect(items(first)).toHaveLength(3);
  expect(views()[0]!.before).toBeUndefined();

  // Away in the middle of a reply: after its first 5 chunks, until it has 20 of its 30.
  const chunks = Array.from({ length: 30 }, (_, index) => `word${index} `);
  const [leave, back] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  host.provider.script({
    chunks: [...chunks.slice(0, 5), leave.promise, ...chunks.slice(5, 20), back.promise, ...chunks.slice(20)],
  });
  await host.sync.send(thread.id, "Second");
  const before = (await when(copy, (copy) => partial(copy.view!) === chunks.slice(0, 5).join(""))).view!;
  reader.offline();
  await when(reader.status, (status) => status === "connecting");
  await expect(reader.send(thread.id, "Third")).rejects.toThrow("Not connected to slk.");
  // The copy stays as it was, to read, while the reply goes on.
  leave.resolve();
  const other = host.sync.open(thread.id);
  await when(other, (copy) => copy.view !== undefined && partial(copy.view) === chunks.slice(0, 20).join(""));
  expect(copy.get().view).toBe(before);
  expect(reader.status.get()).toBe("connecting");

  reader.online();
  await when(reader.status, connected);
  const resumed = (await when(copy, (copy) => copy.view !== before)).view!;
  // The view begins after the newest entry the reader had, which is the prompt, and brings the reply so far.
  expect(views()).toHaveLength(2);
  expect(views()[1]).toMatchObject({ before: items(before).at(-1), entries: [] });
  expect(transcript(resumed)).toEqual(["First", "One.", "Second"]);
  expect(partial(resumed)).toBe(chunks.slice(0, 20).join(""));
  back.resolve();
  await host.row(thread, (row) => row.state === "idle");
  const second = (await when(copy, (copy) => transcript(copy.view!).length === 4)).view!;
  expect(transcript(second)).toEqual(["First", "One.", "Second", chunks.join("")]);

  // Away while a whole reply is written.
  reader.offline();
  await host.ask(thread, "Third", "Three.");
  reader.online();
  const third = (await when(copy, (copy) => transcript(copy.view!).length === 6)).view!;
  expect(transcript(third)).toEqual(["First", "One.", "Second", chunks.join(""), "Third", "Three."]);
  expect(views()).toHaveLength(3);
  expect(views()[2]).toMatchObject({ before: items(second).at(-1), entries: [{}, {}] });
  expect(items(third).slice(0, items(second).length)).toEqual(items(second));
  expect(views()[2]!.entries.map((entry) => entry.id)).toEqual(items(third).slice(items(second).length) as number[]);

  // Without a gap, and as a client has it that opens the thread now.
  expect(items(third).every((item) => typeof item === "number")).toBe(true);
  const late = host.client();
  const whole = (await when(late.open(thread.id), (copy) => copy.view !== undefined)).view!;
  expect(third).toEqual(whole);
  // The sockets that the reader left closed without a word of the host's.
  expect(await host.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
});

test("connects again by itself, later and later", async () => {
  await using host = await start();
  // At once, then after 100 ms, 200 ms and 400 ms. Each wait is held against two timers of this process, set as a
  // socket closes: one 1 ms shorter, before the client sets its own, and one 1 ms longer, after it. The next try is
  // made between the two. A busy machine makes them as late as the client's own, so the check does not depend on the
  // machine's load.
  const waits = [0, 100, 200, 400];
  let reachable = true;
  const made: WebSocket[] = [];
  /** For each wait, the sockets and the status when the shorter timer fired, and the sockets when the longer one did. */
  const tries: Promise<[[number, string], number]>[] = [];
  const after = <T>(ms: number, read: () => T) => new Promise<T>((resolve) => setTimeout(() => resolve(read()), ms));
  const sync = host.client({
    socket() {
      // Nothing listens on port 1: the socket closes at once, as without a network.
      const address = reachable ? `ws://127.0.0.1:${host.port}/api/ws` : "ws://127.0.0.1:1/";
      const socket = new WebSocket(address, { headers: { Cookie: host.cookie } });
      const wait = waits[made.push(socket) - 1];
      // Before the client's own listener, which sets its timer; the microtask runs after it.
      socket.addEventListener("close", () => {
        if (wait === undefined) return;
        const shorter = after(Math.max(0, wait - 1), () => [made.length, sync.status.get()] as [number, string]);
        tries.push(
          new Promise((resolve) =>
            queueMicrotask(() => resolve(Promise.all([shorter, after(wait + 1, () => made.length)]))),
          ),
        );
        // The network is back during the last wait, and nobody says so: the try after it finds the host.
        if (wait === waits.at(-1)) reachable = true;
      });
      return socket;
    },
  });
  await when(sync.status, connected);
  reachable = false;
  made[0]!.close();
  await when(sync.status, (status) => status === "connecting");
  await when(sync.status, connected);
  // The cut socket, then one more for each wait.
  expect(await Promise.all(tries)).toEqual(waits.map((_, index) => [[index + 1, "connecting"], index + 2]));
  expect(made.length).toBe(waits.length + 1);
  // The connection that was made again works.
  expect((await host.project()).name).toBe("One");
  await when(sync.projects, (projects) => projects.length === 1);
});

test("a request that the connection was lost under fails, and is not sent again", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const failing = host.client();
  await when(failing.status, connected);
  host.provider.script({ chunks: ["Hi."] });
  // The host gets the prompt, as another client sees, and its answer does not reach the client that sent it.
  failing.deafen();
  const sent = failing.send(thread.id, "Hello");
  await host.row(thread, (row) => row.title === "Hello");
  failing.sockets.at(-1)!.close();
  await expect(sent).rejects.toThrow("The connection to slk was lost before it answered.");

  await when(failing.status, connected);
  expect(failing.sockets).toHaveLength(2);
  expect(await host.row(thread, (row) => row.state === "idle")).toMatchObject({ title: "Hello", lastLine: "Hi." });
  expect(transcript((await host.watch(thread.id)).view)).toEqual(["Hello", "Hi."]);
  expect(host.requests()).toHaveLength(1);
});

test("a prompt that is sent again with its key is taken once, also by the next host, and the host says which it has", async () => {
  const first = await start();
  const project = await first.project();
  const [thread, other] = [await first.thread(project), await first.thread(project)];
  const failing = first.client();
  await when(failing.status, connected);
  first.provider.script({ chunks: ["Hi."] });
  expect(await failing.sent(thread.id, "key-1")).toBe(false);
  // The host stores the prompt, and the connection is cut before its answer.
  failing.deafen();
  const lost = failing.send(thread.id, "Hello", undefined, "key-1");
  await first.row(thread, (row) => row.state === "idle" && row.lastLine === "Hi.");
  failing.sockets.at(-1)!.close();
  await expect(lost).rejects.toBeInstanceOf(Lost);
  await when(failing.status, connected);
  expect(await failing.sent(thread.id, "key-1")).toBe(true);
  const { activity } = await first.row(thread, () => true);
  await failing.send(thread.id, "Hello", undefined, "key-1");
  expect(transcript((await first.watch(thread.id)).view)).toEqual(["Hello", "Hi."]);
  expect(await first.row(thread, () => true)).toMatchObject({ state: "idle", activity });

  // Kept with the thread, not by the host's process; and a key is of one thread.
  await first.stop({ keep: true });
  await first.provider.stop();
  await using host = await start({ folder: first.folder });
  await host.sync.send(thread.id, "Hello", undefined, "key-1");
  expect(await host.sync.sent(thread.id, "key-1")).toBe(true);
  expect(await host.sync.sent(other.id, "key-1")).toBe(false);
  expect(transcript((await host.watch(thread.id)).view)).toEqual(["Hello", "Hi."]);
  expect(host.requests()).toEqual([]);
  host.provider.script({ chunks: ["Hi again."] });
  await host.sync.send(thread.id, "Hello", undefined, "key-2");
  await host.row(thread, (row) => row.state === "idle" && row.lastLine === "Hi again.");
  expect(transcript((await host.watch(thread.id)).view)).toEqual(["Hello", "Hi.", "Hello", "Hi again."]);
});

test("a view and a page of entries are 1 MB at most, without what the client does not show, and all of it can be loaded", async () => {
  await using host = await start();
  const project = await host.project("One", { allowAll: true });
  const answers = (client: { messages: HostMessage[] }) =>
    client.messages.flatMap((message) =>
      message.type === "answer" ? [Buffer.byteLength(JSON.stringify(message))] : [],
    );

  // What a file holds is not sent, only how many lines of it were read: 5 times 46 KB are a small view.
  const reading = await host.thread(project);
  writeFileSync(
    join(project.folder, "a.txt"),
    Array.from({ length: 1000 }, (_, line) => `${line} ${"x".repeat(40)}`).join("\n"),
  );
  const read = { name: "read", args: { path: "a.txt" } };
  host.provider.script({ chunks: [], tool: Array.from({ length: 5 }, () => read) });
  await host.ask(reading, "Read it", "Read.");
  const first = host.client();
  const { view } = await when(first.open(reading.id), (copy) => copy.view !== undefined);
  expect(Math.max(...answers(first))).toBeLessThan(20_000);
  const results = view!.items.flatMap((item) => toolResultOf(item) ?? []);
  expect(results).toHaveLength(5);
  expect(results[0]).toMatchObject({ text: "", failed: false, details: { lines: 1000 } });
  // The model got it whole.
  expect(JSON.stringify(host.requests().at(-1)!.messages)).toContain(`999 ${"x".repeat(40)}`);

  // What is shown is sent: 21 commands with 49 KB of output each, more than one message takes, in
  // signs of 3 bytes, which the fake model has the room for. One client has the
  // thread open meanwhile, one had it open and is away, and one opens it after that.
  const running = await host.thread(project);
  const [present, away, late] = [host.client(), host.client(), host.client()];
  const [seen, missed] = [present.open(running.id), away.open(running.id)];
  for (const copy of [seen, missed]) await when(copy, (copy) => copy.view !== undefined);
  away.offline();
  const command = { name: "bash", args: { command: `yes '${"€".repeat(40)}' | head -400` } };
  host.provider.script({ chunks: [], tool: Array.from({ length: 21 }, () => command) });
  await host.ask(running, "Run it", "Ran.");
  const all = await when(seen, (copy) => items(copy.view!).length >= 24 && liveOf(copy.view!)?.run === undefined);

  const opened = late.open(running.id);
  await when(opened, (copy) => copy.view !== undefined);
  expect(opened.get().view!.items[0]!.kind).toBe("earlier");
  while (opened.get().view!.items[0]!.kind === "earlier") await opened.loadEarlier();
  expect(items(opened.get().view!)).toEqual(items(all.view!));

  away.online();
  const gap = () => missed.get().view!.items.find((item) => item.kind === "gap" || item.kind === "earlier");
  await when(missed, (copy) => copy.view!.items.length > 1 && gap() !== undefined);
  for (let missing = gap(); missing; missing = gap()) {
    await (missing.kind === "gap" ? missed.fillGap(missing) : missed.loadEarlier());
  }
  expect(items(missed.get().view!)).toEqual(items(all.view!));
  for (const client of [late, away]) expect(Math.max(...answers(client))).toBeLessThan(1_050_000);
}, 20_000);

test("the lists are compressed on the way to a client that takes that", async () => {
  await using host = await start();
  const project = await host.project();
  for (let index = 0; index < 60; index++) await host.thread(project);
  const bytes = async (extension: string) => {
    const received = Promise.withResolvers<number>();
    let size = 0;
    const socket = connectTcp(host.port, "127.0.0.1", () =>
      socket.write(
        `GET /api/ws HTTP/1.1\r\nHost: 127.0.0.1:${host.port}\r\nCookie: ${host.cookie}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString("base64")}\r\n${extension}\r\n`,
      ),
    );
    socket.once("data", () => {
      socket.on("data", (data) => (size += data.length));
      // The hello, masked with zeros, as a client's frames are.
      const hello = Buffer.from(JSON.stringify({ type: "hello", build: host.build }));
      socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | hello.length, 0, 0, 0, 0]), hello]));
      setTimeout(() => received.resolve(size), 300);
    });
    const total = await received.promise;
    socket.destroy();
    return total;
  };
  const whole = await bytes("");
  const compressed = await bytes("Sec-WebSocket-Extensions: permessage-deflate\r\n");
  expect(whole).toBeGreaterThan(15_000);
  expect(compressed).toBeLessThan(whole / 2);
});

test("a client of another build is told so, once, and gets nothing else", async () => {
  await using host = await start();
  await host.project();
  const old = host.client({ build: "0000000000000000" });
  await when(old.status, (status) => status === "stale");
  expect(old.messages).toEqual([{ type: "stale", build: host.build }]);
  await expect(old.createProject({ name: "Two", folder: host.folder })).rejects.toThrow("Not connected to slk.");
  // It does not try again: only a new page has the new build.
  await Bun.sleep(300);
  old.wake();
  expect(old.sockets).toHaveLength(1);
  expect(old.status.get()).toBe("stale");
  expect(old.projects.get()).toEqual([]);
  expect(host.projects()).toHaveLength(1);
});

test("the host answers a ping at once, and refuses one with arguments", async () => {
  await using host = await start();
  const client = host.client();
  await when(client.status, connected);
  expect(await client.request("ping", {})).toBeNull();
  await expect(client.request("ping", { at: 1 })).rejects.toThrow("Unknown argument: at");
});

test("a connection that is open and dead is noticed when the client wakes, and made again; one that answers is kept", async () => {
  await using host = await start();
  const client = host.client();
  await when(client.status, connected);
  // Woken while the connection works: it asks the host, which answers, and keeps the connection.
  client.wake();
  await Bun.sleep(1800);
  expect(client.sockets).toHaveLength(1);
  expect(client.status.get()).toBe("connected");
  expect(client.messages.filter((message) => message.type === "answer" && message.result === null)).toHaveLength(1);

  // Nothing of the host's reaches the client any more, and the socket stays open, as after a phone slept.
  client.deafen();
  const began = performance.now();
  client.wake();
  await when(client.status, (status) => status === "connecting");
  // It waited 1.5 s for the answer, and not for the host's idle timeout.
  expect(performance.now() - began).toBeGreaterThanOrEqual(1400);
  expect(performance.now() - began).toBeLessThan(5000);
  await when(client.status, connected);
  expect(client.sockets).toHaveLength(2);
  expect((await host.project()).name).toBe("One");
  await when(client.projects, (projects) => projects.length === 1);
});

test("closing a thread stops its changes, for that client alone", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const [closing, staying] = [host.sync, host.client()];
  const copies = [closing.open(thread.id), staying.open(thread.id)];
  for (const copy of copies) await when(copy, (copy) => copy.view !== undefined);
  // The thread is closed after the first 5 chunks of the reply.
  const chunks = Array.from({ length: 30 }, (_, index) => `word${index} `);
  const closed = Promise.withResolvers<void>();
  host.provider.script({ chunks: [...chunks.slice(0, 5), closed.promise, ...chunks.slice(5)] });
  await closing.send(thread.id, "Hello");
  await when(copies[0]!, (copy) => partial(copy.view!) === chunks.slice(0, 5).join(""));

  closing.close(thread.id);
  const before = closing.messages.length;
  // The answer to the close is the last of the thread that the host sends.
  await until(
    () => closing.messages.slice(before),
    (messages) => messages.some((message) => message.type === "answer"),
  );
  const answered = closing.messages.findLastIndex((message) => message.type === "answer");
  closed.resolve();
  await host.row(thread, (row) => row.state === "idle");
  const view = (await when(copies[1]!, (copy) => transcript(copy.view!).length === 2)).view!;
  expect(transcript(view)).toEqual(["Hello", chunks.join("")]);
  expect(closing.messages.slice(answered + 1).map((message) => message.type)).toEqual(["lists"]);
  // The closed thread opens again, with all of it.
  const again = (await when(closing.open(thread.id), (copy) => copy.view !== undefined)).view!;
  expect(again).toEqual(view);
});

test("loads earlier entries, and fills the gap of a client that missed more than a view holds", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  await host.ask(thread, "Prompt 0", "Reply 0");
  const away = host.client();
  const copy = away.open(thread.id);
  // The entries of the first prompt and its reply.
  const had = items((await when(copy, (copy) => copy.view !== undefined)).view!);
  away.offline();
  const texts = ["Prompt 0", "Reply 0"];
  for (let index = 1; index <= 60; index++) {
    await host.ask(thread, `Prompt ${index}`, `Reply ${index}`);
    texts.push(`Prompt ${index}`, `Reply ${index}`);
  }

  // A client that opens the thread now gets the newest 50 entries, and the rest when it asks.
  const late = host.client().open(thread.id);
  const newest = (await when(late, (copy) => copy.view !== undefined)).view!;
  expect(items(newest)[0]).toBe("earlier");
  expect(transcript(newest)).toEqual(texts.slice(-50));
  await late.loadEarlier();
  expect(items(late.get().view!)[0]).toBe("earlier");
  expect(transcript(late.get().view!)).toEqual(texts.slice(-100));
  await late.loadEarlier();
  expect(transcript(late.get().view!)).toEqual(texts);
  expect(items(late.get().view!).every((item) => typeof item === "number")).toBe(true);
  const all = late.get().view!;
  await late.loadEarlier();
  expect(late.get().view).toBe(all);

  // The client that was away has the entries it had and gets the newest 50, with a gap between them.
  away.online();
  const gapped = (await when(copy, (copy) => transcript(copy.view!).length > 2)).view!;
  expect(transcript(gapped)).toEqual([...texts.slice(0, 2), ...texts.slice(-50)]);
  expect(had).toHaveLength(3);
  expect(had).toEqual(items(all).slice(0, 3));
  expect(items(gapped).slice(0, had.length + 2)).toEqual([...had, "gap", items(all).at(-50)!]);
  const gap = () => copy.get().view!.items.find((item): item is Gap => item.kind === "gap");
  expect(gap()).toEqual({ kind: "gap", after: had.at(-1) as number, upTo: items(all).at(-50) as number } as Gap);
  await copy.fillGap(gap()!);
  expect(transcript(copy.get().view!)).toEqual([...texts.slice(0, 52), ...texts.slice(-50)]);
  await copy.fillGap(gap()!);
  expect(gap()).toBeUndefined();
  expect(copy.get().view).toEqual(all);
});

/**
 * A WebSocket of a signed-in browser that can stop reading, as a phone does whose network stalls: as much of
 * `WebSocket` as web/sync.ts uses, on a TCP socket. `messages` counts the messages it took.
 */
class StallingSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  messages = 0;
  #socket: Socket;
  #upgraded = false;
  #chunks: Buffer[] = [];
  #size = 0;
  /** The bytes that have to be there before the next step: a frame's first two, its head, all of it. */
  #needs = 2;

  constructor(host: Host) {
    this.#socket = connectTcp(host.port, "127.0.0.1");
    this.#socket.write(
      `GET /api/ws HTTP/1.1\r\nHost: 127.0.0.1:${host.port}\r\nCookie: ${host.cookie}\r\nConnection: Upgrade\r\n` +
        "Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: c2xrc2xrc2xrc2xrc2xrcw==\r\n\r\n",
    );
    this.#socket.on("data", (chunk: Buffer) => this.#take(chunk));
    this.#socket.on("close", () => this.onclose?.());
  }

  stall() {
    this.#socket.pause();
  }
  resume() {
    this.#socket.resume();
  }
  send(text: string) {
    this.#frame(0x1, Buffer.from(text));
  }
  close() {
    this.#socket.destroy();
  }

  /** Writes a frame, masked as a client's must be, with a key of zeros that changes nothing. */
  #frame(opcode: number, payload: Buffer) {
    const head = Buffer.alloc(payload.length < 126 ? 6 : 8);
    head[0] = 0x80 | opcode;
    if (payload.length < 126) head[1] = 0x80 | payload.length;
    else {
      head[1] = 0x80 | 126;
      head.writeUInt16BE(payload.length, 2);
    }
    this.#socket.write(Buffer.concat([head, payload]));
  }

  #take(chunk: Buffer) {
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    while (this.#size >= this.#needs) {
      const all = Buffer.concat(this.#chunks);
      let rest: Buffer;
      if (!this.#upgraded) {
        const end = all.indexOf("\r\n\r\n");
        if (end < 0) {
          this.#needs = all.length + 1;
          this.#chunks = [all];
          return;
        }
        if (!all.toString("latin1", 0, 12).endsWith(" 101"))
          throw new Error(`the host refused the WebSocket: ${all.toString("latin1")}`);
        this.#upgraded = true;
        rest = all.subarray(end + 4);
        this.onopen?.();
      } else {
        const short = all[1]! & 0x7f;
        const head = short < 126 ? 2 : short === 126 ? 4 : 10;
        const length =
          all.length < head
            ? 0
            : short < 126
              ? short
              : short === 126
                ? all.readUInt16BE(2)
                : Number(all.readBigUInt64BE(2));
        if (all.length < head + length) {
          this.#needs = all.length < head ? head : head + length;
          this.#chunks = [all];
          return;
        }
        rest = all.subarray(head + length);
        const payload = all.subarray(head, head + length);
        const opcode = all[0]! & 0x0f;
        if (opcode === 0x9) this.#frame(0xa, payload);
        if (opcode === 0x1) {
          this.messages += 1;
          this.onmessage?.({ data: payload.toString() });
        }
      }
      this.#chunks = [rest];
      this.#size = rest.length;
      this.#needs = 2;
    }
  }
}

/** The memory of a process, in bytes. */
const memory = (pid: number) => Number(Bun.spawnSync(["ps", "-o", "rss=", "-p", String(pid)]).stdout.toString()) * 1024;

// 12 MB in 192 chunks: far more than the system keeps for a socket whose reader stalls, which is about 2 MB.
const chunk = "0123456789abcdef".repeat(4 * 1024);
const chunks = Array.from({ length: 192 }, () => chunk);
const size = chunk.length * chunks.length;

/**
 * Has a new host write a reply of 12 MB while `count` clients have its thread open and stop reading it after its
 * first part. Returns by how much the host's memory grew until the reply ended, and what the clients did when they
 * read again.
 */
async function streamTo(count: number) {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const sockets: StallingSocket[] = [];
  const clients = Array.from({ length: count }, () =>
    connect({
      build: host.build,
      socket() {
        sockets.push(new StallingSocket(host));
        return sockets.at(-1) as unknown as WebSocket;
      },
    }),
  );
  const copies = clients.map((client) => client.open(thread.id));
  for (const copy of copies) await when(copy, (copy) => copy.view !== undefined);

  host.provider.script({ chunks, everyMs: 2 });
  const before = memory(host.pid);
  await host.sync.send(thread.id, "Hello");
  for (const copy of copies) await when(copy, (copy) => partial(copy.view!).length > 0);
  for (const socket of sockets) socket.stall();
  const taken = sockets.map((socket) => socket.messages);
  // The reply ends while none of them reads, and a client that reads is not held up: it has the lists.
  await host.row(thread, (row) => row.state === "idle");
  const grown = memory(host.pid) - before;

  for (const socket of sockets) socket.resume();
  const texts: string[] = [];
  for (const copy of copies) {
    const view = (await when(copy, (copy) => transcript(copy.view!).length === 2)).view!;
    texts.push(partial(view) + transcript(view)[1]);
  }
  for (const client of clients) client.stop();
  expect(await host.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
  return { grown, texts, messages: sockets.map((socket, index) => socket.messages - taken[index]!) };
}

test("clients that stop reading do not make the host keep the reply for them, and catch up", async () => {
  // Eight of them, so that what the host would keep for them is far more than the reply itself, which the engine
  // holds too. The engine's own memory for the reply is what a host without them grows by.
  const alone = await streamTo(0);
  const stalled = await streamTo(8);
  const more = (stalled.grown - alone.grown) / size;
  // Keeping for each of the 8 what it has not read would be 8 times the reply's size, and more with what a message
  // adds. The bound is not tighter because two hosts that write the same reply differ by its size at times.
  expect(more).toBeLessThan(2);
  // Each on the socket it had: none was closed for being behind.
  expect(stalled.messages).toHaveLength(8);
  expect(stalled.texts).toHaveLength(8);
  for (const text of stalled.texts) expect(text === chunks.join("")).toBe(true);
  // What they missed came folded into a few messages, and not as one for each of the 192 chunks.
  for (const messages of stalled.messages) expect(messages).toBeLessThan(chunks.length / 2);
}, 60_000);

// The two sides alone, each with the other end made by the test: for what the tests above cannot bring about at a
// set moment. These do not run the host, so they are the same in all three runs.

/** The host's transport with an engine and a socket of the test's. */
function transportAlone() {
  // Push follows nothing here: test/push.test.ts tests it.
  const providers = { offered: () => [], settings: () => ({}), subscribe: () => () => {} };
  const transport = createTransport(
    "build",
    { follow: () => {} } as unknown as Push,
    providers as unknown as Providers,
  );
  /** What the engine was asked for, and what its watches were given. */
  const listeners: ((change: ThreadChange) => void | Promise<void>)[] = [];
  const stopped: number[] = [];
  const entries: PromiseWithResolvers<{ items: [] }>[] = [];
  transport.start({
    subscribe: () => () => {},
    subscribeFolders: () => () => {},
    projects: () => [],
    threads: () => [],
    watch: async () => {
      const index = listeners.length;
      return {
        view: { entries: [] },
        start: (listener: (change: ThreadChange) => void | Promise<void>) => void (listeners[index] = listener),
        stop: async () => void stopped.push(index),
      };
    },
    entries: () => (entries[entries.push(Promise.withResolvers()) - 1] as PromiseWithResolvers<{ items: [] }>).promise,
  } as unknown as Engine);
  /** A socket that takes all it is sent, or none of it, or drops it. */
  const socket = { sent: [] as HostMessage[], takes: 1 as 1 | -1 | 0, waiting: 0, closed: false };
  const server = {
    send(message: string) {
      if (socket.takes !== 0) socket.sent.push(JSON.parse(message));
      if (socket.takes === -1) socket.waiting += message.length;
      return socket.takes === 1 ? message.length : socket.takes;
    },
    getBufferedAmount: () => socket.waiting,
    close() {
      socket.closed = true;
      void handlers.close!(server, 1006, "");
    },
  } as never;
  const handlers = transport.websocket;
  void handlers.open!(server);
  let lastId = 0;
  const say = (message: object) => {
    void handlers.message!(server, JSON.stringify(message));
  };
  /** Sends a request, and gives the host a moment to work on it. */
  async function ask(method: string, args: object) {
    say({ type: "request", id: ++lastId, method, args });
    await Bun.sleep(0);
    return lastId;
  }
  say({ type: "hello", build: "build" });
  return {
    socket,
    listeners,
    stopped,
    entries,
    ask,
    drain: () => {
      void handlers.drain!(server);
    },
    close: () => {
      void handlers.close!(server, 1000, "");
    },
  };
}
const change = (text: string): ThreadChange => ({ view: {} as never, ops: [["a", text]] });
/** Whether a promise is settled a moment from now. */
const settled = (promise: unknown) =>
  Promise.race([Promise.resolve(promise).then(() => true), Bun.sleep(5).then(() => false)]);

test("the host: a change waits while the socket has something to send, and no longer than that or its thread", async () => {
  const { socket, listeners, stopped, ask, drain, close } = transportAlone();
  for (const thread of ["1", "2", "3"]) await ask("open", { thread });
  expect(socket.sent.map((message) => message.type)).toEqual([
    "models",
    "settings",
    "lists",
    "answer",
    "answer",
    "answer",
  ]);
  const ops = () => socket.sent.flatMap((message) => (message.type === "ops" ? [[message.thread, message.ops]] : []));

  // The client stops reading. The change that finds that out is sent, and the next ones of every thread wait.
  socket.takes = -1;
  await listeners[0]!(change("a"));
  const waiting = [listeners[0]!(change("b")), listeners[1]!(change("c")), listeners[2]!(change("d"))];
  expect(await Promise.all(waiting.map(settled))).toEqual([false, false, false]);
  expect(ops()).toEqual([["1", [["a", "a"]]]]);

  // A part of what waits is sent: they wait on.
  socket.waiting = 1;
  drain();
  expect(await Promise.all(waiting.map(settled))).toEqual([false, false, false]);
  // A thread is closed: its change is not sent, and its listener is free.
  await ask("close", { thread: "2" });
  expect(await Promise.all(waiting.map(settled))).toEqual([false, true, false]);
  expect(stopped).toEqual([1]);
  // All of it is sent: the first of them sends, which fills the socket again for the other.
  socket.waiting = 0;
  drain();
  expect(await Promise.all(waiting.map(settled))).toEqual([true, true, false]);
  expect(ops()).toEqual([
    ["1", [["a", "a"]]],
    ["1", [["a", "b"]]],
  ]);
  // The socket closes: every watch is stopped, nothing more is sent, and nothing waits.
  close();
  expect(await Promise.all(waiting.map(settled))).toEqual([true, true, true]);
  expect(stopped.sort()).toEqual([0, 1, 2]);
  expect(ops()).toHaveLength(2);
});

test("the host: a client that missed more than 2 MB of a thread starts over", async () => {
  const { socket, listeners, stopped, ask, drain } = transportAlone();
  await ask("open", { thread: "1" });
  // The client stops reading: the first change after that waits, and the engine folds the ones after it into the next.
  socket.takes = -1;
  await listeners[0]!(change("a"));
  const first = listeners[0]!(change("b"));
  socket.takes = 1;
  socket.waiting = 0;
  drain();
  await first;
  expect(socket.closed).toBe(false);
  // One entry would be no smaller in a view of its own. Two are.
  const text = "€".repeat(700_000);
  await listeners[0]!({ view: {} as never, ops: [["p", ["entries"], 1, 0, [text]]] });
  expect(socket.closed).toBe(false);
  await listeners[0]!({ view: {} as never, ops: [["p", ["entries"], 1, 0, [text, "c"]]] });
  expect(socket.closed).toBe(true);
  expect(stopped).toEqual([0]);
  expect(socket.sent.filter((message) => message.type === "ops")).toHaveLength(3);
});

test("the host: closes a socket that dropped a message, and works on 64 requests of a client at most", async () => {
  const { socket, entries, ask } = transportAlone();
  for (let index = 0; index < 70; index++) await ask("entries", { thread: "1", order: "ascending", limit: 1 });
  expect(entries).toHaveLength(64);
  // After the models, the settings and the lists.
  expect(socket.sent.slice(3)).toEqual(
    [65, 66, 67, 68, 69, 70].map((id) => ({
      type: "error",
      id,
      error: "Too many requests are waiting for their answers.",
    })),
  );
  // A close is taken all the same, and refused here for what it asks.
  const close = await ask("close", { thread: "1" });
  expect(socket.sent.at(-1)).toEqual({ type: "error", id: close, error: "This thread is not open." });
  // An answer makes room for the next request.
  entries[0]!.resolve({ items: [] });
  await Bun.sleep(0);
  await ask("entries", { thread: "1", order: "ascending", limit: 1 });
  expect(socket.sent.at(-1)).toEqual({ type: "answer", id: 1, result: { items: [] } });
  expect(entries).toHaveLength(65);

  // The socket drops what it is sent, as one does that is too far behind: the client has to start over.
  socket.takes = 0;
  entries[1]!.resolve({ items: [] });
  await Bun.sleep(0);
  expect(socket.closed).toBe(true);
});

/** The client with sockets of the test's, which open when the test says so. */
function clientAlone() {
  type Socket = { sent: string[]; closed: boolean; open(): void; close(): void; receive(message: HostMessage): void };
  const sockets: Socket[] = [];
  const sync = connect({
    build: "build",
    socket() {
      const socket = {
        sent: [] as string[],
        closed: false,
        onopen: undefined as undefined | (() => void),
        onmessage: undefined as undefined | ((event: { data: string }) => void),
        onclose: undefined as undefined | (() => void),
        send: (message: string) => void socket.sent.push(message),
        close() {
          socket.closed = true;
          queueMicrotask(() => socket.onclose?.());
        },
        open: () => socket.onopen!(),
        receive: (message: HostMessage) => socket.onmessage!({ data: JSON.stringify(message) }),
      };
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  });
  return { sync, sockets };
}

test("the client: waking it does not wait for a try that hangs, and fails what that try was asked", async () => {
  const { sync, sockets } = clientAlone();
  // The first socket never opens.
  sync.wake();
  expect(sockets.map((socket) => socket.closed)).toEqual([true, false]);
  // The second opens, and the host does not answer.
  sockets[1]!.open();
  const sent = sync.createProject({ name: "One", folder: "/" });
  // The hello, what the page shows, and the request.
  expect(sockets[1]!.sent.map((message) => JSON.parse(message).type)).toEqual(["hello", "presence", "request"]);
  sync.wake();
  await expect(sent).rejects.toThrow("The connection to slk was lost before it answered.");
  expect(sockets.map((socket) => socket.closed)).toEqual([true, true, false]);
  // The third gets the lists. Connected, there is nothing to wake.
  sockets[2]!.open();
  sockets[2]!.receive({ type: "lists", projects: [], threads: [] });
  sync.wake();
  expect(sync.status.get()).toBe("connected");
  expect(sockets).toHaveLength(3);
  // What the sockets it left do later means nothing to it.
  sockets[0]!.open();
  sockets[1]!.receive({ type: "stale", build: "another" });
  sockets[1]!.receive({ type: "lists", projects: [], threads: [{ id: "1" } as Thread] });
  await Bun.sleep(5);
  expect(sockets[0]!.sent).toEqual([]);
  expect(sync.status.get()).toBe("connected");
  expect(sync.threads.get()).toEqual([]);
  expect(sockets).toHaveLength(3);
});

test("the client: stopped by who hears of a change, it stays stopped", async () => {
  // Stopped when the connection drops: it does not connect again.
  const dropped = clientAlone();
  dropped.sockets[0]!.open();
  dropped.sockets[0]!.receive({ type: "lists", projects: [], threads: [] });
  dropped.sync.status.subscribe(() => {
    if (dropped.sync.status.get() === "connecting") dropped.sync.stop();
  });
  dropped.sockets[0]!.close();
  await Bun.sleep(150);
  expect(dropped.sync.status.get()).toBe("closed");
  expect(dropped.sockets).toHaveLength(1);

  // Stopped when the lists arrive: it is not connected after all.
  const listed = clientAlone();
  listed.sockets[0]!.open();
  listed.sync.threads.subscribe(() => listed.sync.stop());
  listed.sockets[0]!.receive({ type: "lists", projects: [], threads: [{ id: "1" } as Thread] });
  expect(listed.sync.status.get()).toBe("closed");
  expect(listed.sockets[0]!.closed).toBe(true);
});
