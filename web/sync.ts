// The client's side of the WebSocket (host/contract.ts, host/transport.ts): a copy of the projects, of the threads' rows
// and of the transcript of every open thread, which the host keeps current, and the actions as functions. It connects
// again by itself. Without the DOM and without React, so it runs in the browser and in the tests.
//
// This is the one file of the client that imports pi-durable and chord, and the one that knows how pi-durable keeps
// a queue and a tool call: the rest of the client reads them through the functions here. It needs three exports of
// the two packages, 3 KB together, and pi-durable's comes from the package's root, which is 88 KB when the bundler
// keeps it whole: test/size.test.ts fails when the client's script grows by that.
import { applyImmutable, type Decoder, decoder } from "@earendil-works/chord/delta";
import {
  ConversationTranscript,
  type ConversationView,
  type InboxItem,
  type LiveState,
  type TranscriptView,
} from "@earendil-works/pi-durable";
import type {
  ApnsDevice,
  Calls,
  ClientMessage,
  Decision,
  Effort,
  HostMessage,
  Method,
  Model,
  ModelChoice,
  Project,
  PushDevice,
  Settings,
  Thread,
} from "../host/contract.ts";

export type { TranscriptItem, TranscriptView } from "@earendil-works/pi-durable";
type TranscriptItem = TranscriptView["items"][number];

/**
 * What a view tells of the thread's work, as pi-durable keeps it: `run` while the thread works, `generation` with the
 * reply that is being written and a retry that is waited for, and `runFailure`, why the last reply ended without an
 * answer, until the next one begins.
 */
export type Live = LiveState;
export const liveOf = (view: TranscriptView) => view.docs["pi.live"] as Live | undefined;

/** A call of a tool as the model wrote it: of an answer that is still being written, the arguments there are so far. */
export type ToolCall = { id: string; name: string; args: Readonly<Record<string, unknown>> };
/** What an answer of the model holds, in the order it was written: a text, or a tool call. Not what the model thought. */
export type AnswerPart = string | ToolCall;
const answers = new WeakMap<object, readonly AnswerPart[]>();
/**
 * The texts and the tool calls of an answer, in order: of an entry's message, or of the one that is being written.
 * The same list, with the same calls, for the same message.
 */
export function answerOf(message: object): readonly AnswerPart[] {
  let parts = answers.get(message);
  if (!parts) {
    const { content } = message as {
      content:
        string | readonly { type: string; text?: string; id: string; name: string; arguments: ToolCall["args"] }[];
    };
    if (typeof content === "string") parts = [content];
    else {
      const list: AnswerPart[] = [];
      for (const block of content) {
        const last = list.at(-1);
        // Texts that follow each other are one text, also around what the model thought between them.
        if (block.type === "text") {
          if (typeof last === "string") list[list.length - 1] = last + (block.text ?? "");
          else list.push(block.text ?? "");
        } else if (block.type === "toolCall") list.push({ id: block.id, name: block.name, args: block.arguments });
      }
      parts = list;
    }
    answers.set(message, parts);
  }
  return parts;
}

/** What the engine says of a call beside its result: that it failed and why, that output was dropped, where all of it is. */
type ToolNote = { severity: "info" | "warn" | "error"; code?: string; message: string };
/**
 * What a call came to: the text the model got, `image` when it got a picture, `details`, which a tool leaves for who
 * shows the call (`edit`: its `patch`), the engine's notes, when it ended and how long it took, in milliseconds.
 */
