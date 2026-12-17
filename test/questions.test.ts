// The questions (the tool `ask_user`), with the fake provider making the calls: a question waits for its answer as a
// permission does, and survives a restart; it is answered with an option or with the user's own words, once, and only
// where it waits; Stop ends it. Like the other tests of the host these run from source and against both executables.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { QuestionAnswer, QuestionAsk, Thread, ThreadState } from "../host/contract.ts";
import { questionsOf, type TranscriptView } from "../web/sync.ts";
import { documentOf } from "../web/transcript.ts";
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

type Change = { option: number } | { text: string };
const change = (host: Host, thread: Thread, question: number, answer: Change) =>
  host.sync.request("changeAnswer", { thread: thread.id, question, ...answer }) as Promise<Thread>;
/** What the model is told of a changed answer. */
const changed = (told: string) =>
  `The user changed their answer to "Which clock should the journal follow?". ${told}\n\nGo on from here with this answer, not the earlier one. What was done after the earlier answer is not in this conversation, but the files it changed are as it left them: look at them before you rely on them.`;
/** The last request's messages after the system message: the role, and the text of each that has one. */
const asked = (host: Host) =>
  host
    .requests()
    .at(-1)!
    .messages.slice(1)
    .map(({ role, content }) => [role, typeof content === "string" ? content : JSON.stringify(content)]);

test("a changed answer goes on in a new thread from the question, in the same folder, and leaves the old one", async () => {
  await using host = await start();
  const project = await host.project();
  const old = await host.thread(project);
  await run(host, old, ask());
  const opened = await open(host, old);
  const [question] = await opened.asked(1);
  // What the old answer led to: a file, which stays, and a result that the new thread must not have.
  host.provider.script(call("write", { path: "a.txt", content: "one\n" }), done);
  await host.sync.answer(old.id, question!.id, { option: 0 });
  await idle(host, old);
  await host.ask(old, "And now?", "Later.");
  const before = await row(host, old);

  host.provider.script({ chunks: ["Changed."] });
  const thread = await change(host, old, question!.id, { option: 1 });
  expect(thread).toMatchObject({ project: project.id, folder: old.folder, title: before.title, state: "working" });
  expect(thread.id).not.toBe(old.id);
  expect(await idle(host, thread)).toMatchObject({ lastLine: "Changed.", model: old.model, effort: old.effort });
  // The model gets the thread up to the question with its answer, then the new one, and nothing of what came after.
  expect(asked(host).filter(([role]) => role !== "assistant")).toEqual([
    ["user", "Go"],
    ["tool", `The user chose: ${options[0]!.title}\n${options[0]!.description}`],
    ["user", changed(`The user chose: ${options[1]!.title}\n${options[1]!.description}`)],
  ]);
  // The card of the question shows the new answer, in the same reply.
  const { view } = await open(host, thread);
  expect(answersIn(view).at(-1)).toEqual({ question: question!.id, option: 1, text: null });
  expect(documentOf(view).prompts.length).toBe(1);

  // The old thread is as it was, and so is the folder.
  expect(existsSync(join(old.folder, "a.txt"))).toBe(true);
  expect(await row(host, old)).toEqual(before);
  expect(opened.answers()).toEqual([{ question: question!.id, option: 0, text: null }]);

  // The new thread's answer can be changed too, in the user's own words.
  host.provider.script(done);
  const third = await change(host, thread, question!.id, { text: "Neither." });
  await idle(host, third);
  expect(asked(host).filter(([role]) => role === "user")).toEqual([
    ["user", "Go"],
    ["user", changed("The user answered in their own words:\nNeither.")],
  ]);
});

test("answers of one round are changed one after the other, and each change holds", async () => {
  await using host = await start();
  const old = await host.thread(await host.project());
  await run(host, old, together(ask(), ask()));
  const [first, second] = await (await open(host, old)).asked(2);
  host.provider.script(done);
  await host.sync.answer(old.id, first!.id, { option: 0 });
  await host.sync.answer(old.id, second!.id, { option: 0 });
  await idle(host, old);

  host.provider.script(done);
  const one = await change(host, old, first!.id, { option: 2 });
  await idle(host, one);
  host.provider.script(done);
  const both = await change(host, one, second!.id, { text: "Neither." });
  await idle(host, both);
  expect(asked(host).filter(([role]) => role === "user")).toEqual([
    ["user", "Go"],
    ["user", changed(`The user chose: ${options[2]!.title}`)],
    ["user", changed("The user answered in their own words:\nNeither.")],
  ]);
});

