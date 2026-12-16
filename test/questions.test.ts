// The questions (the tool `ask_user`), with the fake provider making the calls: a question waits for its answer as a
// permission does, and survives a restart; it is answered with an option or with the user's own words, once, and only
// where it waits; Stop ends it. Like the other tests of the host these run from source and against both executables.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { QuestionAnswer, QuestionAsk, Thread, ThreadState } from "../host/contract.ts";
import { questionsOf, type TranscriptView } from "../web/sync.ts";
import { refused, start } from "./engine.ts";
import { when } from "./host.ts";
import type { Reply } from "./provider.ts";

type Host = Awaited<ReturnType<typeof start>>;
type Tool = Extract<Reply["tool"], { name: string }>;

const call = (name: string, args: Tool["args"]): Reply => ({ chunks: [], tool: { name, args } });
const options = [
  { title: "Reader's local time", description: "Follow the clock on the reader's device." },
  { title: "Trail's local time", description: "Use the time zone of the featured hike." },
  { title: "Always show sunset" },
];
const ask = (question = "Which clock should the journal follow?", given: unknown[] = options) =>
  call("ask_user", { question, options: given });
const done: Reply = { chunks: ["Done."] };
const together = (...calls: Reply[]): Reply => ({ chunks: [], tool: calls.map((reply) => reply.tool as Tool) });

/** The questions a view holds, with the id that an answer names, oldest first. */
type Asked = QuestionAsk & { id: number };
const askedIn = (view: TranscriptView): Asked[] =>
  view.items.flatMap((item) =>
    item.kind === "entry" && item.entry.kind === "slk.question"
      ? [{ ...(item.entry.data as unknown as QuestionAsk), id: Number(item.entry.id) }]
      : [],
  );
const answersIn = (view: TranscriptView): QuestionAnswer[] =>
  view.items.flatMap((item) =>
    item.kind === "entry" && item.entry.kind === "slk.answer" ? [item.entry.data as unknown as QuestionAnswer] : [],
  );

/** Opens a thread: `asked` waits until that many questions were asked in it; `states` are its row's states since. */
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
    answers: () => answersIn(opened.get().view!),
    async asked(count: number) {
      await when(opened, (copy) => askedIn(copy.view!).length >= count);
      return askedIn(opened.get().view!);
    },
  };
}

async function run(host: Host, thread: Thread, ...replies: Reply[]) {
  host.provider.script(...replies);
  await host.sync.send(thread.id, "Go");
  return host.row(thread, (row) => row.state !== "working");
}
const idle = (host: Host, thread: Thread) => host.row(thread, (row) => row.state === "idle");
const row = (host: Host, thread: Thread) => host.row(thread, () => true);
/** What the model got back for its tool calls, by the last request: the results in order. */
const results = (host: Host) =>
  host
    .requests()
    .at(-1)!
    .messages.filter((message) => message.role === "tool")
    .map((message) => String(message.content));

const notAsked = "This question is not waiting for an answer.";
const notAnswered = "The user did not answer: the reply was stopped before an answer was given.";