export type ToolResult = {
  call: string;
  text: string;
  image: boolean;
  failed: boolean;
  details: unknown;
  notes: readonly ToolNote[];
  at: number;
  took: number | undefined;
};
const results = new WeakMap<object, ToolResult>();
/** The result of a tool call that an item of a transcript holds, if it is one. The same one for the same item. */
export function toolResultOf(item: TranscriptItem): ToolResult | undefined {
  if (item.kind !== "entry" || item.entry.kind !== "pi.tool-result") return;
  let result = results.get(item);
  if (!result) {
    const message = item.entry.model![0] as unknown as {
      toolCallId: string;
      content: readonly { type: string; text?: string }[];
      details?: unknown;
      isError: boolean;
      timestamp: number;
      durationMs?: number;
    };
    const notes = (item.entry.data as { diagnostics: ToolNote[] }).diagnostics;
    const texts = message.content.flatMap((block) => (block.type === "text" ? [block.text!] : []));
    // The engine writes its notes for the model as a last text, which is not the tool's.
    if (notes.length > 0) texts.pop();
    result = {
      call: message.toolCallId,
      text: texts.join(""),
      image: message.content.some((block) => block.type === "image"),
      failed: message.isError,
      details: message.details,
      notes,
      at: message.timestamp,
      took: message.durationMs,
    };
    results.set(item, result);
  }
  return result;
}

/** Whether the loaded transcript has at least one successful write or edit file change. */
export function hasDiffsOf(view: TranscriptView | undefined): boolean {
  if (!view) return false;
  for (const item of view.items) {
    if (item.kind !== "entry" || item.entry.kind !== "pi.tool-result") continue;
    const msg = item.entry.model?.[0] as
      { toolName?: string; isError?: boolean; details?: { file?: unknown } } | undefined;
    if (
      (msg?.toolName === "write" || msg?.toolName === "edit") &&
      !msg.isError &&
      typeof msg.details?.file === "string"
    )
      return true;
  }
  return false;
}

/**
 * A call that the thread is making now: whether it runs or still waits its turn, the end of its output so far, at most
 * 2,000 lines or 50 KB, and how many lines before that were dropped.
 */
export type RunningCall = { call: string; running: boolean; output: string; dropped: number };
const noRunning: readonly RunningCall[] = [];
const running = new WeakMap<object, RunningCall>();
/** The calls of the round of tools that is under way, without those that have their result. The same one for a call that did not change. */
export function runningCallsOf(view: TranscriptView): readonly RunningCall[] {
  const slots = liveOf(view)?.tools;
  if (!slots) return noRunning;
  return slots.flatMap((slot) => {
    if (slot.status === "done") return [];
    let call = running.get(slot);
    if (!call) {
      call = {
        call: slot.callId,
        running: slot.status === "running",
        output: slot.output ?? "",
        dropped: slot.droppedLines ?? 0,
      };
      running.set(slot, call);
    }
    return [call];
  });
}

const noQuestions: readonly number[] = [];
const questions = new WeakMap<object, { slots: object; list: readonly number[] }>();
/**
 * The questions that wait in a thread for an answer, by the ids of the entries that ask them (`slk.question`), in the
 * order of their calls, which is the order of their cards: those without an answer whose call is one of the round of
 * tools under way, has not ended, and has no result since it asked. The same list while the entries and the round do
 * not change.
 */
export function questionsOf(view: TranscriptView | undefined): readonly number[] {
  const slots = view && liveOf(view)?.tools;
  if (!view || !slots) return noQuestions;
  const known = questions.get(view.items);
  if (known?.slots === slots) return known.list;
  const asked = new Map<number, string>();
  for (const item of view.items) {
    // What was asked before entries that the client does not have may have been answered in them, and a provider may
    // give a later call the id of an earlier one.
    if (item.kind !== "entry") {
      asked.clear();
      continue;
    }
    const { entry } = item;
    if (entry.kind === "slk.question") asked.set(Number(entry.id), (entry.data as { call: string }).call);
    else if (entry.kind === "slk.answer") asked.delete((entry.data as { question: number }).question);
    else if (entry.kind === "pi.tool-result") {
      const call = (entry.model?.[0] as { toolCallId?: string } | undefined)?.toolCallId;
      for (const [id, of] of asked) if (of === call) asked.delete(id);
    }
  }
  // In the order of the calls, which is the order of their cards.
  const waiting = slots.flatMap((slot) =>
    slot.status === "done" ? [] : [...asked].flatMap(([id, call]) => (call === slot.callId ? [id] : [])),
  );
  const list =
    known && known.list.length === waiting.length && known.list.every((id, index) => id === waiting[index])
      ? known.list
      : waiting.length === 0
        ? noQuestions
        : waiting;
  questions.set(view.items, { slots, list });
  return list;
}

