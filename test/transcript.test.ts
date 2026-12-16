// A view as a document (web/transcript.ts): which entries are prompts and replies, what a reply's text, parts, time
// and state are, and how a duration is written.
import { expect, test } from "bun:test";
import { questionsOf, queueOf, type TranscriptItem, type TranscriptView } from "../web/sync.ts";
import { documentOf, type Part, promptsOf, type Reply, sameParts, sameTicks, took } from "../web/transcript.ts";

let lastId = 0;
const entry = (kind: string, message: Record<string, unknown>, task?: number): TranscriptItem =>
  ({ kind: "entry", entry: { id: ++lastId, kind, model: [message], byTaskId: task } }) as unknown as TranscriptItem;
const prompt = (text: string, at: number) => entry("pi.user", { role: "user", content: text, timestamp: at });
/** An answer of the model that began at `at` and took a second. */
const answer = (text: string, at: number, stopReason = "stop", task = 1) =>
  entry(
    "pi.assistant",
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Not shown." },
        { type: "text", text },
      ],
      stopReason,
      timestamp: at,
      durationMs: 1000,
    },
    task,
  );
/** A tool call as an answer holds it. */
const toolCall = (id: string, name: string, args: Record<string, unknown>) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});
/** An answer that began at `at`, took a second, and ends in tool calls. */
const calling = (text: string, at: number, ...calls: ReturnType<typeof toolCall>[]) =>
  entry("pi.assistant", {
    role: "assistant",
    content: [{ type: "text", text }, ...calls],
    stopReason: "toolUse",
    timestamp: at,
    durationMs: 1000,
  });
/** The result of the call `id`, which ended at `at`: its text, the error it failed with, and the tool's name. */
const result = (
  id: string,
  at: number,
  text: string,
  error?: string,
  details?: unknown,
  toolName?: string,
): TranscriptItem => {
  const diagnostics = error === undefined ? [] : [{ severity: "error", code: "tool_error", message: error }];
  const content = [{ type: "text", text }];
  if (error !== undefined) content.push({ type: "text", text: `<harness>\n[error] ${error}\n</harness>` });
  const message = {
    role: "toolResult",
    toolCallId: id,
    toolName,
    content,
    details,
    isError: error !== undefined,
    timestamp: at,
    durationMs: 5,
  };
  return {
    kind: "entry",
    entry: { id: ++lastId, kind: "pi.tool-result", model: [message], data: { diagnostics } },
  } as unknown as TranscriptItem;
};
const view = (items: TranscriptItem[], live: Record<string, unknown> = {}) =>
  ({ items, docs: { "pi.live": live } }) as unknown as TranscriptView;
/** A document as the tests compare it: the kind of each item with what matters of it. */
const shown = (view: TranscriptView) =>
  documentOf(view).items.map((item) =>
    item.kind === "prompt"
      ? [item.first ? "h1" : "h2", item.text]
      : item.kind === "reply"
        ? [item.state, item.text]
        : [item.kind],
  );

/** The one reply of a view, and its parts as the tests compare them: a text, or the calls with the state of each. */
const replyOf = (view: TranscriptView) => documentOf(view).items.find((item): item is Reply => item.kind === "reply")!;
const parts = (parts: readonly Part[]) =>
  parts.map((part) =>
    part.kind === "text"
      ? part.text
      : part.kind === "question"
        ? `question ${part.call.question!.id} ${part.call.state} ${part.call.question!.answer ? "answered" : "unanswered"}`
        : part.calls.map((call) => `${call.name} ${call.state}`),
  );

test("prompts are headings and the answers between two of them are one reply, with its time and how long it took", () => {
  const items = [
    prompt("Build a landing page", 10_000),
    entry("pi.system", { role: "system", content: "", timestamp: 10_001 }),
    calling("I will read the files.", 11_000, toolCall("a", "read", { path: "index.html" })),
    result("a", 12_100, "<html>"),
    answer("Done.", 30_000),
    prompt("Can the mountains change?", 60_000),
    answer("Yes.", 61_000),
  ];
  const document = documentOf(view(items));
  expect(document.items).toMatchObject([
    { kind: "prompt", text: "Build a landing page", at: 10_000, first: true },
    { kind: "reply", text: "I will read the files.\n\nDone.", state: "done", at: 31_000, took: 21_000 },
    { kind: "prompt", text: "Can the mountains change?", at: 60_000, first: false },
    { kind: "reply", text: "Yes.", state: "done", at: 62_000, took: 2000 },
  ]);
  expect(document.prompts).toEqual([document.items[0], document.items[2]] as never);
  // Every item has a key of its own, and a reply has the key of its prompt.
  const keys = document.items.map((item) => item.key);
  expect(new Set(keys).size).toBe(4);
  expect(keys[1]).toBe(`r${keys[0]}`);
});

test("the same entries give the same prompts, whatever the thread is doing", () => {
  const items = [prompt("One", 1000), answer("First.", 2000), prompt("Two", 3000)];
  const idle = view(items);
  const writing = view(items, {
    run: { taskId: 7 },
    generation: { message: { content: [{ type: "text", text: "Sec" }] } },
  });
  expect(promptsOf(writing)).toBe(promptsOf(idle));
  expect(documentOf(idle)).toBe(documentOf(idle));
});