test("a question waits and its row says so; the chosen option reaches the model as its title and description", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  expect(await run(host, thread, ask(), done)).toMatchObject({ state: "waiting", waitsFor: ["answer"] });
  const [asked] = await watched.asked(1);
  // As the model asked it, with an empty description where it gave none.
  expect(asked as object).toEqual({
    id: asked!.id,
    call: asked!.call,
    question: "Which clock should the journal follow?",
    options: [...options.slice(0, 2), { title: "Always show sunset", description: "" }],
  });
  expect(questionsOf(watched.view)).toEqual([asked!.id]);
  // Nothing goes on while it waits, and the header counts the thread.
  await Bun.sleep(200);
  expect(host.requests().length).toBe(1);
  expect(
    host
      .threads()
      .filter((one) => one.state === "waiting")
      .map((one) => one.id),
  ).toEqual([thread.id]);

  await host.sync.answer(thread.id, asked!.id, { option: 1 });
  expect(await idle(host, thread)).toMatchObject({ lastLine: "Done.", waitsFor: [], unread: true });
  expect(results(host)).toEqual(["The user chose: Trail's local time\nUse the time zone of the featured hike."]);
  expect(watched.answers()).toEqual([{ question: asked!.id, option: 1, text: null }]);
  expect(questionsOf(watched.view)).toEqual([]);
  expect(watched.states).toEqual(["idle", "working", "waiting", "working", "idle"]);

  // An option without a description is its title alone.
  await run(host, thread, ask(), done);
  const [, again] = await watched.asked(2);
  await host.sync.answer(thread.id, again!.id, { option: 2 });
  await idle(host, thread);
  expect(results(host).at(-1)).toBe("The user chose: Always show sunset");
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("a typed answer reaches the model as the user's own words, as long as a prompt may be", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await open(host, thread);
  await run(host, thread, ask(), done);
  const [asked] = await watched.asked(1);
  await refused(host.sync.answer(thread.id, asked!.id, { text: " \n " }), "Enter an answer.");
  await refused(
    host.sync.answer(thread.id, asked!.id, { text: "x".repeat(256 * 1024 + 1) }),
    "The answer is longer than 262144 characters.",
  );
  expect((await row(host, thread)).waitsFor).toEqual(["answer"]);
  // As long as a prompt may be, it reaches the model whole.
  const long = `${"word ".repeat(52_000)}\n`.padEnd(256 * 1024, "x");
  await host.sync.answer(thread.id, asked!.id, { text: long });
  await idle(host, thread);
  expect(results(host)).toEqual([`The user answered in their own words:\n${long}`]);

  await run(host, thread, ask(), done);
  const [, again] = await watched.asked(2);
  await host.sync.answer(thread.id, again!.id, { text: "Both, side by side.\nThe trail's first." });
  await idle(host, thread);
  expect(results(host).at(-1)).toBe("The user answered in their own words:\nBoth, side by side.\nThe trail's first.");
  expect(watched.answers().at(-1)).toEqual({
    question: again!.id,
    option: null,
    text: "Both, side by side.\nThe trail's first.",
  });
});