/**
 * A follow-up that waits in a thread's queue on the host: its id there and its text. `sent` once it was handed to
 * the work under way, which takes it in at its next step. One that names something (`slk.prompt`)
 * is the text that was typed, with `got`, what the model gets, as a prompt of web/transcript.ts has it.
 */
export type FollowUp = { id: number; text: string; sent: boolean; got?: string };
const noFollowUps: readonly FollowUp[] = [];
const queues = new WeakMap<object, readonly FollowUp[]>();
/**
 * The follow-ups of a view, oldest first: pi-durable's document `pi.inbox`. The same list for the same document,
 * which stays the same one while nothing is queued, changed or placed.
 */
export function queueOf(view: TranscriptView | undefined): readonly FollowUp[] {
  const inbox = view?.docs["pi.inbox"] as { items: readonly InboxItem[] } | undefined;
  if (!inbox || inbox.items.length === 0) return noFollowUps;
  let queue = queues.get(inbox);
  if (!queue) {
    queue = inbox.items.flatMap((item) =>
      item.mode === "write"
        ? []
        : item.entry?.kind === "slk.prompt"
          ? [
              {
                id: item.id,
                text: (item.entry.data as { text: string }).text,
                sent: item.mode === "steer",
                got: textOf(item.content),
              },
            ]
          : [{ id: item.id, text: textOf(item.content), sent: item.mode === "steer" }],
    );
    queues.set(inbox, queue);
  }
  return queue;
}
/** The text of a prompt, which is a text or blocks of text and images. */
const textOf = (content: InboxContent) =>
  typeof content === "string" ? content : content.map((block) => (block.type === "text" ? block.text : "")).join("");

type InboxContent = Extract<InboxItem, { content: unknown }>["content"];

/** A value that changes, as React's `useSyncExternalStore` takes it: `get` returns the same value until it changed. */
export type Store<T> = { get(): T; subscribe(listener: () => void): () => void };

/**
 * `connecting` until the lists have arrived, and again after the socket dropped. `stale` when the host has another
 * build than this client, which is final, as `closed` is, after `stop`.
 */
export type Status = "connecting" | "connected" | "stale" | "closed";

/** A gap of a transcript: entries that the client missed, which `fillGap` loads. */
export type Gap = Extract<TranscriptView["items"][number], { kind: "gap" }>;

/**
 * The client's copy of a thread: `view` once the host has sent it, with the transcript as `items`: every entry the
 * client has seen or loaded, a first item `earlier` while there are entries before them, and a `gap` where it missed
 * some. `error` is why the host does not open the thread.
 */
export type ThreadCopy = { view: TranscriptView | undefined; error: string | undefined };

export type OpenThread = Store<ThreadCopy> & {
  /** Loads the entries before the oldest one the client has. */
  loadEarlier(): Promise<void>;
  /** Loads the next entries of a gap. */
  fillGap(gap: Gap): Promise<void>;
};

export type SyncOptions = {
  /** Opens the WebSocket at the host's `/api/ws`. In a browser the cookie signs it in. */
  socket: () => WebSocket;
  /** The build of this client, which its page names. */
  build: string;
};

export type Sync = ReturnType<typeof connect>;

/** Why a request failed whose answer was lost with the connection: the host may have done what it asked. */
export class Lost extends Error {
  constructor() {
    super("The connection to slk was lost before it answered.");
  }
}

