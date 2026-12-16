// When the model side fails: which provider errors the engine asks again after, and how
// often, what a thread that failed says of it, Retry and the queue after a failure, and the secrets that a provider's
// message may hold. Through a client on the host's WebSocket, from source and against both executables, with the fake
// provider's errors.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import type { Thread } from "../host/contract.ts";
import { liveOf, queueOf, type TranscriptView } from "../web/sync.ts";
import { docs, held, partial, refused, scripted, start, transcript } from "./engine.ts";
import { startHost, until, when } from "./host.ts";
import type { Reply } from "./provider.ts";

/** The first retry waits 20 ms, and each one after it twice as long: pi-durable's 2 s, 4 s and 8 s, made short. */
const quick = { SLK_TEST_RETRY_MS: "20" };
const notResumable = "This thread has no stopped or failed reply to resume.";

/** A reply that writes `first`, and then fails with `error` once released: a message the engine does not ask again after. */
function failing(first: string, error: string) {
  const gate = Promise.withResolvers<void>();
  return { reply: { chunks: [first, gate.promise], fail: error } satisfies Reply, release: () => gate.resolve() };
}

/** The waits for a retry that a view showed, in milliseconds, and the error each one was for. */
function retries(seen: TranscriptView[]) {
  const waits: { wait: number; error: string }[] = [];
  let last: unknown;
  for (const view of seen) {
    const retry = liveOf(view)?.generation?.retry;
    if (!retry || retry === last) continue;
    last = retry;
    waits.push({ wait: retry.at - retry.from, error: retry.error });
  }
  return waits;
}

const providerErrors: { name: string; reply: Reply; kind: string; error: string }[] = [
  {
    name: "a rate limit, whose Retry-After is not what the engine waits",
    reply: { chunks: [], error: { status: 429, message: "Rate limit reached", headers: { "Retry-After": "30" } } },
    kind: "rate_limit",
    error: '429: {"message":"Rate limit reached","type":"error","code":null}',
  },
  {
    name: "an overload",
    reply: { chunks: [], error: { status: 529, message: "Overloaded" } },
    kind: "overloaded",
    error: '529: {"message":"Overloaded","type":"error","code":null}',
  },
  {
    name: "a server error",
    reply: { chunks: [], error: { status: 500, message: "Internal server error" } },
    kind: "server",
    error: '500: {"message":"Internal server error","type":"error","code":null}',
  },
  {
    name: "a connection dropped in the middle of the reply",
    reply: { chunks: ["Half of it"], drop: true },
    kind: "unreachable",
    error: "ECONNRESET: The socket connection was closed unexpectedly.",
  },
];

for (const { name, reply, kind, error } of providerErrors) {
  test(`${name} is asked again 3 times, each wait twice the last, and then the reply fails`, async () => {
    await using host = await start({ env: quick });
    const thread = await host.thread(await host.project());
    const seen: TranscriptView[] = [];
    await host.watch(thread.id, (view) => seen.push(view));
    host.provider.script(reply, reply, reply, reply);
    await host.sync.send(thread.id, "Hello");
    const row = await host.row(thread, (row) => row.state !== "working");
    expect(host.requests().length).toBe(4);
    expect(retries(seen).map((retry) => retry.wait)).toEqual([20, 40, 80]);
    for (const retry of retries(seen)) expect(retry.error.startsWith(error)).toBe(true);
    expect(row).toMatchObject({ state: "failed", waitsFor: [], unread: false, failure: { kind, provider: "fake" } });
    const live = docs(seen.at(-1)!)["pi.live"] as { runFailure?: { reason: string; detail: string } };
    expect(live.runFailure?.reason).toBe("model_error");
    expect(live.runFailure?.detail.startsWith(error)).toBe(true);
  });
}

