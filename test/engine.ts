// A host with an engine for the tests, whose models are those of a fake provider, with a client connected to it, and
// what the tests read of a thread's view.
import { expect } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { HostMessage, Project, Thread } from "../host/contract.ts";
import type { TranscriptView } from "../web/sync.ts";
import { startHost, until, when } from "./host.ts";
import { type Reply, startProvider } from "./provider.ts";

/** The model of the fake provider that the threads of the tests ask. */
export const scripted = { provider: "fake", id: "scripted" };

/** A message of an entry or of the reply that is being written, as far as the tests read it. */
type Message = { role: string; content: string | { type: string; text?: string }[] };
/** The documents of a thread's view, as far as the tests read them. */
export type Docs = {
  "pi.live": { generation?: { message?: Message }; runFailure?: { reason: string } };
  "pi.inbox": { items: { mode: string; content: string }[] };
};
export const docs = (view: TranscriptView) => view.docs as unknown as Docs;
const text = ({ content }: Message) =>
  typeof content === "string" ? content : content.map((block) => block.text ?? "").join("");
/** The prompts and the replies of a view, oldest first. */
export const transcript = (view: TranscriptView) =>
  view.items.flatMap((item) =>
    item.kind === "entry" && /^pi\.(user|assistant)$/.test(item.entry.kind)
      ? [text(item.entry.model![0] as unknown as Message)]
      : [],
  );
/** What a view shows of the reply that is being streamed. */
export const partial = (view: TranscriptView): string => {
  const message = docs(view)["pi.live"].generation?.message;
  return message ? text(message) : "";
};

/**
 * Starts a fake provider and a host whose engine has its two models, `scripted` for the threads and `title` for the
 * titles (`title: false`: the threads' own model writes them), and connects a client. `folder` is the folder of an
 * earlier host and `port` its port, for a page that waits for it, and `replies` are scripted before the host starts,
 * for what it asks at once. `commandLimits` is how long a command may run, in seconds: when its call says nothing,
 * and at most. `unreadable` are folders the host cannot read (test/host.ts), and `env` changes its environment.
 */