test("where entries are not loaded, a prompt is not the first one, and answers without their prompt are not shown", () => {
  const earlier = { kind: "earlier" } as TranscriptItem;
  const gap = { kind: "gap", after: 3, upTo: 9 } as unknown as TranscriptItem;
  const end = answer("The end of a reply.", 1000);
  const two = [prompt("Two", 2000), answer("Second.", 3000)];
  expect(shown(view([earlier, end, ...two]))).toEqual([["earlier"], ["h2", "Two"], ["done", "Second."]]);
  expect(shown(view([prompt("One", 1000), answer("Half", 2000), gap, answer("the rest.", 3000), ...two]))).toEqual([
    ["h1", "One"],
    ["done", "Half"],
    ["gap"],
    ["h2", "Two"],
    ["done", "Second."],
  ]);
  // Nor is what the thread writes now, under a prompt that is not there. Once that is loaded, all of it is.
  const writing = { run: { taskId: 7 }, generation: { message: { content: [{ type: "text", text: "and more" }] } } };
  expect(shown(view([earlier, end], writing))).toEqual([["earlier"]]);
  expect(shown(view([prompt("One", 500), end], writing))).toEqual([
    ["h1", "One"],
    ["writing", "The end of a reply.\n\nand more"],
  ]);
  // What is shown keeps its key when the entries before it arrive: it is the same element of the page.
  const before = documentOf(view([earlier, end, ...two])).items.slice(1);
  const after = documentOf(view([prompt("One", 500), end, ...two])).items.slice(2);
  expect(after.map((item) => item.key)).toEqual(before.map((item) => item.key));
});

test("the reply that is being written is at the end, under the key it keeps when it is stored", () => {
  const items = [prompt("One", 1000)];
  const text = (text: string) => ({
    run: { taskId: 7 },
    generation: { message: { content: [{ type: "text", text }] } },
  });
  // Before the first chunk there is a reply already: the thread works.
  expect(shown(view(items, { run: { taskId: 7 } }))).toEqual([
    ["h1", "One"],
    ["writing", ""],
  ]);
  expect(shown(view(items, text("Fir")))).toEqual([
    ["h1", "One"],
    ["writing", "Fir"],
  ]);
  const writing = documentOf(view(items, text("First.")));
  const stored = documentOf(view([...items, answer("First.", 2000)]));
  expect(writing.items[1]!.key).toBe(stored.items[1]!.key);
  // After a tool was used, the text goes on under what was written before it.
  expect(shown(view([...items, answer("Reading.", 2000, "toolUse")], text("Done")))).toEqual([
    ["h1", "One"],
    ["writing", "Reading.\n\nDone"],
  ]);
});

test("a reply that failed or was stopped keeps its text, and says which", () => {
  const items = [prompt("One", 1000)];
  expect(shown(view([...items, answer("Half a", 2000, "error")], { runFailure: { reason: "model_error" } }))).toEqual([
    ["h1", "One"],
    ["failed", "Half a"],
  ]);
  expect(shown(view([...items, answer("Half a", 2000, "aborted")], { runFailure: { reason: "aborted" } }))).toEqual([
    ["h1", "One"],
    ["stopped", "Half a"],
  ]);
  // It says so after later prompts too, when the view no longer tells why a reply ended.
  expect(shown(view([...items, answer("Half a", 2000, "error"), prompt("Two", 3000), answer("Whole.", 4000)]))).toEqual(
    [
      ["h1", "One"],
      ["failed", "Half a"],
      ["h2", "Two"],
      ["done", "Whole."],
    ],
  );
  // Without any text: the thread's model is gone, or the reply was stopped before its first word.
  expect(shown(view(items, { runFailure: { reason: "no_model" } }))).toEqual([
    ["h1", "One"],
    ["failed", ""],
  ]);
  expect(shown(view(items, { runFailure: { reason: "aborted" } }))).toEqual([
    ["h1", "One"],
    ["stopped", ""],
  ]);
  // After a tool was used and before the next answer.
  expect(
    shown(view([...items, answer("Reading.", 2000, "toolUse")], { runFailure: { reason: "turn_limit" } })),
  ).toEqual([
    ["h1", "One"],
    ["failed", "Reading."],
  ]);
  // An answer that the host was stopped under is stored like one that the user stopped. Why the reply ended tells.
  expect(shown(view([...items, answer("Half a", 2000, "aborted")], { runFailure: { reason: "interrupted" } }))).toEqual(
    [
      ["h1", "One"],
      ["failed", "Half a"],
    ],
  );
});

test("an answer that is asked for again replaces the one that was cut off", () => {
  const items = [prompt("One", 1000), answer("Half a", 2000, "error", 7)];
  const run = { taskId: 7 };
  // While the next try is waited for, the text is there, and the reply is not said to have failed.
  expect(
    shown(view(items, { run, generation: { attempt: 2, retry: { from: 0, at: 1, error: "overloaded" } } })),
  ).toEqual([
    ["h1", "One"],
    ["writing", "Half a"],
  ]);
  expect(shown(view(items, { run, generation: { message: { content: [{ type: "text", text: "Half" }] } } }))).toEqual([
    ["h1", "One"],
    ["writing", "Half"],
  ]);
  expect(shown(view([...items, answer("Half a reply.", 5000, "stop", 7)]))).toEqual([
    ["h1", "One"],
    ["done", "Half a reply."],
  ]);
  // Another task's answer replaces it too: the model does not get what was cut off, so a reply that is resumed after
  // a stop is written anew.
  expect(shown(view([...items, answer("Half a reply.", 5000, "stop", 8)]))).toEqual([
    ["h1", "One"],
    ["done", "Half a reply."],
  ]);
  expect(
    shown(view(items, { run: { taskId: 8 }, generation: { message: { content: [{ type: "text", text: "H" }] } } })),
  ).toEqual([
    ["h1", "One"],
    ["writing", "H"],
  ]);
});