test("a request that is asked again and then answered ends the reply as any other, in place of what failed", async () => {
  await using host = await start({ env: quick });
  const thread = await host.thread(await host.project());
  const watched = await host.watch(thread.id);
  host.provider.script(
    { chunks: [], error: { status: 429, message: "Rate limit reached" } },
    { chunks: ["Half of it"], drop: true },
    { chunks: ["The whole answer."] },
  );
  await host.sync.send(thread.id, "Hello");
  expect(await host.row(thread, (row) => row.state === "idle")).toMatchObject({
    lastLine: "The whole answer.",
    failure: null,
    unread: true,
  });
  expect(host.requests().length).toBe(3);
  await until(
    () => transcript(watched.view),
    (texts) => texts.at(-1) === "The whole answer.",
  );
  expect(docs(watched.view)["pi.live"].runFailure).toBeUndefined();
});

const notRetried: { name: string; reply: Reply; kind: string }[] = [
  {
    name: "a rejected key",
    reply: { chunks: [], error: { status: 401, message: "Incorrect API key provided." } },
    kind: "sign_in",
  },
  {
    name: "a prompt longer than the model's context",
    reply: {
      chunks: [],
      error: { status: 400, message: "This model's maximum context length is 128000 tokens. You asked for 200000." },
    },
    kind: "context",
  },
  {
    name: "a prompt too long, said in the middle of the reply",
    reply: { chunks: ["Let me"], fail: "prompt is too long: 213462 tokens > 200000 maximum" },
    kind: "context",
  },
  {
    name: "a refusal",
    reply: { chunks: [], fail: "The model refused to complete the request" },
    kind: "refused",
  },
  {
    name: "a used-up quota",
    reply: {
      chunks: [],
      error: { status: 429, message: "You exceeded your current quota, please check your plan and billing details." },
    },
    kind: "quota",
  },
  {
    name: "an error the engine does not know",
    reply: { chunks: [], error: { status: 400, message: "Invalid value for 'temperature'." } },
    kind: "other",
  },
];

for (const { name, reply, kind } of notRetried) {
  test(`${name} is not asked again, and the reply fails at once`, async () => {
    await using host = await start({ env: quick });
    const thread = await host.thread(await host.project());
    host.provider.script(reply, reply);
    await host.sync.send(thread.id, "Hello");
    const row = await host.row(thread, (row) => row.state !== "working");
    expect(row).toMatchObject({ state: "failed", failure: { kind, provider: "fake", key: "" } });
    await Bun.sleep(100);
    expect(host.requests().length).toBe(1);
  });
}