test("an answer reaches only a question that waits in its thread, once: any other is refused and changes nothing", async () => {
  await using host = await start();
  const project = await host.project();
  const [one, two] = [await host.thread(project), await host.thread(project)];
  const watched = [await open(host, one), await open(host, two)];
  // Each waits before the provider has a next reply: it answers the requests of both threads from one script.
  await run(host, one, ask());
  await run(host, two, together(ask("Which one?", options.slice(0, 2)), call("bash", { command: "touch ran" })));
  const [first] = await watched[0]!.asked(1);
  const [second] = await watched[1]!.asked(1);
  await host.row(two, (row) => row.waitsFor.length === 2);
  const before = JSON.stringify([host.threads(), host.projects()]);
  // Another thread's question, an option it does not have, an entry that is not there, a permission, and no thread.
  await refused(host.sync.answer(one.id, second!.id, { option: 0 }), notAsked);
  await refused(host.sync.answer(two.id, first!.id, { text: "Yes" }), notAsked);
  await refused(host.sync.answer(two.id, second!.id, { option: 2 }), "This question has no such option.");
  await refused(host.sync.answer(one.id, first!.id, { option: 6 }), "The option must be a whole number from 0 to 5.");
  await refused(host.sync.answer(one.id, first!.id, { option: -1 }), "The option must be a whole number from 0 to 5.");
  for (const entry of [0, 1, first!.id - 1, first!.id + 1, 10_000]) {
    await refused(host.sync.answer(one.id, entry, { option: 0 }), notAsked);
  }
  await refused(host.sync.answer("999", first!.id, { option: 0 }), "No such thread.");
  await refused(
    host.sync.answer(one.id, first!.id, { option: 0, text: "Both" } as { option: number }),
    "An answer is an option or a text.",
  );
  await refused(host.sync.answer(one.id, first!.id, {} as { option: number }), "An answer is an option or a text.");
  // A permission is not a question, and a question is not a permission.
  const permission = await until(two, "slk.permission");
  await refused(host.sync.answer(two.id, permission, { option: 0 }), notAsked);
  await refused(host.sync.decide(two.id, second!.id, "once"), "This permission is not waiting for an answer.");
  await Bun.sleep(100);
  expect(JSON.stringify([host.threads(), host.projects()])).toBe(before);
  expect([...watched[0]!.answers(), ...watched[1]!.answers()]).toEqual([]);
  expect(host.requests().length).toBe(2);

  // The same question answered twice at once: one of the answers is taken.
  host.provider.script(done);
  const answers = await Promise.allSettled([
    host.sync.answer(one.id, first!.id, { option: 0 }),
    host.sync.answer(one.id, first!.id, { text: "No, this" }),
  ]);
  expect(answers.map((answer) => answer.status)).toEqual(["fulfilled", "rejected"]);
  await idle(host, one);
  expect(results(host)).toEqual(["The user chose: Reader's local time\nFollow the clock on the reader's device."]);
  // And after its call has ended, none.
  await refused(host.sync.answer(one.id, first!.id, { option: 1 }), notAsked);
  expect(watched[0]!.answers()).toEqual([{ question: first!.id, option: 0, text: null }]);
  // The other thread waits on for both.
  expect((await row(host, two)).waitsFor).toEqual(["permission", "answer"]);
  expect((await host.stop({ keep: true })).stderr).toBe("");

  /** The id of the newest entry of a kind in a thread's view. */
  async function until(thread: Thread, kind: string) {
    const opened = host.sync.open(thread.id);
    const copy = await when(opened, (copy) =>
      copy.view!.items.some((item) => item.kind === "entry" && item.entry.kind === kind),
    );
    const item = copy.view!.items.findLast((item) => item.kind === "entry" && item.entry.kind === kind)!;
    return Number((item as { entry: { id: number } }).entry.id);
  }
});

test("several questions wait at once, and each is answered on its own, in the order they were asked", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await open(host, thread);
  await run(host, thread, together(ask("First?"), ask("Second?"), ask("Third?")), done);
  // In the order of the calls, which run at the same time and may ask in another order.
  const asked = (await watched.asked(3)).sort((a, b) => a.call.localeCompare(b.call));
  expect(asked.map((one) => one.question)).toEqual(["First?", "Second?", "Third?"]);
  expect(questionsOf(watched.view)).toEqual(asked.map((one) => one.id));
  await host.sync.answer(thread.id, asked[0]!.id, { option: 0 });
  expect(await row(host, thread)).toMatchObject({ state: "waiting", waitsFor: ["answer"] });
  await when(
    { get: () => questionsOf(watched.view), subscribe: (listener) => host.sync.open(thread.id).subscribe(listener) },
    (list) => list.length === 2,
  );
  expect(questionsOf(watched.view)).toEqual([asked[1]!.id, asked[2]!.id]);
  await host.sync.answer(thread.id, asked[1]!.id, { text: "Typed" });
  expect((await row(host, thread)).state).toBe("waiting");
  await host.sync.answer(thread.id, asked[2]!.id, { option: 2 });
  await idle(host, thread);
  // Each reached the model once, as the answer to its own call.
  expect(results(host)).toEqual([
    "The user chose: Reader's local time\nFollow the clock on the reader's device.",
    "The user answered in their own words:\nTyped",
    "The user chose: Always show sunset",
  ]);
  expect(host.requests().length).toBe(2);
  expect(watched.answers().map((answer) => answer.question)).toEqual(asked.map((one) => one.id));
});