/** That the user stopped the reply at `at`. */
const stopped = (at: number): TranscriptItem =>
  ({ kind: "entry", entry: { id: ++lastId, kind: "slk.stopped", data: { at } } }) as unknown as TranscriptItem;
/** That the user resumed the reply at `at`. */
const resumed = (at: number): TranscriptItem =>
  ({ kind: "entry", entry: { id: ++lastId, kind: "slk.resumed", data: { at } } }) as unknown as TranscriptItem;
/** The replies of a view: their state, text, end and how long they ran. */
const replies = (view: TranscriptView) =>
  documentOf(view).items.flatMap((item) =>
    item.kind === "reply" ? [[item.state, item.text, item.at, item.took]] : [],
  );

test("a stopped reply ran from its prompt to its stop, and a resumed one again from the resume to its end", () => {
  const aborted = { runFailure: { reason: "aborted" } };
  // What there was of the reply, and the stop four seconds after the prompt.
  const items = [prompt("One", 1000), answer("Half a", 2000, "aborted"), stopped(5000)];
  expect(replies(view(items, aborted))).toEqual([["stopped", "Half a", 5000, 4000]]);
  // Also when nothing of it was stored, and when calls were under way.
  expect(replies(view([prompt("One", 1000), stopped(2500)], aborted))).toEqual([["stopped", "", 2500, 1500]]);
  const calls = [
    prompt("One", 1000),
    calling("", 2000, toolCall("a", "bash", { command: "sleep 60" })),
    result("a", 3500, "", "Tool bash was aborted"),
    stopped(3400),
  ];
  // And after a later prompt, when the view no longer tells why it ended.
  expect(replies(view([...calls, prompt("Two", 9000), answer("Two.", 10_000)]))).toEqual([
    ["stopped", "", 3400, 2400],
    ["done", "Two.", 11_000, 2000],
  ]);
  // Until the stop is stored, a moment after the work has ended, how long it ran is not known.
  expect(replies(view(items.slice(0, 2), aborted))).toEqual([["stopped", "Half a", 3000, undefined]]);
  expect(replies(view(calls.slice(0, 3), aborted))).toEqual([["stopped", "", 3000, undefined]]);
  // A second stop stopped nothing.
  expect(replies(view([...items, stopped(8000)], aborted))).toEqual([["stopped", "Half a", 5000, 4000]]);

  // Resumed a minute later: it is written anew, and ran four seconds before the stop and two after the resume.
  const resume = [...items, resumed(64_000)];
  expect(replies(view(resume, { run: { taskId: 2 } }))).toEqual([["writing", "Half a", 5000, 4000]]);
  const done = [...resume, answer("Half a reply.", 65_000, "stop", 2)];
  expect(replies(view(done))).toEqual([["done", "Half a reply.", 66_000, 6000]]);
  // Stopped again, and the stop is not stored yet: how long it ran is not known.
  expect(replies(view(resume, aborted))).toEqual([["stopped", "Half a", 5000, undefined]]);
  // A stop that a killed host did not store ran at least until its last answer.
  expect(replies(view([...items.slice(0, 2), resumed(64_000), answer("All.", 65_000, "stop", 2)]))).toEqual([
    ["done", "All.", 66_000, 2000 + 2000],
  ]);
  // Stopped again before anything was written, and resumed again.
  expect(replies(view([...resume, stopped(67_000), resumed(80_000), answer("All.", 90_000, "stop", 3)]))).toEqual([
    ["done", "All.", 91_000, 4000 + 3000 + 11_000],
  ]);
});

test("calls after a resume are a line of their own: the time the reply sat stopped is no call's", () => {
  const items = [
    prompt("One", 1000),
    calling("", 2000, toolCall("a", "read", { path: "a.txt" })),
    result("a", 3100, "a"),
    stopped(4000),
    resumed(60_000),
    calling("", 61_000, toolCall("b", "read", { path: "b.txt" })),
    result("b", 63_500, "b"),
    answer("Done.", 64_000),
  ];
  expect(
    replyOf(view(items)).parts.map((part) =>
      part.kind === "activity" ? part.took : part.kind === "text" ? part.text : 0,
    ),
  ).toEqual([100, 1500, "Done."]);
});

test("the tool calls of a reply are parts of it: calls that follow each other are one part, and a text between calls stays in its place", () => {
  const items = [
    prompt("Speed up the journal", 1000),
    calling("", 2000, toolCall("a", "read", { path: "index.html" }), toolCall("b", "read", { path: "journal.css" })),
    result("a", 3100, "<html>"),
    result("b", 3200, "body {}"),
    // An answer that is a call alone goes on with the calls before it.
    calling("", 4000, toolCall("c", "edit", { path: "journal.css" })),
    result("c", 5500, "Replaced.", undefined, { patch: "@@ -1 +1 @@\n-a\n+b\n" }),
    calling("The styles are smaller now. I will run the tests.", 6000, toolCall("d", "bash", { command: "bun test" })),
    result("d", 31_000, "1 fail", "Command exited with code 1"),
    answer("One test fails.", 32_000),
  ];
  const reply = replyOf(view(items));
  expect(parts(reply.parts)).toEqual([
    ["read done", "read done", "edit done"],
    "The styles are smaller now. I will run the tests.",
    ["bash failed"],
    "One test fails.",
  ]);
  // What the agent wrote is the reply's text: what a reader copies.
  expect(reply.text).toBe("The styles are smaller now. I will run the tests.\n\nOne test fails.");
  // A run of calls took from the end of the answer that made the first call to the last result.
  expect(reply.parts.map((part) => part.kind === "activity" && part.took)).toEqual([2500, false, 24_000, false]);
  // A call has its arguments and its result: the text without what the engine added for the model, and the details.
  const [first, , second] = reply.parts as Extract<Part, { kind: "activity" }>[];
  expect(first!.calls[2]).toMatchObject({
    id: "c",
    name: "edit",
    args: { path: "journal.css" },
    result: { text: "Replaced.", failed: false, details: { patch: "@@ -1 +1 @@\n-a\n+b\n" }, notes: [], took: 5 },
  });
  expect(second!.calls[0]!.result).toMatchObject({
    text: "1 fail",
    failed: true,
    notes: [{ severity: "error", message: "Command exited with code 1" }],
  });
});