test("without a key, a provider's reply fails at once, and the thread says which variable is missing", async () => {
  await using host = await startHost({ env: { ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" } });
  const sync = host.client();
  await when(sync.status, (status) => status === "connected");
  const project = await sync.createProject({ name: "One", folder: host.folder });
  const thread = await sync.createThread({
    project: project.id,
    model: { provider: "anthropic", id: "claude-sonnet-4-6" },
    effort: "medium",
  });
  await sync.send(thread.id, "Hello");
  const threads = await when(sync.threads, (rows) => rows[0]?.state === "failed");
  expect(threads[0]!.failure).toEqual({ kind: "no_key", provider: "Anthropic", key: "ANTHROPIC_API_KEY" });
  const opened = sync.open(thread.id);
  const { view } = await when(opened, (copy) => copy.view !== undefined);
  expect(liveOf(view!)?.runFailure).toMatchObject({
    reason: "model_error",
    detail: "Provider is not configured: anthropic",
  });
});

test("a thread whose model is gone fails, and Retry answers once another model is chosen", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project(), { provider: "fake", id: "gone" });
  await host.sync.send(thread.id, "Hello");
  expect(await host.row(thread, (row) => row.state !== "working")).toMatchObject({
    state: "failed",
    failure: { kind: "no_model", provider: "fake", key: "" },
  });
  // Retry with the same model fails the same way.
  await host.sync.resumeThread(thread.id);
  await host.row(thread, (row) => row.state === "failed");
  expect(host.requests()).toEqual([]);
  await host.sync.updateThread(thread.id, { model: scripted, effort: "off" });
  host.provider.script({ chunks: ["Hi."] });
  await host.sync.resumeThread(thread.id);
  expect(await host.row(thread, (row) => row.state === "idle")).toMatchObject({ lastLine: "Hi.", failure: null });
  expect(host.conversations()).toEqual([[{ role: "user", content: "Hello" }]]);
});

/** A thread whose first reply failed after `first`, with the follow-ups `queued` waiting behind it. */
async function failedWith(host: Awaited<ReturnType<typeof start>>, queued: string[]) {
  const thread = await host.thread(await host.project());
  const watched = await host.watch(thread.id);
  const open = failing("The first half", "The model refused to complete the request");
  host.provider.script(open.reply);
  await host.sync.send(thread.id, "First");
  for (const prompt of queued) await host.sync.send(thread.id, prompt);
  await until(
    () => partial(watched.view),
    (text) => text === "The first half",
  );
  open.release();
  await host.row(thread, (row) => row.state === "failed");
  return { thread, watched };
}

test("follow-ups wait after a failure; Retry answers the failed prompt anew, and then them in order", async () => {
  await using host = await start();
  const { thread, watched } = await failedWith(host, ["Second", "Third"]);
  await until(
    () => transcript(watched.view),
    (texts) => texts.length === 2,
  );
  // What was written stays, and the follow-ups wait, as follow-ups.
  expect(transcript(watched.view)).toEqual(["First", "The first half"]);
  expect(queueOf(watched.view).map((item) => [item.text, item.sent])).toEqual([
    ["Second", false],
    ["Third", false],
  ]);
  await Bun.sleep(100);
  expect(host.requests().length).toBe(1);
  expect(host.threads()[0]).toMatchObject({ state: "failed", failure: { kind: "refused" } });

  const again = held("The whole", " answer.");
  host.provider.script(again.reply, { chunks: ["Two."] }, { chunks: ["Three."] });
  await host.sync.resumeThread(thread.id);
  // No longer failed, by the time the call returns.
  expect(host.threads()[0]).toMatchObject({ state: "working", failure: null });
  await refused(host.sync.resumeThread(thread.id), notResumable);
  await until(
    () => partial(watched.view),
    (text) => text === "The whole",
  );
  expect(queueOf(watched.view).map((item) => item.text)).toEqual(["Second", "Third"]);
  again.release();
  await host.row(thread, (row) => row.state === "idle" && row.lastLine === "Three.");
  // The model never gets what failed: it answers the prompt anew.
  expect(host.conversations().map((messages) => messages.map((message) => message.content))).toEqual([
    ["First"],
    ["First"],
    ["First", "The whole answer.", "Second"],
    ["First", "The whole answer.", "Second", "Two.", "Third"],
  ]);
  await until(
    () => transcript(watched.view),
    (texts) => texts.length === 7,
  );
  expect(transcript(watched.view)).toEqual([
    "First",
    "The first half",
    "The whole answer.",
    "Second",
    "Two.",
    "Third",
    "Three.",
  ]);
  await refused(host.sync.resumeThread(thread.id), notResumable);
});

test("a prompt after a failure starts the next run, and clears the failure: what was queued goes first, as after a stop", async () => {
  await using host = await start();
  const { thread, watched } = await failedWith(host, ["Second"]);
  host.provider.script({ chunks: ["Two."] }, { chunks: ["Four."] });
  await host.sync.send(thread.id, "Fourth");
  expect(host.threads()[0]).toMatchObject({ state: "working", failure: null });
  await host.row(thread, (row) => row.state === "idle" && row.lastLine === "Four.");
  await until(
    () => transcript(watched.view),
    (texts) => texts.length === 6,
  );
  expect(transcript(watched.view)).toEqual(["First", "The first half", "Second", "Two.", "Fourth", "Four."]);
  // The failed reply is not asked for again.
  expect(host.conversations().map((messages) => messages.map((message) => message.content))).toEqual([
    ["First"],
    ["First", "Second"],
    ["First", "Second", "Two.", "Fourth"],
  ]);
  await refused(host.sync.resumeThread(thread.id), notResumable);
});

test("follow-ups that were handed to the reply that failed are answered one at a time after the next prompt's run", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await host.watch(thread.id);
  const open = failing("The first half", "The model refused to complete the request");
  host.provider.script(open.reply);
  await host.sync.send(thread.id, "First");
  await host.sync.send(thread.id, "Second");
  await host.sync.send(thread.id, "Third");
  await host.sync.sendFollowUps(thread.id);
  await until(
    () => queueOf(watched.view),
    (items) => items.length === 2 && items.every((item) => item.sent),
  );
  open.release();
  host.provider.script({ chunks: ["Two."] }, { chunks: ["Three."] }, { chunks: ["Four."] });
  await host.row(thread, (row) => row.state === "failed");
  await host.sync.send(thread.id, "Fourth");
  await host.row(thread, (row) => row.state === "idle" && row.lastLine === "Four.");
  expect(host.requests().map((request) => request.messages.at(-1)!.content)).toEqual([
    "First",
    "Second",
    "Third",
    "Fourth",
  ]);
});