test("a question and a permission wait at once, and the row says both", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const watched = await open(host, thread);
  const row = await run(
    host,
    thread,
    together(call("bash", { command: "touch ran", description: "For the test." }), ask()),
    done,
  );
  expect(row.state).toBe("waiting");
  const [asked] = await watched.asked(1);
  const both = await host.row(thread, (one) => one.waitsFor.length === 2);
  expect(both.waitsFor).toEqual(["permission", "answer"]);
  await host.sync.answer(thread.id, asked!.id, { option: 0 });
  expect(await host.row(thread, (one) => one.waitsFor.length === 1)).toMatchObject({
    state: "waiting",
    waitsFor: ["permission"],
  });
  const opened = host.sync.open(thread.id);
  const permission = opened
    .get()
    .view!.items.findLast((item) => item.kind === "entry" && item.entry.kind === "slk.permission");
  await host.sync.decide(thread.id, Number((permission as { entry: { id: number } }).entry.id), "decline");
  await idle(host, thread);
  expect(existsSync(join(project.folder, "ran"))).toBe(false);
  expect(results(host)[1]).toBe("The user chose: Reader's local time\nFollow the clock on the reader's device.");
});

test("a question that waits survives restarts, and its answer then reaches the model once", async () => {
  await using first = await start();
  const thread = await first.thread(await first.project());
  await run(first, thread, ask());
  const [asked] = await (await open(first, thread)).asked(1);
  expect(await first.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });

  // A restart without an answer: it waits on, and nothing is asked of the model.
  await using second = await start({ folder: first.folder });
  expect(second.threads().map((one) => [one.state, one.waitsFor])).toEqual([["waiting", ["answer"]]]);
  await Bun.sleep(200);
  expect(second.requests()).toEqual([]);
  expect(await second.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });

  await using third = await start({ folder: first.folder, replies: [done] });
  const watched = await open(third, thread);
  // It is the same question, asked once.
  expect(await watched.asked(1)).toEqual([asked!]);
  expect(questionsOf(watched.view)).toEqual([asked!.id]);
  await third.sync.answer(thread.id, asked!.id, { option: 0 });
  expect((await idle(third, thread)).lastLine).toBe("Done.");
  expect(results(third)).toEqual(["The user chose: Reader's local time\nFollow the clock on the reader's device."]);
  expect(third.requests().length).toBe(1);
  await refused(third.sync.answer(thread.id, asked!.id, { option: 1 }), notAsked);
  expect(await third.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });

  // And nothing of it is asked again at the next start.
  await using fourth = await start({ folder: first.folder });
  expect(fourth.threads().map((one) => one.state)).toEqual(["idle"]);
  await Bun.sleep(200);
  expect(fourth.requests()).toEqual([]);
});

test("stop ends a question that waits: its answer is refused, and the model is told the user did not answer", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await open(host, thread);
  await run(host, thread, ask());
  const [asked] = await watched.asked(1);
  await host.sync.stopThread(thread.id);
  expect(await row(host, thread)).toMatchObject({ state: "stopped", waitsFor: [] });
  await refused(host.sync.answer(thread.id, asked!.id, { option: 0 }), notAsked);
  expect(questionsOf(watched.view)).toEqual([]);
  expect(watched.answers()).toEqual([]);
  // Resume asks the model again, with what the stop left.
  host.provider.script({ chunks: ["I will wait for you."] });
  await host.sync.resumeThread(thread.id);
  await idle(host, thread);
  expect(results(host)).toEqual([notAnswered]);
  expect((await host.stop({ keep: true })).stderr).toBe("");
});

test("a question needs two to six options with titles: the model is told what is wrong, and nothing waits", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await open(host, thread);
  const seven = Array.from({ length: 7 }, (_, index) => ({ title: `Option ${index}` }));
  for (const given of [options.slice(0, 1), seven, [{ title: " " }, { title: "B" }]]) {
    expect((await run(host, thread, ask("Which?", given), done)).state).toBe("idle");
    expect(results(host)[0]).toContain("[error]");
  }
  expect(await watched.asked(0)).toEqual([]);
  expect(watched.states).not.toContain("waiting");
});