export async function start(
  options: {
    folder?: string;
    port?: number;
    title?: boolean;
    replies?: Reply[];
    commandLimits?: [usual: number, most: number];
    unreadable?: string[];
    env?: Record<string, string>;
  } = {},
) {
  const provider = startProvider();
  provider.script(...(options.replies ?? []));
  const host = await startHost({
    folder: options.folder,
    env: {
      ...(options.port !== undefined && { SLK_PORT: String(options.port) }),
      ...(options.commandLimits && { SLK_TEST_COMMAND_LIMITS: options.commandLimits.join(",") }),
      ...options.env,
    },
    unreadable: options.unreadable,
    engine: { provider: provider.url, title: options.title !== false },
  }).catch(async (error) => {
    await provider.stop();
    throw error;
  });
  const sync = host.client();
  await when(sync.status, (status) => status === "connected");
  /** The threads of all projects or of one: those that are not archived, or the archive. In the engine's order. */
  const threads = (filter: { project?: string; archived?: boolean } = {}) =>
    sync.threads
      .get()
      .filter(
        (row) =>
          row.archived === (filter.archived === true) &&
          (filter.project === undefined || row.project === filter.project),
      );
  return {
    ...host,
    provider,
    database: join(host.home, "slk.db"),
    sync,
    threads,
    projects: () => sync.projects.get(),
    /**
     * The projects as a client gets them that connects now. Whether a folder is missing is looked up when the lists
     * are sent, and nothing tells a client that it changed.
     */
    async projectsNow() {
      const other = host.client();
      await when(other.status, (status) => status === "connected");
      other.stop();
      return other.projects.get();
    },
    /**
     * Creates a project with a new folder of its name beside the data folder. With `allowAll` its threads run every
     * command without asking: for the tests of what a command does, which are not about the permissions.
     */
    async project(name = "One", { allowAll = false } = {}) {
      mkdirSync(join(host.folder, name));
      const project = await sync.createProject({ name, folder: join(host.folder, name) });
      return allowAll ? sync.updateProject(project.id, { allowAll }) : project;
    },
    thread: (project: Project, model = scripted) => sync.createThread({ project: project.id, model, effort: "medium" }),
    /** Sends a prompt that the provider answers with `reply`, and waits for the end of the reply. */
    async ask(thread: Thread, prompt: string, ...reply: string[]) {
      provider.script({ chunks: reply });
      await sync.send(thread.id, prompt);
      return this.row(thread, (row) => row.state === "idle");
    },
    /** Waits until the thread's row is as `done` wants it. */
    async row(thread: Thread, done: (row: Thread) => boolean) {
      const find = (rows: readonly Thread[]) => rows.find((row) => row.id === thread.id)!;
      return find(await when(sync.threads, (rows) => done(find(rows))));
    },
    /**
     * Opens a thread and waits for its view. `view` is its newest view, and `changed` is called with every view after
     * the first as it arrives: a test that must not miss a state between two others looks for it there.
     */
    async watch(thread: string, changed: (view: TranscriptView) => void = () => {}) {
      const opened = sync.open(thread);
      await when(opened, (copy) => copy.view !== undefined);
      opened.subscribe(() => changed(opened.get().view!));
      return {
        get view() {
          return opened.get().view!;
        },
      };
    },
    /** The requests the provider got for the threads' model. */
    requests: () => provider.requests.filter((request) => request.model === "scripted"),
    /** The messages of each of those requests after the system message, which every one has first. */
    conversations: () =>
      provider.requests
        .filter((request) => request.model === "scripted")
        .map(({ messages }) => {
          if (messages[0]?.role !== "system" || messages.slice(1).some((message) => message.role === "system"))
            throw new Error(`A request has no system message first, or more than one: ${JSON.stringify(messages)}`);
          return messages.slice(1);
        }),
    async [Symbol.asyncDispose]() {
      await host.stop({ keep: true });
      await provider.stop();
      rmSync(host.folder, { recursive: true, force: true });
    },
  };
}

/** Expects the engine to refuse the call with exactly this message. */
export async function refused(call: Promise<unknown>, message: string) {
  expect(
    await call.then(
      () => "no error",
      (error: Error) => error.message,
    ),
  ).toBe(message);
}

/** A scripted reply that streams `first`, pauses until `release()`, then finishes with `rest`. */
export function held(first: string, rest = "") {
  const gate = Promise.withResolvers<void>();
  return { reply: { chunks: [first, gate.promise, rest] } satisfies Reply, release: () => gate.resolve() };
}

/** Opens an authenticated raw WebSocket client to `host` for testing arbitrary wire requests. */
export async function rawClient(host: { port: number; cookie: string; build: string }) {
  const socket = new WebSocket(`ws://127.0.0.1:${host.port}/api/ws`, { headers: { Cookie: host.cookie } });
  const received: HostMessage[] = [];
  socket.onmessage = (event) => void received.push(JSON.parse(event.data) as HostMessage);
  await new Promise((resolve) => {
    socket.onopen = resolve;
  });
  socket.send(JSON.stringify({ type: "hello", build: host.build }));
  await until(
    () => received.some((message) => message.type === "lists"),
    (there) => there,
  );
  let last = 0;
  return {
    received,
    async send(method: string, args: unknown): Promise<HostMessage> {
      const id = ++last;
      socket.send(JSON.stringify({ type: "request", id, method, args }));
      return (await until(
        () => received.find((message) => (message.type === "answer" || message.type === "error") && message.id === id),
        (found) => found !== undefined,
      ))!;
    },
    async ask(method: string, args: unknown): Promise<{ result?: unknown; error?: string }> {
      const answer = await this.send(method, args);
      return answer.type === "answer" ? { result: answer.result } : { error: (answer as { error: string }).error };
    },
    close: () => socket.close(),
  };
}