test("an answer's texts and calls keep the order they were written in, and its calls took until the last of them ended", () => {
  const answer = entry("pi.assistant", {
    role: "assistant",
    content: [
      { type: "text", text: "First the styles." },
      toolCall("a", "bash", { command: "sleep 10" }),
      toolCall("b", "read", { path: "journal.css" }),
      { type: "text", text: "Then the scene." },
      toolCall("c", "read", { path: "scene.ts" }),
    ],
    stopReason: "toolUse",
    timestamp: 1000,
    durationMs: 1000,
  });
  // The calls of an answer run at the same time: the read is done long before the command.
  const items = [
    prompt("Go", 500),
    answer,
    result("b", 2100, "body {}"),
    result("c", 2200, "x"),
    result("a", 12_000, ""),
  ];
  const reply = replyOf(view(items));
  expect(parts(reply.parts)).toEqual([
    "First the styles.",
    ["bash done", "read done"],
    "Then the scene.",
    ["read done"],
  ]);
  expect(reply.parts.map((part) => part.kind === "activity" && part.took)).toEqual([false, 10_000, false, 200]);
});

test("the texts of an answer that follow each other are one text, around what the model thought", () => {
  const blocks = entry("pi.assistant", {
    role: "assistant",
    content: [
      { type: "text", text: "One sen" },
      { type: "thinking", thinking: "Not shown." },
      { type: "text", text: "tence." },
    ],
    stopReason: "stop",
    timestamp: 1000,
  });
  expect(parts(replyOf(view([prompt("Go", 500), blocks])).parts)).toEqual(["One sentence."]);
});

test("a result belongs to the newest call with its id", () => {
  // A provider that numbers the calls of every answer anew.
  const items = [
    prompt("Go", 500),
    calling("", 1000, toolCall("call_0", "read", { path: "a.ts" })),
    result("call_0", 2100, "one"),
    calling("", 3000, toolCall("call_0", "read", { path: "b.ts" })),
  ];
  const slots = { run: { taskId: 7 }, tools: [{ callId: "call_0", name: "read", status: "running" }] };
  const calls = (view: TranscriptView) => (replyOf(view).parts[0] as Extract<Part, { kind: "activity" }>).calls;
  expect(calls(view(items, slots)).map((call) => [call.args.path, call.state, call.result?.text])).toEqual([
    ["a.ts", "done", "one"],
    ["b.ts", "running", undefined],
  ]);
  expect(calls(view([...items, result("call_0", 4100, "two")])).map((call) => call.result?.text)).toEqual([
    "one",
    "two",
  ]);
  // Two calls of one answer with one id: each has a result, in the order of the calls.
  const twins = [
    prompt("Go", 500),
    calling("", 1000, toolCall("x", "read", { path: "a.ts" }), toolCall("x", "read", { path: "b.ts" })),
    result("x", 2100, "one"),
    result("x", 2200, "two"),
  ];
  expect(calls(view(twins)).map((call) => [call.args.path, call.result?.text])).toEqual([
    ["a.ts", "one"],
    ["b.ts", "two"],
  ]);
});

test("while the thread works, a call is pending, then running with its output so far, and the calls that ended stay as they are", () => {
  const items = [
    prompt("Run the tests", 1000),
    calling("", 2000, toolCall("a", "read", { path: "package.json" })),
    result("a", 3100, "{}"),
  ];
  const run = { taskId: 7 };
  // The model is asked what to do next: nothing is under way, and the run of calls is not over.
  const asked = replyOf(view(items, { run }));
  expect(asked.state).toBe("writing");
  expect(parts(asked.parts)).toEqual([["read done"]]);
  // It writes a call: what there is of it is shown, after the calls before it.
  const written = { content: [toolCall("b", "bash", { command: "bun t" })] };
  const writing = replyOf(view(items, { run, generation: { message: written } }));
  expect(parts(writing.parts)).toEqual([["read done", "bash pending"]]);
  expect(writing.parts[0]).toMatchObject({ took: undefined, calls: [{}, { args: { command: "bun t" } }] });

  const stored = [...items, calling("", 4000, toolCall("b", "bash", { command: "bun test" }))];
  const slot = (status: string, more: Record<string, unknown> = {}) => ({
    run,
    tools: [{ callId: "b", name: "bash", status, ...more }],
  });
  expect(parts(replyOf(view(stored, slot("pending"))).parts)).toEqual([["read done", "bash pending"]]);
  const running = replyOf(view(stored, slot("running", { output: "1 pass\n", droppedLines: 3 })));
  expect(parts(running.parts)).toEqual([["read done", "bash running"]]);
  expect((running.parts[0] as Extract<Part, { kind: "activity" }>).calls[1]).toMatchObject({
    output: "1 pass\n",
    dropped: 3,
  });
  // The call that has ended is the same one through all of it, and one whose output grows is another.
  const more = replyOf(view(stored, slot("running", { output: "1 pass\n2 pass\n", droppedLines: 3 })));
  const calls = (reply: Reply) => (reply.parts[0] as Extract<Part, { kind: "activity" }>).calls;
  expect(calls(more)[0]).toBe(calls(asked)[0]!);
  expect(calls(more)[1]).not.toBe(calls(running)[1]!);
  expect(sameParts(more.parts, running.parts)).toBe(false);
  // A view that changes nothing of the reply shows the same parts, though they are put together anew.
  const again = replyOf(view([...stored], slot("running", { output: "1 pass\n2 pass\n", droppedLines: 3 })));
  expect(again.parts).not.toBe(more.parts);
  expect(sameParts(again.parts, more.parts)).toBe(true);
  // A text after the calls ends the run of calls.
  const text = { content: [{ type: "text", text: "All pass" }] };
  const after = replyOf(view([...stored, result("b", 9000, "2 pass")], { run, generation: { message: text } }));
  expect(parts(after.parts)).toEqual([["read done", "bash done"], "All pass"]);
  expect(after.parts[0]).toMatchObject({ took: 6000 });
});