test("the reply in the new thread did not take the time before its answer was changed", async () => {
  await using host = await start();
  const old = await host.thread(await host.project());
  await run(host, old, ask());
  const opened = await open(host, old);
  const [question] = await opened.asked(1);
  host.provider.script(done);
  await host.sync.answer(old.id, question!.id, { option: 0 });
  await idle(host, old);
  const took = async (thread: Thread) => {
    const reply = documentOf((await open(host, thread)).view).items.findLast((item) => item.kind === "reply");
    return (reply as { took?: number }).took!;
  };
  await Bun.sleep(1000);
  const began = Date.now();
  host.provider.script(done);
  const thread = await change(host, old, question!.id, { option: 1 });
  await idle(host, thread);
  expect(await took(thread)).toBeLessThanOrEqual((await took(old)) + Date.now() - began);
});

test("a new thread gets a title of its own when the old one has none yet", async () => {
  await using host = await start();
  const old = await host.thread(await host.project());
  await run(host, old, together(ask(), ask("And the second?")));
  const [first] = await (await open(host, old)).asked(2);
  await host.sync.answer(old.id, first!.id, { option: 0 });
  host.provider.script(done, { model: "title", chunks: ["The journal's clock"] });
  const thread = await change(host, old, first!.id, { option: 1 });
  expect(thread.title).toBe("Go");
  await host.row(thread, (row) => row.title === "The journal's clock");
});

test("changing an answer stops the thread that works on the old one, also where another question still waits", async () => {
  await using host = await start();
  const old = await host.thread(await host.project());
  await run(host, old, together(ask(), ask("And the second?")));
  const [first, second] = await (await open(host, old)).asked(2);
  await host.sync.answer(old.id, first!.id, { option: 0 });

  host.provider.script(done);
  const thread = await change(host, old, first!.id, { option: 2 });
  await idle(host, thread);
  expect(await row(host, old)).toMatchObject({ state: "stopped", waitsFor: [] });
  expect(asked(host).filter(([role]) => role !== "assistant")).toEqual([
    ["user", "Go"],
    ["tool", `The user chose: ${options[0]!.title}\n${options[0]!.description}`],
    ["tool", notAnswered],
    ["user", changed(`The user chose: ${options[2]!.title}`)],
  ]);
  await refused(change(host, old, second!.id, { option: 0 }), "This question was not answered.");
});

test("an answer that cannot be changed is refused, and nothing is stopped or created", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const other = await host.thread(project);
  await run(host, thread, together(ask(), ask("And the second?")));
  const [first, second] = await (await open(host, thread)).asked(2);
  await host.sync.answer(thread.id, first!.id, { option: 0 });

  const notHere = "There is no such question in this thread.";
  await refused(change(host, thread, second!.id, { option: 0 }), "This question was not answered.");
  await refused(change(host, other, first!.id, { option: 1 }), notHere);
  await refused(change(host, thread, first!.id + 1_000_000, { option: 1 }), notHere);
  await refused(change(host, thread, first!.id - 1, { option: 1 }), notHere);
  await refused(change(host, thread, first!.id, { option: 3 }), "This question has no such option.");
  await refused(change(host, thread, first!.id, { text: "  " }), "Enter an answer.");
  await refused(
    host.sync.request("changeAnswer", { thread: thread.id, question: first!.id }),
    "An answer is an option or a text.",
  );
  expect(host.threads().map((one) => [one.id, one.state])).toEqual(
    expect.arrayContaining([
      [thread.id, "waiting"],
      [other.id, "idle"],
    ]),
  );
  expect(host.threads().length).toBe(2);
});

test("what a new thread has from before the question can be reviewed and ticked in it", async () => {
  await using host = await start();
  const old = await host.thread(await host.project());
  await run(host, old, { chunks: ["- [ ] Look\n"] });
  await run(host, old, call("write", { path: "a.txt", content: "one\n" }), ask());
  const opened = await open(host, old);
  const [question] = await opened.asked(1);
  host.provider.script(done);
  await host.sync.answer(old.id, question!.id, { option: 0 });
  await idle(host, old);
  host.provider.script(done);
  const thread = await change(host, old, question!.id, { option: 1 });
  await idle(host, thread);

  const entries = (await open(host, thread)).view.items.flatMap((item) => (item.kind === "entry" ? [item.entry] : []));
  const prompt = Number(entries.find((entry) => entry.kind === "pi.user")!.id);
  const write = Number(entries.find((entry) => entry.kind === "pi.tool-result")!.id);
  await host.sync.request("tick", { thread: thread.id, reply: prompt, box: 0, ticked: true });
  await host.sync.request("review", { thread: thread.id, path: "a.txt", change: write, reviewed: true });
  const kinds = async (of: Thread) =>
    (await open(host, of)).view.items.flatMap((item) => (item.kind === "entry" ? [item.entry.kind] : []));
  expect((await kinds(thread)).slice(-2)).toEqual(["slk.ticked", "slk.reviewed"]);
  expect(await kinds(old)).not.toContain("slk.ticked");
  const elsewhere = await host.thread(await host.project("Two"));
  await refused(
    host.sync.request("tick", { thread: elsewhere.id, reply: prompt, box: 0, ticked: true }),
    "This is not a reply of this thread.",
  );
});