test("a thread that failed stays failed after a restart, and is retried there", async () => {
  await using first = await start();
  const { thread } = await failedWith(first, []);
  expect(await first.stop({ keep: true })).toMatchObject({ exitCode: 0 });
  await using second = await start({ folder: first.folder, replies: [{ chunks: ["At last."] }] });
  expect(second.threads()[0]).toMatchObject({ state: "failed", failure: { kind: "refused" } });
  await second.sync.resumeThread(thread.id);
  expect(await second.row(thread, (row) => row.state === "idle")).toMatchObject({ lastLine: "At last." });
});

test("a provider's message keeps no key, token, Authorization header or URL with credentials, anywhere the host puts it", async () => {
  const known = "opaque-secret-of-the-environment-1234";
  const secrets = [
    known,
    "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "sk-proj-0123456789abcdefABCDEF",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl",
    "Zm9vYmFyYmF6cXV4",
    "hunter2",
    "AIzaSyA-1234567890abcdefghijklmnopqrst",
  ];
  const message = [
    `Incorrect API key provided: ${secrets[1]}.`,
    `Your key ${secrets[2]} and ${known} went through https://user:${secrets[5]}@proxy.example.com/v1?key=${secrets[6]}`,
    `{"api_key": "${secrets[4]}"}, with Authorization: Bearer ${secrets[3]}`,
  ].join(" ");
  await using host = await start({ env: { ...quick, OPENAI_API_KEY: known } });
  const thread = await host.thread(await host.project());
  const seen: TranscriptView[] = [];
  const watched = await host.watch(thread.id, (view) => seen.push(view));
  // Asked again while the message says the request may be retried, and then not.
  host.provider.script(
    { chunks: ["Half"], fail: `Please retry your request. ${message}` },
    { chunks: [], error: { status: 401, message } },
  );
  await host.sync.send(thread.id, "Hello");
  await host.row(thread, (row: Thread) => row.state === "failed");
  await until(
    () => liveOf(watched.view)?.runFailure,
    (failure) => failure !== undefined,
  );
  // The retry's error was shown, cleaned too.
  expect(retries(seen).map((retry) => retry.error)).toEqual([
    expect.stringContaining("Incorrect API key provided: [redacted]"),
  ]);
  const detail = liveOf(watched.view)!.runFailure!.detail!;
  // What is not a secret stays, so that the message still says what happened.
  expect(detail).toContain("Incorrect API key provided: [redacted]");
  expect(detail).toContain("https://[redacted]@proxy.example.com/v1?key=[redacted]");
  expect(detail).toContain("Authorization: [redacted]");
  const { stdout, stderr } = await host.stop({ keep: true });
  // The database, with what its write-ahead log holds, if it has one: closed, the host leaves none.
  const wal = `${host.home}/slk.db-wal`;
  const database = readFileSync(`${host.home}/slk.db`, "latin1") + (existsSync(wal) ? readFileSync(wal, "latin1") : "");
  expect(database).toContain("Incorrect API key provided: [redacted]");
  const everywhere = { detail, sent: JSON.stringify(host.sync.messages), database, log: stdout + stderr };
  for (const [where, text] of Object.entries(everywhere)) {
    for (const secret of secrets) expect({ where, found: text.includes(secret) }).toEqual({ where, found: false });
  }
  // The message was there to be cleaned.
  expect(everywhere.sent).toContain("Incorrect API key provided: [redacted]");
});