test("a call without a result failed, once nothing is under way that could bring one", () => {
  const items = [
    prompt("Run the tests", 1000),
    calling("", 2000, toolCall("a", "bash", { command: "sleep 60" }), toolCall("b", "read", { path: "a" })),
    result("a", 3000, "", "Tool bash was aborted"),
  ];
  const stopped = replyOf(view(items, { runFailure: { reason: "aborted" } }));
  expect(stopped.state).toBe("stopped");
  expect(parts(stopped.parts)).toEqual([["bash failed", "read failed"]]);
  // Also in a thread that went on.
  const later = documentOf(view([...items, prompt("And now?", 9000), answer("Nothing.", 9500)])).items[1] as Reply;
  expect(parts(later.parts)).toEqual([["bash failed", "read failed"]]);
});

/** The entry that asks for a permission for the call `call`, and the entry that decides the one `permission` asked. */
const asks = (call: string, ask: Record<string, unknown>): TranscriptItem =>
  ({
    kind: "entry",
    entry: { id: ++lastId, kind: "slk.permission", data: { call, ...ask } },
  }) as unknown as TranscriptItem;
const idOf = (item: TranscriptItem) => (item as unknown as { entry: { id: number } }).entry.id;
const decides = (permission: TranscriptItem, decision: string): TranscriptItem =>
  ({
    kind: "entry",
    entry: { id: ++lastId, kind: "slk.decision", data: { permission: idOf(permission), decision } },
  }) as unknown as TranscriptItem;

test("a call that asked for a permission waits, and then ran or was declined, as the thread's entries say", () => {
  const run = { taskId: 7 };
  const sleeping = { run, tools: [{ callId: "a", name: "bash", status: "sleeping" }] };
  const ask = asks("a", { tool: "bash", command: "bun run covers", description: "Makes the covers." });
  const items = [
    prompt("Speed up the journal", 1000),
    calling("I can make smaller copies.", 2000, toolCall("a", "bash", { command: "bun run covers" })),
    ask,
  ];
  const callsOf = (reply: Reply) => reply.parts.flatMap((part) => (part.kind === "activity" ? part.calls : []));
  const waiting = replyOf(view(items, sleeping));
  expect(waiting.state).toBe("writing");
  expect(parts(waiting.parts)).toEqual(["I can make smaller copies.", ["bash waiting"]]);
  expect(callsOf(waiting)[0]!.permission).toEqual({
    id: idOf(ask),
    ask: { call: "a", tool: "bash", command: "bun run covers", description: "Makes the covers." },
    decision: undefined,
  });
  // The same call, and the same permission, while nothing of it changes.
  expect(callsOf(replyOf(view([...items], sleeping)))[0]).toBe(callsOf(waiting)[0]!);

  // Allowed: it is a call like any other, which keeps how it came to run.
  const once = [...items, decides(ask, "once")];
  expect(parts(replyOf(view(once, sleeping)).parts)[1]).toEqual(["bash pending"]);
  const runs = { run, tools: [{ callId: "a", name: "bash", status: "running", output: "1 of 3\n" }] };
  expect(parts(replyOf(view(once, runs)).parts)[1]).toEqual(["bash running"]);
  const ran = replyOf(view([...once, result("a", 9000, "3 covers"), answer("Done.", 9500)]));
  expect(parts(ran.parts)).toEqual(["I can make smaller copies.", ["bash done"], "Done."]);
  expect(callsOf(ran)[0]!.permission).toMatchObject({ id: idOf(ask), decision: "once" });
  const failed = replyOf(view([...once, result("a", 9000, "", "Command exited with code 1")]));
  expect(parts(failed.parts)[1]).toEqual(["bash failed"]);
  expect(callsOf(replyOf(view([...items, decides(ask, "always")], runs)))[0]).toMatchObject({
    state: "running",
    permission: { decision: "always" },
  });

  // Declined: at once, and not failed when the result says that it did not run.
  const no = [...items, decides(ask, "decline")];
  expect(parts(replyOf(view(no, sleeping)).parts)[1]).toEqual(["bash declined"]);
  const told = [...no, result("a", 9000, "", "Tool call blocked: The user declined this call. It was not run.")];
  expect(parts(replyOf(view(told, { run })).parts)[1]).toEqual(["bash declined"]);

  // Never answered: the thread was stopped while it waited, or the host's work ended otherwise.
  const stopped = replyOf(
    view([...items, result("a", 9000, "", "Tool bash was aborted")], { runFailure: { reason: "aborted" } }),
  );
  expect(parts(stopped.parts)[1]).toEqual(["bash declined"]);
  expect(callsOf(stopped)[0]!.permission).toMatchObject({ decision: undefined });
  expect(parts(replyOf(view(items, { runFailure: { reason: "aborted" } })).parts)[1]).toEqual(["bash declined"]);
});