/** What a request waits for: the result, the host's error, or the loss of the connection before either came. */
type Pending = { done(result: unknown): void; fail(error: string): void; lost(): void };

type Opened = {
  id: string;
  /** What `open` returns for the thread. */
  thread: OpenThread;
  store: ReturnType<typeof createStore<ThreadCopy>>;
  transcript: ConversationTranscript;
  /** The view as the host has it, and what reads its changes: both of this connection, and there once it sent the view. */
  view: ConversationView | undefined;
  decode: Decoder | undefined;
};

/** A store with the value it holds, which `set` changes. */
export function createStore<T>(value: T) {
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (next === value) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/**
 * `next`, with the rows of `previous` in place of those equal to them, and `previous` itself when nothing changed: what
 * did not change keeps its identity.
 */
function keep<T extends { id: string }>(previous: readonly T[], next: readonly T[]): readonly T[] {
  const rows = new Map(previous.map((row) => [row.id, row]));
  let same = previous.length === next.length;
  const kept = next.map((row, index) => {
    const old = rows.get(row.id);
    // Both are the host's JSON, with the fields in one order.
    const one = old !== undefined && JSON.stringify(old) === JSON.stringify(row) ? old : row;
    same &&= one === previous[index];
    return one;
  });
  return same ? previous : kept;
}

/** pi-durable's transcript passes a context of chord's on to its loader, which here needs none. */
const noContext = undefined as never;

/** Connects to the host, and stays connected until `stop`. */
export function connect(options: SyncOptions) {
  const status = createStore<Status>("connecting");
  const projects = createStore<readonly Project[]>([]);
  const threads = createStore<readonly Thread[]>([]);
  const models = createStore<readonly ModelChoice[]>([]);
  const settings = createStore<Settings | undefined>(undefined);
  /** The folder of the last `changed`, each time anew. */
  const changed = createStore<{ folder: string } | undefined>(undefined);
  const opened = new Map<string, Opened>();
  const pending = new Map<number, Pending>();
  /** The socket, and whether it is open. */
  let socket: WebSocket | undefined;
  let live = false;
  let lastRequest = 0;
  /** What the page shows, which the host is told on every connection. */
  let presence: ClientMessage = { type: "presence", thread: null, visible: false };
  /** The tries to connect since the last one that got the lists, and the timer of the next one. */
  let tries = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  /** When the host last sent anything, and whether a ping waits for its answer. */
  let heard = 0;
  let probing = false;
  /** Whether the host has sent the lists and the models: what the device kept (`restore`) does not replace them. */
  let listed = false;
  let modeled = false;

  function start() {
    next = undefined;
    const ws = options.socket();
    socket = ws;
    ws.onopen = () => {
      if (ws !== socket) return;
      live = true;
      ws.send(JSON.stringify({ type: "hello", build: options.build } satisfies ClientMessage));
      ws.send(JSON.stringify(presence));
      // At once, and not after the lists: the open threads are current again one exchange earlier.
      for (const thread of opened.values()) watch(thread);
    };
    ws.onmessage = (event) => {
      if (ws !== socket) return;
      heard = performance.now();
      take(JSON.parse(String(event.data)) as HostMessage);
    };
    ws.onclose = () => {
      if (ws === socket) dropped();
    };
  }

  /** Lets go of the socket, which may still be open: what waited for an answer of it fails. */
  function leave() {
    const left = socket;
    socket = undefined;
    live = false;
    const waiting = [...pending.values()];
    pending.clear();
    for (const thread of opened.values()) {
      thread.view = undefined;
      thread.decode = undefined;
    }
    for (const request of waiting) request.lost();
    left?.close();
  }

  /** The socket closed: the next try is set. */
  function dropped() {
    leave();
    // At once, then after 100 ms, 200 ms and so on, up to 5 s. Set before the status tells of it: who hears that may
    // stop the client or wake it.
    next = setTimeout(start, tries === 0 ? 0 : Math.min(50 * 2 ** tries, 5000));
    tries += 1;
    status.set("connecting");
  }

  /**
   * Asks the host whether the connection still works: a socket can stay open after its connection died, as a phone's
   * that slept, and only the host's idle timeout of 120 s would close it. Without an answer in 1.5 s it is let go of,
   * and a new one is made at once.
   */
  function probe() {
    if (!live || probing) return;
    probing = true;
    const timer = setTimeout(dropped, 1500);
    const answered = () => {
      probing = false;
      clearTimeout(timer);
    };
    request("ping", {}, { done: answered, fail: answered, lost: answered });
  }
  // After 25 s without a word of the host's. A browser runs no timer of a page that sleeps: `wake` asks when it is back.
  const quiet = setInterval(() => performance.now() - heard >= 25_000 && probe(), 5000);

  function take(message: HostMessage) {
    switch (message.type) {
      case "models":
        modeled = true;
        models.set(message.models);
        break;
      case "settings":
        settings.set(message.settings);
        break;
      case "lists":
        tries = 0;
        listed = true;
        projects.set(keep(projects.get(), message.projects));
        threads.set(keep(threads.get(), message.threads));
        // Unless who heard of the lists stopped the client or woke it, which lets go of this socket.
        if (live) status.set("connected");
        break;
      case "answer": {
        const request = pending.get(message.id);
        pending.delete(message.id);
        request?.done(message.result);
        break;
      }
      case "error": {
        // Without an id it is about a message this file should not have sent.
        if (message.id === undefined) return console.error("slk:", message.error);
        const request = pending.get(message.id);
        pending.delete(message.id);
        request?.fail(message.error);
        break;
      }
      case "ops": {
        const thread = opened.get(message.thread);
        // Changes of a thread that was closed meanwhile, or opened again and not yet answered, are of an earlier view.
        if (!thread?.decode) return;
        thread.view = applyImmutable(thread.view, thread.decode.decode(message.ops));
        show(thread, thread.transcript.merge(thread.view!));
        break;
      }
      case "changed":
        changed.set({ folder: message.folder });
        break;
      case "stale":
        leave();
        status.set("stale");
        break;
    }
  }

  /** Sends a request, unless there is no connection. One of the three functions of `waits` is then called, once. */
  function request<M extends Method>(method: M, args: Calls[M]["args"], waits: Pending): boolean {
    if (!live) return false;
    const id = ++lastRequest;
    pending.set(id, waits);
    socket!.send(JSON.stringify({ type: "request", id, method, args } as ClientMessage));
    return true;
  }

  /**
   * Asks the host and returns its answer, or throws its error. Without a connection it throws at once, and when the
   * connection is lost before the answer too (`Lost`): nothing is sent again by itself.
   */
  function call<M extends Method>(method: M, args: Calls[M]["args"]): Promise<Calls[M]["result"]> {
    return new Promise((resolve, reject) => {
      const sent = request(method, args, {
        done: resolve as (result: unknown) => void,
        fail: (error) => reject(new Error(error)),
        lost: () => reject(new Lost()),
      });
      if (!sent) reject(new Error("Not connected to slk."));
    });
  }

  function show(thread: Opened, view: TranscriptView) {
    const shown = thread.store.get();
    if (shown.view !== view || shown.error !== undefined) thread.store.set({ view, error: undefined });
  }

  /** Has the host open a thread: from the entry after the newest one the client has, if it has any. */
  function watch(thread: Opened) {
    request(
      "open",
      { thread: thread.id, from: thread.transcript.resume?.from },
      {
        done(view) {
          if (opened.get(thread.id) !== thread) return;
          // The changes after this view count from it, and name their paths anew.
          thread.view = view as ConversationView;
          thread.decode = decoder();
          show(thread, thread.transcript.merge(thread.view));
        },
        fail(error) {
          if (opened.get(thread.id) === thread) thread.store.set({ view: thread.store.get().view, error });
        },
        // It is opened again when the connection is back.
        lost() {},
      },
    );
  }

  start();
  return {
    status: status as Store<Status>,
    /** Every project, the deleted ones too, by name. */
    projects: projects as Store<readonly Project[]>,
    /** Every thread: those that are not archived, then the archive, each with the pinned first, then by last activity. */
    threads: threads as Store<readonly Thread[]>,
    /** The models of the host's providers, in the order a list offers them. There before the first lists. */
    models: models as Store<readonly ModelChoice[]>,
    /** The providers and Settings' choices. There before the first lists. */
    settings: settings as Store<Settings | undefined>,

    /** Opens a thread, or returns it when it is open: its copy is kept current until `close`. */
    open(id: string): OpenThread {
      const open = opened.get(id);
      if (open) return open.thread;
      const transcript = new ConversationTranscript(
        (query, limit) => call("entries", { thread: id, ...query, order: query.order ?? "descending", limit }) as never,
      );
      const store = createStore<ThreadCopy>({ view: undefined, error: undefined });
      const thread: OpenThread = {
        get: store.get,
        subscribe: store.subscribe,
        loadEarlier: async () => show(kept, await transcript.loadEarlier(noContext)),
        fillGap: async (gap) => show(kept, await transcript.fillGap(gap, noContext)),
      };
      const kept: Opened = { id, thread, store, transcript, view: undefined, decode: undefined };
      opened.set(id, kept);
      watch(kept);
      return thread;
    },

    /**
     * Shows what the device kept of the host's state (web/kept.ts) where the host has not sent its own: the lists and
     * the models, before the first ones, and a thread's view, while the thread is open and has none.
     */
    restore(kept: {
      projects?: readonly Project[];
      threads?: readonly Thread[];
      models?: readonly ModelChoice[];
      thread?: string;
      view?: TranscriptView;
    }) {
      if (kept.projects && kept.threads && !listed) {
        projects.set(kept.projects);
        threads.set(kept.threads);
      }
      if (kept.models && !modeled) models.set(kept.models);
      const open = kept.thread === undefined ? undefined : opened.get(kept.thread);
      const shown = open?.store.get();
      if (kept.view && shown && !shown.view && !shown.error) open!.store.set({ view: kept.view, error: undefined });
    },

    /** Closes a thread: the host stops sending its changes, and its copy is dropped. */
    close(id: string) {
      if (!opened.delete(id)) return;
      request("close", { thread: id }, { done() {}, fail() {}, lost() {} });
    },

    createProject: (input: { name: string; folder: string }) => call("createProject", input),
    updateProject: (id: string, change: { name?: string; folder?: string; allowAll?: boolean; disallow?: string[] }) =>
      call("updateProject", { ...change, id }),
    deleteProject: (id: string) => call("deleteProject", { id }),
    createThread: (input: Calls["createThread"]["args"]) => call("createThread", input),
    /** The worktree a new thread would get for a prompt, and the open issues of a project (web/where.tsx, web/issues.ts). */
    worktree: (project: string, prompt: string) => call("worktree", { project, prompt }),
    issues: (project: string) => call("issues", { project }),
    updateThread: (
      id: string,
      change: {
        title?: string;
        pinned?: boolean;
        archived?: boolean;
        unread?: boolean;
        model?: Model;
        effort?: Effort;
      },
    ) => call("updateThread", { ...change, id }),
    /** Sends a prompt. The host takes one under a `key`: after `Lost` it can be sent again, or asked about with `sent`. */
    send: (thread: string, prompt: string, attachments?: string[], key?: string) =>
      call("send", { thread, prompt, attachments, key }),
    sent: (thread: string, key: string) => call("sent", { thread, key }),
    editFollowUp: (thread: string, id: number, prompt: string, attachments?: string[]) =>
      call("editFollowUp", { thread, id, prompt, attachments }),
    removeFollowUp: (thread: string, id: number) => call("removeFollowUp", { thread, id }),
    sendFollowUps: (thread: string) => call("sendFollowUps", { thread }),
    stopThread: (thread: string) => call("stop", { thread }),
    /** Goes on with the thread's last reply, which was stopped. */
    resumeThread: (thread: string) => call("resume", { thread }),
    /** Answers the permission that the entry `permission` of the thread asks. */
    decide: (thread: string, permission: number, decision: Decision) =>
      call("decide", { thread, permission, decision }),
    /** Answers the question that the entry `question` of the thread asks: with an option, by its place, or a text. */
    answer: (thread: string, question: number, answer: { option: number } | { text: string }) =>
      call("answer", { thread, question, ...answer }),

    /** The host's key for push, which a browser subscribes with. */
    pushKey: () => call("pushKey", {}),
    /** Has the host send this device push notifications, or stop. */
    subscribePush: (device: PushDevice) => call("subscribePush", device),
    unsubscribePush: (endpoint: string) => call("unsubscribePush", { endpoint }),
    /** Has the host send this device of the slk app notifications by APNs (docs/architecture.md). */
    subscribeApns: (device: ApnsDevice) => call("subscribeApns", device),

    /** Settings: a provider's key, sign-in or client, what new threads and titles are asked with, the models offered. */
    saveKey: (provider: string, key: string) => call("saveKey", { provider, key }),
    saveClient: (provider: string, id: string, secret: string) => call("saveClient", { provider, id, secret }),
    disconnect: (provider: string) => call("disconnect", { provider }),
    signIn: (provider: string) => call("signIn", { provider }),
    signInCode: (provider: string, code: string) => call("signInCode", { provider, code }),
    cancelSignIn: (provider: string) => call("cancelSignIn", { provider }),
    updateSettings: (change: Calls["updateSettings"]["args"]) => call("updateSettings", change),
    providerModels: (provider: string) => call("providerModels", { provider }),
    /** For completion: the files of a thread's folder, or of a project's, that match `query`. */
    files: (at: { thread: string } | { project: string }, query: string) => call("files", { ...at, query }),
    /** For completion: the user's commands and the skills of a thread's folder, or of a project's. */
    commands: (at: { thread: string } | { project: string }) => call("commands", at),
    /**
     * Changes: a thread's folder's changes and one file's diff for the Changes tab, the branch
     * for the inline card, and a file's reviewed mark at its change. `changed` names a folder whose changes the host
     * says to ask for again.
     */
    changes: (thread: string) => call("changes", { thread }),
    changesFile: (thread: string, path: string) => call("changesFile", { thread, path }),
    branch: (thread: string) => call("branch", { thread }),
    review: (thread: string, path: string, change: number, reviewed: boolean) =>
      call("review", { thread, path, change, reviewed }),
    changed,
    /** A reply's boxes ticked, and which paths it names are files. */
    tick: (thread: string, reply: number, box: number, ticked: boolean) => call("tick", { thread, reply, box, ticked }),
    paths: (thread: string, paths: string[]) => call("paths", { thread, paths }),

    /**
     * Tells the host which thread the page shows and whether the page is visible: no push is sent for a thread that
     * a visible page shows. Again on every connection.
     */
    present(thread: string | null, visible: boolean) {
      presence = { type: "presence", thread, visible };
      if (live) socket!.send(JSON.stringify(presence));
    },

    /**
     * Tries to connect now, and not when the next try is due or when a try that hangs gives up: the page became
     * visible, or the network is back. Connected, it asks whether the connection still works.
     */
    wake() {
      if (status.get() === "connected") return probe();
      if (status.get() !== "connecting") return;
      clearTimeout(next);
      leave();
      tries = 0;
      start();
    },

    /** Closes the connection for good. */
    stop() {
      clearInterval(quiet);
      clearTimeout(next);
      next = undefined;
      leave();
      status.set("closed");
    },
  };
}