test("a call that asks begins a run of calls of its own, with the calls that ask beside it", () => {
  const items = [
    prompt("Go", 1000),
    calling("", 2000, toolCall("a", "read", { path: "index.html" })),
    result("a", 2500, "<html>"),
    calling(
      "",
      3000,
      toolCall("b", "read", { path: "journal.css" }),
      toolCall("c", "bash", { command: "bun test" }),
      toolCall("d", "read", { path: "/etc/hosts" }),
      toolCall("e", "write", { path: "notes.md" }),
    ),
    asks("c", { tool: "bash", command: "bun test", description: "" }),
    asks("d", { tool: "read", path: "/private/etc/hosts" }),
    result("b", 3100, "body {}"),
    result("e", 3200, "Wrote."),
  ];
  const live = {
    run: { taskId: 7 },
    tools: [
      { callId: "b", name: "read", status: "done" },
      { callId: "c", name: "bash", status: "sleeping" },
      { callId: "d", name: "read", status: "sleeping" },
      { callId: "e", name: "write", status: "done" },
    ],
  };
  // What ran before anything asked is a line of its own: it is over. The calls that ask stand together.
  expect(parts(replyOf(view(items, live)).parts)).toEqual([
    ["read done", "read done"],
    ["bash waiting", "read waiting", "write done"],
  ]);
  // A second question for a call, because what it would do changed, replaces the first.
  const again = asks("d", { tool: "read", path: "/private/etc/passwd" });
  const reply = replyOf(view([...items, again], live));
  const [, second] = reply.parts as Extract<Part, { kind: "activity" }>[];
  expect(second!.calls[1]!.permission).toMatchObject({ id: idOf(again), ask: { path: "/private/etc/passwd" } });
});

/** The entry that asks a question for the call `call`, and the entry that answers the one `question` asked. */
const question = (call: string, text = "Which clock?"): TranscriptItem =>
  ({
    kind: "entry",
    entry: {
      id: ++lastId,
      kind: "slk.question",
      data: {
        call,
        question: text,
        options: [
          { title: "Local", description: "" },
          { title: "Trail", description: "" },
        ],
      },
    },
  }) as unknown as TranscriptItem;
const answers = (asked: TranscriptItem, option: number | null, text: string | null = null): TranscriptItem =>
  ({
    kind: "entry",
    entry: { id: ++lastId, kind: "slk.answer", data: { question: idOf(asked), option, text } },
  }) as unknown as TranscriptItem;

test("a call that asked a question is a card of its own where it stands, which waits, then is answered or not", () => {
  const ask = (id: string) => toolCall(id, "ask_user", { question: "Which clock?", options: [] });
  const first = question("b");
  const items = [
    prompt("Speed up the journal", 1000),
    calling(
      "Two things first.",
      2000,
      toolCall("a", "read", { path: "index.html" }),
      ask("b"),
      toolCall("c", "read", { path: "journal.css" }),
    ),
    first,
  ];
  const run = { taskId: 7 };
  const live = {
    run,
    tools: [
      { callId: "a", name: "read", status: "done" },
      { callId: "b", name: "ask_user", status: "sleeping" },
      { callId: "c", name: "read", status: "running" },
    ],
  };
  const waiting = replyOf(view(items, live));
  expect(parts(waiting.parts)).toEqual([
    "Two things first.",
    ["read pending"],
    `question ${idOf(first)} waiting unanswered`,
    ["read running"],
  ]);
  const card = waiting.parts[2] as Extract<Part, { kind: "question" }>;
  expect(card.call.question).toEqual({
    id: idOf(first),
    ask: {
      call: "b",
      question: "Which clock?",
      options: [
        { title: "Local", description: "" },
        { title: "Trail", description: "" },
      ],
    },
    answer: undefined,
  });
  // The same card while nothing of it changes.
  expect(sameParts(replyOf(view([...items], live)).parts, waiting.parts)).toBe(true);

  // Answered: at once, before the call has its result.
  const chosen = [...items, answers(first, 1)];
  const answered = replyOf(view(chosen, live)).parts[2] as Extract<Part, { kind: "question" }>;
  expect(answered.call.question!.answer).toEqual({ question: idOf(first), option: 1, text: null });
  expect(sameParts(replyOf(view(chosen, live)).parts, waiting.parts)).toBe(false);
  const done = replyOf(view([...chosen, result("b", 5000, "The user chose: Trail"), answer("Done.", 6000)]));
  expect(parts(done.parts)[2]).toBe(`question ${idOf(first)} done answered`);
  const typed = replyOf(view([...items, answers(first, null, "Both")], live)).parts[2] as Extract<
    Part,
    { kind: "question" }
  >;
  expect(typed.call.question!.answer).toMatchObject({ option: null, text: "Both" });

  // Stopped before it was answered.
  const stopped = [...items, result("b", 5000, "The user did not answer.", "aborted")];
  expect(parts(replyOf(view(stopped, { runFailure: { reason: "aborted" } })).parts)[2]).toBe(
    `question ${idOf(first)} failed unanswered`,
  );
  expect(parts(replyOf(view(items, { runFailure: { reason: "aborted" } })).parts)[2]).toBe(
    `question ${idOf(first)} failed unanswered`,
  );
});

test("a call of ask_user that asked nothing, as one with arguments it could not take, is a call like any other", () => {
  const items = [
    prompt("Go", 1000),
    calling("", 2000, toolCall("a", "ask_user", { question: "Which?", options: [] })),
    result("a", 2500, "", "Invalid arguments"),
    answer("Sorry.", 3000),
  ];
  expect(parts(replyOf(view(items)).parts)).toEqual([["ask_user failed"], "Sorry."]);
});

test("the questions that wait are those of the round under way, in the order of their calls, and none from before a gap", () => {
  const [a, b] = [question("a"), question("b")];
  const asking = calling("", 2000, toolCall("a", "ask_user", {}), toolCall("b", "ask_user", {}));
  const live = {
    run: { taskId: 7 },
    tools: [
      { callId: "a", name: "ask_user", status: "sleeping" },
      { callId: "b", name: "ask_user", status: "sleeping" },
    ],
  };
  // Asked in the other order: the first card is the first call's.
  expect(questionsOf(view([prompt("Go", 1000), asking, b, a], live))).toEqual([idOf(a), idOf(b)]);
  expect(questionsOf(view([prompt("Go", 1000), asking, a, b, answers(a, 0)], live))).toEqual([idOf(b)]);
  expect(questionsOf(view([prompt("Go", 1000), asking, a, b], { runFailure: { reason: "aborted" } }))).toEqual([]);
  // A question before a gap, whose call's id a later call has again, is not one that waits.
  const old = question("a");
  const gap = { kind: "gap", after: 0 } as unknown as TranscriptItem;
  const later = calling("", 9000, toolCall("a", "ask_user", {}));
  const now = question("a");
  const one = { run: { taskId: 8 }, tools: [{ callId: "a", name: "ask_user", status: "sleeping" }] };
  expect(questionsOf(view([prompt("Go", 1000), old, gap, prompt("Again", 8000), later, now], one))).toEqual([
    idOf(now),
  ]);
});

test("a reply's card lists the files its writes and edits changed, and a file is reviewed while its newest mark is at its last change", () => {
  const change = (id: string, at: number, tool: "write" | "edit", details: Record<string, unknown>, error?: string) =>
    result(id, at, "Done.", error, details, tool);
  const mark = (path: string, change: TranscriptItem, reviewed: boolean) =>
    ({
      kind: "entry",
      entry: { id: ++lastId, kind: "slk.reviewed", data: { path, change: idOf(change), reviewed } },
    }) as unknown as TranscriptItem;
  const idOf = (item: TranscriptItem) => (item as Extract<TranscriptItem, { kind: "entry" }>).entry.id as number;
  const a1 = change("w", 1200, "write", {
    file: "src/a.ts",
    added: 3,
    removed: 0,
    created: true,
    patch: "@@ -0,0 +1,3 @@\n+a\n+b\n+c",
    hidden: "",
  });
  const b1 = change("e", 1200, "edit", {
    file: "b.ts",
    added: 1,
    removed: 1,
    patch: "--- b.ts\n+++ b.ts\n@@ -1 +1 @@\n-x\n+y",
    diff: "",
  });
  const a2 = change("e2", 1400, "edit", {
    file: "src/a.ts",
    added: 1,
    removed: 1,
    patch: "@@ -1 +1 @@\n-a\n+A",
    diff: "",
  });
  const image = change("w2", 1400, "write", {
    file: "logo.png",
    added: null,
    removed: null,
    created: true,
    patch: "",
    hidden: "binary",
  });
  let items = [
    prompt("Go", 1000),
    calling("", 1100, toolCall("w", "write", { path: "src/a.ts" }), toolCall("e", "edit", { path: "./b.ts" })),
    a1,
    b1,
    calling(
      "",
      1300,
      toolCall("e2", "edit", { path: "src/a.ts" }),
      toolCall("w2", "write", { path: "logo.png" }),
      toolCall("f", "edit", { path: "c.ts" }),
      toolCall("r", "read", { path: "d.ts" }),
      toolCall("old", "edit", { path: "e.ts" }),
    ),
    a2,
    image,
    // A call that failed, a call that changes nothing, and a result from before the host named the file: not listed.
    change("f", 1400, "edit", { file: "c.ts", added: 1, removed: 0, patch: "" }, "Not found."),
    result("r", 1400, "x", undefined, { file: "d.ts" }, "read"),
    result("old", 1400, "Replaced.", undefined, { patch: "@@ -1 +1 @@\n-a\n+b" }, "edit"),
    answer("Done.", 1500),
  ];
  const files = () => replyOf(view(items)).files;
  expect(files()).toEqual([
    {
      path: "src/a.ts",
      added: 4,
      removed: 1,
      changes: [
        { id: idOf(a1), patch: "@@ -0,0 +1,3 @@\n+a\n+b\n+c", hidden: "" },
        { id: idOf(a2), patch: "@@ -1 +1 @@\n-a\n+A", hidden: "" },
      ],
      last: idOf(a2),
      reviewed: false,
    },
    {
      path: "b.ts",
      added: 1,
      removed: 1,
      changes: [{ id: idOf(b1), patch: "--- b.ts\n+++ b.ts\n@@ -1 +1 @@\n-x\n+y", hidden: "" }],
      last: idOf(b1),
      reviewed: false,
    },
    {
      path: "logo.png",
      added: null,
      removed: null,
      changes: [{ id: idOf(image), patch: "", hidden: "binary" }],
      last: idOf(image),
      reviewed: false,
    },
  ]);
  const reviewed = () => Object.fromEntries(files().map((file) => [file.path, file.reviewed]));
  // A mark at the file's last change holds; one at an earlier change does not.
  items = [...items, mark("b.ts", b1, true), mark("src/a.ts", a1, true)];
  expect(reviewed()).toEqual({ "src/a.ts": false, "b.ts": true, "logo.png": false });
  // The newest mark holds: unmarked.
  items = [...items, mark("src/a.ts", a2, true), mark("b.ts", b1, false)];
  expect(reviewed()).toEqual({ "src/a.ts": true, "b.ts": false, "logo.png": false });
  items = [...items, mark("b.ts", b1, true)];
  // A later change of a file, in another reply, unreviews it in every card, without a mark.
  const b2 = change("e3", 2200, "edit", {
    file: "b.ts",
    added: 2,
    removed: 0,
    patch: "@@ -1 +1,3 @@\n y\n+z\n+w",
    diff: "",
  });
  items = [
    ...items,
    prompt("Again", 2000),
    calling("", 2100, toolCall("e3", "edit", { path: "b.ts" })),
    b2,
    answer("Done.", 2300),
  ];
  const [first, second] = documentOf(view(items)).items.filter((item): item is Reply => item.kind === "reply");
  expect(first!.files.map((file) => [file.path, file.last, file.reviewed])).toEqual([
    ["src/a.ts", idOf(a2), true],
    ["b.ts", idOf(b2), false],
    ["logo.png", idOf(image), false],
  ]);
  expect(second!.files).toEqual([
    {
      path: "b.ts",
      added: 2,
      removed: 0,
      changes: [{ id: idOf(b2), patch: "@@ -1 +1,3 @@\n y\n+z\n+w", hidden: "" }],
      last: idOf(b2),
      reviewed: false,
    },
  ]);
  // Marked at that change, it is reviewed in both.
  items = [...items, mark("b.ts", b2, true)];
  expect(
    documentOf(view(items))
      .items.filter((item): item is Reply => item.kind === "reply")
      .map((reply) => reply.files.find((file) => file.path === "b.ts")!.reviewed),
  ).toEqual([true, true]);
});

test("a reply's boxes are ticked as the newest entry of each says, by its prompt's entry", () => {
  const tick = (reply: TranscriptItem, box: number, ticked: boolean): TranscriptItem =>
    ({
      kind: "entry",
      entry: { id: ++lastId, kind: "slk.ticked", data: { reply: idOf(reply), box, ticked } },
    }) as unknown as TranscriptItem;
  const idOf = (item: TranscriptItem) => Number((item as { entry: { id: number } }).entry.id);
  const first = prompt("Plan it", 1000);
  const second = prompt("Plan more", 3000);
  const items = [
    first,
    answer("- [ ] one\n- [x] two", 1500),
    tick(first, 0, true),
    second,
    answer("- [ ] three", 3500),
    tick(first, 1, false),
    tick(first, 0, false),
    tick(second, 0, true),
  ];
  const [one, two] = documentOf(view(items)).items.filter((item): item is Reply => item.kind === "reply");
  expect(one!.ticks).toEqual({ 0: { ticked: false, count: 2 }, 1: { ticked: false, count: 1 } });
  expect(two!.ticks).toEqual({ 0: { ticked: true, count: 1 } });
  expect(documentOf(view(items.slice(0, 2))).items[1]).toMatchObject({ ticks: {} });
  const box = (ticked: boolean, count = 1) => ({ ticked, count });
  expect(sameTicks({ 0: box(true) }, { 0: box(true) })).toBe(true);
  expect(sameTicks({ 0: box(true) }, { 0: box(false) })).toBe(false);
  expect(sameTicks({ 0: box(true) }, { 0: box(true, 3) })).toBe(false);
  expect(sameTicks({ 0: box(true) }, { 0: box(true), 1: box(false) })).toBe(false);
});

test("writes how long a reply took as the design does", () => {
  expect([850, 1200, 9960, 10_000, 24_900, 59_999, 60_000, 185_000, 3_725_000].map(took)).toEqual([
    "850 ms",
    "1.2s",
    "10s",
    "10s",
    "24s",
    "59s",
    "1m 0s",
    "3m 5s",
    "1h 2m",
  ]);
});

test("a prompt that names something is shown as it was typed, with what the model got beside it, also in the queue", () => {
  const typed = "/review the parser @a.ts";
  const got = 'Review this.\n\nthe parser @a.ts\n\n<file path="a.ts">\nA.\n</file>';
  const named = {
    kind: "entry",
    entry: {
      id: ++lastId,
      kind: "slk.prompt",
      data: { text: typed },
      model: [{ role: "user", content: got, timestamp: 5000 }],
    },
  } as unknown as TranscriptItem;
  const document = documentOf(view([prompt("Plain", 1000), answer("One.", 2000), named, answer("Two.", 6000)]));
  expect(document.items).toMatchObject([
    { kind: "prompt", text: "Plain", first: true },
    { kind: "reply", text: "One." },
    { kind: "prompt", text: typed, got, at: 5000, first: false },
    { kind: "reply", text: "Two.", took: 2000 },
  ]);
  expect(document.prompts.map((prompt) => prompt.got)).toEqual([undefined, got]);
  // The queue: an item with the entry `slk.prompt` is its typed text, with what the model gets.
  const inbox = {
    items: [
      { id: 1, mode: "followUp", content: got, entry: { kind: "slk.prompt", data: { text: typed } } },
      { id: 2, mode: "steer", content: [{ type: "text", text: "Plain" }] },
    ],
  };
  const queued = { items: [], docs: { "pi.inbox": inbox } } as unknown as TranscriptView;
  expect(queueOf(queued)).toEqual([
    { id: 1, text: typed, sent: false, got },
    { id: 2, text: "Plain", sent: true },
  ]);
});
