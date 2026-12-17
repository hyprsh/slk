// The transport: the WebSocket at `/api/ws`, one for each client, which carries the changes down and the actions up.
// The messages are in host/contract.ts.
//
// Nothing a client sends reaches the engine unchecked. A message the host cannot take is answered with an error, and
// the socket stays open. What ends a socket is what leaves its client with a copy that the next messages cannot bring
// up to date; the client then connects again and starts over.
import type { ServerWebSocket, WebSocketHandler } from "bun";
import type { Decision, Effort, HostMessage, Uploaded } from "./contract.ts";
import type { Engine, Scope, ThreadWatch } from "./engine.ts";
import { log, logError, logRefused } from "./log.ts";
import type { Providers } from "./providers.ts";
import type { Push } from "./push.ts";

/** The longest message a client may send. Bun closes a socket that sends a longer one. */
const maxMessage = 1024 * 1024;
/**
 * What may wait in a socket to be sent to its client, in bytes. Bun closes the socket of a client that is further
 * behind. Only the lists and the answers can get there: the changes of a thread wait while anything waits to be sent
 * (see `open`). It does not bound one message, which is as large as the view or the entries it carries.
 */
const maxWaiting = 16 * 1024 * 1024;
/**
 * The most bytes of a change of a thread that adds several entries (#49). Only one that folds what a client missed
 * while it was behind gets there: the client starts over, and gets the newest entries and a gap that it can load. What
 * a single entry adds would be no smaller then.
 */
const maxFolded = 2_000_000;
/** The shortest message that is worth compressing, in bytes. */
const minCompressed = 4096;
/** The threads a client may have open at once. Each is a watch of the engine's. */
const maxOpen = 16;
/** The requests of a client that the host works on at once. The engine makes its changes one after the other. */
const maxRequests = 64;
/** The lengths the texts of a request may have, in characters. */
const maxName = 200;
const maxFolder = 4096;
const maxPrompt = 256 * 1024;
/**
 * The files a prompt may be sent with (as host/uploads.ts), and the most bytes of one: a phone's
 * photo is 2 to 12 MB.
 */
const maxAttachments = 10;
export const mostUpload = 20 * 1024 * 1024;
/** The commands that one request may take out of a project's list. */
const maxCommands = 1000;
/** The length of a provider's key, and of what a sign-in's page shows to paste back. */
const maxKey = 4096;
/** The models of a provider that may be offered: OpenRouter has about 400. */
const maxModels = 5000;
/** The length of a push service's address, and of the name of a device's kind. */
const maxEndpoint = 2048;
const maxDevice = 100;

const efforts: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] satisfies Effort[];
const decisions: readonly string[] = ["once", "always", "decline"] satisfies Decision[];

/**
 * An open thread of a client. `watch` is there once the engine has begun it, and `wake` while its listener waits for
 * the socket: it ends the wait.
 */
type Open = { watch: ThreadWatch | undefined; closed: boolean; wake: (() => void) | undefined };

/** What the host keeps for a socket. */
type Client = {
  /** Whether it said hello, with the build of this host. */
  greeted: boolean;
  /** Its open threads, by id. */
  open: Map<string, Open>;
  /** Whether the socket has more to send than the client has taken. */
  behind: boolean;
  /** The requests of it that are not answered yet. */
  requests: number;
  /** The thread its page shows, and whether the page is visible. */
  shows: string | null;
  visible: boolean;
};

type Socket = ServerWebSocket<undefined>;

/** A request that the host refuses, with the reason for the client. */
class Refused extends Error {}

// The checks of what a request carries. An argument that may be left out is checked where it is read, and not by one
// helper for all of them: the ahead-of-time compiler takes the results of such a helper to be of one type, and then
// warns of every field of the engine's rows that one of them reaches.

/** The arguments of a request: an object with no other fields than `names`. */
function fields(args: unknown, names: readonly string[]): Record<string, unknown> {
  if (typeof args !== "object" || args === null || Array.isArray(args)) throw new Refused("The arguments are missing.");
  for (const name of Object.keys(args)) {
    if (!names.includes(name)) throw new Refused(`Unknown argument: ${name.slice(0, 40)}`);
  }
  return args as Record<string, unknown>;
}
function text(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw new Refused(`The ${name} must be a text.`);
  if (value.length > max) throw new Refused(`The ${name} is longer than ${max} characters.`);
  return value;
}
/** The id of a project or of a thread, which is a number as a text. Whether there is one with it, the engine says. */
function id(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^\d{1,15}$/.test(value)) throw new Refused(`The ${name} must be an id.`);
  return value;
}
/** The id of an entry, or a count. */
function integer(value: unknown, name: string, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new Refused(`The ${name} must be a whole number from 0 to ${max}.`);
  }
  return value;
}
function flag(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new Refused(`The ${name} must be true or false.`);
  return value;
}
/** A model, by its provider and its id there. Whether the host has it, the engine says. */
function model(value: unknown) {
  const given = fields(value, ["provider", "id"]);
  return { provider: text(given.provider, "provider", maxName), id: text(given.id, "model", maxName) };
}
function effort(value: unknown): Effort {
  if (typeof value !== "string" || !efforts.includes(value)) throw new Refused("The effort is not one slk knows.");
  return value as Effort;
}
/** Commands of a project's list: each is as long as a model wrote it, and a list has as many as a user allowed. */
function commands(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > maxCommands) throw new Refused("The commands must be a list.");
  return value.map((command) => text(command, "command", maxPrompt));
}
/** The ids of the uploads a prompt is sent with (host/uploads.ts), when there are any. */
function attachments(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxAttachments) {
    throw new Refused(`The attachments must be a list of at most ${maxAttachments}.`);
  }
  return value.map((one) => {
    if (typeof one !== "string" || !/^[\w-]{22}$/.test(one)) throw new Refused("An attachment must be an id.");
    return one;
  });
}
/** The client's name for a prompt that it sends. */
function promptKey(value: unknown): string {
  if (typeof value !== "string" || !/^[\w-]{1,64}$/.test(value)) {
    throw new Refused("The key must be 1 to 64 letters or digits.");
  }
  return value;
}
/** A key of a push subscription, in URL-safe base64: `bytes` long, and of a public key, a point of P-256 uncompressed. */
function pushKey(value: unknown, name: string, bytes: number): string {
  const key = typeof value === "string" && /^[\w-]+$/.test(value) ? Buffer.from(value, "base64url") : undefined;
  if (key?.length !== bytes || (bytes === 65 && key[0] !== 4)) throw new Refused(`The ${name} is not a key.`);
  return value as string;
}
/** A device token of APNs, which the app gets in hex: 32 bytes now, and Apple says not to count on its length. */
function deviceToken(value: unknown): string {
  if (typeof value !== "string" || !/^(?:[0-9a-f]{2}){32,100}$/i.test(value)) {
    throw new Refused("The device token must be 32 to 100 bytes in hex.");
  }
  return value.toLowerCase();
}
function apnsEnvironment(value: unknown): "sandbox" | "production" {
  if (value !== "sandbox" && value !== "production") {
    throw new Refused("The environment must be sandbox or production.");
  }
  return value;
}
/** The origin a page uses slk at, which a notification opens a thread at. */
function origin(value: unknown): string {
  if (typeof value !== "string" || !/^https?:\/\/[\w.-]+(:\d{1,5})?$/.test(value)) {
    throw new Refused("The origin must be one of a page.");
  }
  return value;
}
/** Where completion looks: a thread, or a project for its thread that is not started yet, and not both. */
function scope(args: Record<string, unknown>): Scope {
  if ((args.thread === undefined) === (args.project === undefined)) throw new Refused("Name a thread or a project.");
  return args.thread === undefined
    ? { thread: null, project: id(args.project, "project") }
    : { thread: id(args.thread, "thread"), project: null };
}
const name = (value: unknown, what: string) => text(value, what, maxName);
const folder = (value: unknown, what: string) => text(value, what, maxFolder);
const entry = (value: unknown, what: string) => integer(value, what, Number.MAX_SAFE_INTEGER);
const threadArg = (given: unknown) => id(fields(given, ["thread"]).thread, "thread");
const providerArg = (given: unknown) => name(fields(given, ["provider"]).provider, "provider");
const queryNumber = (value: string | undefined) => (value && /^\d+$/.test(value) ? Number(value) : Number.NaN);

/**
 * The body of a request, at most `most` bytes of it: nothing when it has more. Read as it arrives, so that a request
 * that is too large is not held whole.
 */
export async function bodyOf(request: Request, most: number): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > most) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * A picture as the host answers it: never taken for another type, and in a sandbox where it is opened as a page, as
 * an SVG could be, and not to be shown by another site's page.
 */
function pictureAnswer(bytes: Uint8Array, type: string, cache: string) {
  return new Response(bytes, {
    headers: {
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": cache,
    },
  });
}

/**
 * The transport of a host whose client is of `build`. `websocket` is for `Bun.serve`, and takes no socket before
 * `start` has given it the engine: `ready` says when.
 */
export function createTransport(build: string, push: Push, providers: Providers) {
  const clients = new Map<Socket, Client>();
  const started = Promise.withResolvers<void>();
  let engine: Engine;

  /** Sends a message, unless the socket is closed. */
  function send(socket: Socket, client: Client, message: HostMessage | string) {
    if (clients.get(socket) !== client) return;
    const text = typeof message === "string" ? message : JSON.stringify(message);
    const status = socket.send(text, text.length >= minCompressed);
    // Not all of it went out: the client is slow, or away.
    if (status === -1) client.behind = true;
    // Dropped. The client would miss it, so it has to start over.
    if (status === 0) socket.close();
  }

  /** The models and Settings, as the two messages that a client gets after its hello and after every change of them. */
  const settings = (): [string, string] => [
    JSON.stringify({ type: "models", models: providers.offered() } satisfies HostMessage),
    JSON.stringify({ type: "settings", settings: providers.settings() } satisfies HostMessage),
  ];

  /** The lists as one text, for every client the same. */
  const lists = () =>
    JSON.stringify({
      type: "lists",
      projects: engine.projects(),
      threads: [...engine.threads(), ...engine.threads({ archived: true })],
    } satisfies HostMessage);

  /**
   * Opens a thread for a client: answers with the view, and sends every change after it.
   *
   * A slow client must not make the host keep what it has not taken yet. So a change is not sent while the socket
   * still has something to send: the listener waits until all of it is sent or the thread is closed, and the engine
   * gives it the changes made meanwhile as one, folded, in its next call. What waits for a client is then one message
   * for each open thread, and not the reply's history. The engine and the other clients do not wait: each watch has
   * its own listener.
   */
  async function open(socket: Socket, client: Client, request: number, thread: string, from: number | undefined) {
    if (client.open.has(thread)) throw new Refused("This thread is already open.");
    if (client.open.size >= maxOpen) throw new Refused("Too many threads are open.");
    const opened: Open = { watch: undefined, closed: false, wake: undefined };
    client.open.set(thread, opened);
    try {
      opened.watch = await engine.watch(thread, { from });
    } catch (error) {
      if (client.open.get(thread) === opened) client.open.delete(thread);
      throw error;
    }
    // Closed while the engine began the watch.
    if (opened.closed) {
      void opened.watch.stop();
      throw new Refused("This thread was closed.");
    }
    // Before the watch starts, so that no change can come before the view it changes.
    send(socket, client, { type: "answer", id: request, result: opened.watch.view });
    opened.watch.start(async ({ ops }) => {
      while (client.behind && !opened.closed) {
        await new Promise<void>((resolve) => {
          opened.wake = resolve;
        });
      }
      if (opened.closed) return;
      const message = JSON.stringify({ type: "ops", thread, ops } satisfies HostMessage);
      if (Buffer.byteLength(message) > maxFolded) {
        const added = ops.reduce((sum, op) => sum + (op[0] === "p" ? (op.at(-1) as unknown[]).length : 0), 0);
        if (added > 1) return socket.close();
      }
      send(socket, client, message);
    });
  }

  /** Ends an open thread: nothing of it is sent after this returns, and its listener waits no longer. */
  function close(opened: Open) {
    opened.closed = true;
    opened.wake?.();
    return opened.watch?.stop();
  }

  /** Decides a permission: of a client's request, or from a notification. */
  async function decide(given: unknown) {
    const args = fields(given, ["thread", "permission", "decision"]);
    const permission = entry(args.permission, "permission");
    if (typeof args.decision !== "string" || !decisions.includes(args.decision)) {
      throw new Refused("The decision is not one slk knows.");
    }
    await engine.decide(id(args.thread, "thread"), permission, args.decision as Decision);
  }

  /** What a request to answer a question says, or to change its answer. */
  function replyOf(given: unknown) {
    const args = fields(given, ["thread", "question", "option", "text"]);
    const question = entry(args.question, "question");
    // One of the two: an option, by its place among the question's six at most, or the user's own words.
    if ((args.option === undefined) === (args.text === undefined)) {
      throw new Refused("An answer is an option or a text.");
    }
    const option = args.option === undefined ? null : integer(args.option, "option", 5);
    const words = args.text === undefined ? null : text(args.text, "answer", maxPrompt);
    return [id(args.thread, "thread"), question, { option, text: words }] as const;
  }

  /** Answers a question: of a client's request, or from a notification. */
  const reply = (given: unknown) => engine.answer(...replyOf(given));

  /** Does what a request asks for, with every argument checked, and answers it. Throws what refuses it. */
  async function act(socket: Socket, client: Client, request: number, method: unknown, given: unknown) {
    const answer = (result: unknown) => send(socket, client, { type: "answer", id: request, result });
    switch (method) {
      case "createProject": {
        const args = fields(given, ["name", "folder"]);
        return answer(
          await engine.createProject({ name: name(args.name, "name"), folder: folder(args.folder, "folder") }),
        );
      }
      case "updateProject": {
        const args = fields(given, ["id", "name", "folder", "allowAll", "disallow"]);
        const change = {
          name: args.name === undefined ? undefined : name(args.name, "name"),
          folder: args.folder === undefined ? undefined : folder(args.folder, "folder"),
          allowAll: args.allowAll === undefined ? undefined : flag(args.allowAll, '"Allow all" switch'),
          disallow: args.disallow === undefined ? undefined : commands(args.disallow),
        };
        return answer(await engine.updateProject(id(args.id, "project"), change));
      }
      case "deleteProject":
        await engine.deleteProject(id(fields(given, ["id"]).id, "project"));
        return answer(null);
      case "createThread": {
        const args = fields(given, ["project", "model", "effort", "worktree", "key"]);
        const asks = { model: model(args.model), effort: effort(args.effort) };
        const prompt = args.worktree === undefined ? undefined : text(args.worktree, "prompt", maxPrompt);
        const key = args.key === undefined ? undefined : promptKey(args.key);
        return answer(await engine.createThread({ project: id(args.project, "project"), ...asks }, prompt, key));
      }
      case "worktree": {
        const args = fields(given, ["project", "prompt"]);
        return answer(await engine.worktree(id(args.project, "project"), text(args.prompt, "prompt", maxPrompt)));
      }
      case "issues": {
        const args = fields(given, ["project"]);
        return answer(await engine.issues(id(args.project, "project")));
      }
      case "updateThread": {
        const args = fields(given, ["id", "title", "pinned", "archived", "unread", "model", "effort"]);
        const change = {
          title: args.title === undefined ? undefined : name(args.title, "title"),
          pinned: args.pinned === undefined ? undefined : flag(args.pinned, "pin"),
          archived: args.archived === undefined ? undefined : flag(args.archived, "archive"),
          unread: args.unread === undefined ? undefined : flag(args.unread, "unread mark"),
          model: args.model === undefined ? undefined : model(args.model),
          effort: args.effort === undefined ? undefined : effort(args.effort),
        };
        return answer(await engine.updateThread(id(args.id, "thread"), change));
      }
      case "send": {
        const args = fields(given, ["thread", "prompt", "attachments", "key"]);
        const prompt = text(args.prompt, "prompt", maxPrompt);
        const key = args.key === undefined ? undefined : promptKey(args.key);
        await engine.send(id(args.thread, "thread"), prompt, attachments(args.attachments), key);
        return answer(null);
      }
      case "sent": {
        const args = fields(given, ["thread", "key"]);
        return answer(await engine.sent(id(args.thread, "thread"), promptKey(args.key)));
      }
      case "editFollowUp": {
        const args = fields(given, ["thread", "id", "prompt", "attachments"]);
        const followUp = entry(args.id, "follow-up");
        const prompt = text(args.prompt, "prompt", maxPrompt);
        await engine.editFollowUp(id(args.thread, "thread"), followUp, prompt, attachments(args.attachments));
        return answer(null);
      }
      case "removeFollowUp": {
        const args = fields(given, ["thread", "id"]);
        await engine.removeFollowUp(id(args.thread, "thread"), entry(args.id, "follow-up"));
        return answer(null);
      }
      case "sendFollowUps":
        await engine.sendFollowUps(threadArg(given));
        return answer(null);
      case "stop":
        await engine.stop(threadArg(given));
        return answer(null);
      case "resume":
        await engine.resume(threadArg(given));
        return answer(null);
      case "decide":
        await decide(given);
        return answer(null);
      case "answer":
        await reply(given);
        return answer(null);
      case "changeAnswer":
        return answer(await engine.changeAnswer(...replyOf(given)));
      case "open": {
        const args = fields(given, ["thread", "from"]);
        return open(
          socket,
          client,
          request,
          id(args.thread, "thread"),
          args.from === undefined ? undefined : entry(args.from, "entry"),
        );
      }
      case "close": {
        const args = fields(given, ["thread"]);
        const thread = id(args.thread, "thread");
        const opened = client.open.get(thread);
        if (!opened) throw new Refused("This thread is not open.");
        client.open.delete(thread);
        await close(opened);
        return answer(null);
      }
      case "ping": {
        fields(given, []);
        return answer(null);
      }
      case "pushKey": {
        fields(given, []);
        return answer(await push.publicKey());
      }
      case "subscribePush": {
        const args = fields(given, ["endpoint", "p256dh", "auth", "origin", "device"]);
        const endpoint = text(args.endpoint, "address", maxEndpoint);
        if (!push.known(endpoint)) throw new Refused("The address is not one of a push service slk sends to.");
        push.subscribe({
          endpoint,
          p256dh: pushKey(args.p256dh, "public key", 65),
          auth: pushKey(args.auth, "secret", 16),
          origin: origin(args.origin),
          device: text(args.device, "device", maxDevice),
        });
        return answer(null);
      }
      case "unsubscribePush": {
        const args = fields(given, ["endpoint"]);
        push.unsubscribe(text(args.endpoint, "address", maxEndpoint));
        return answer(null);
      }
      case "subscribeApns": {
        const args = fields(given, ["token", "environment"]);
        push.subscribeApns({ token: deviceToken(args.token), environment: apnsEnvironment(args.environment) });
        return answer(null);
      }
      case "saveKey": {
        const args = fields(given, ["provider", "key"]);
        await providers.saveKey(name(args.provider, "provider"), text(args.key, "key", maxKey));
        return answer(null);
      }
      case "saveClient": {
        const args = fields(given, ["provider", "id", "secret"]);
        const client = [text(args.id, "client ID", maxName), text(args.secret, "client secret", maxName)] as const;
        await providers.saveClient(name(args.provider, "provider"), ...client);
        return answer(null);
      }
      case "disconnect":
        await providers.disconnect(providerArg(given));
        return answer(null);
      case "signIn":
        providers.startSignIn(providerArg(given));
        return answer(null);
      case "signInCode": {
        const args = fields(given, ["provider", "code"]);
        await providers.signInCode(name(args.provider, "provider"), text(args.code, "code", maxKey));
        return answer(null);
      }
      case "cancelSignIn":
        providers.cancelSignIn(providerArg(given));
        return answer(null);
      case "updateSettings": {
        const args = fields(given, ["defaultModel", "effort", "titleModel", "offered"]);
        let offered: { provider: string; models: string[] | null } | undefined;
        if (args.offered !== undefined) {
          const given = fields(args.offered, ["provider", "models"]);
          const ids = given.models;
          if (ids !== null && (!Array.isArray(ids) || ids.length > maxModels)) {
            throw new Refused("The models must be a list.");
          }
          offered = {
            provider: name(given.provider, "provider"),
            models: ids === null ? null : ids.map((one: unknown) => name(one, "model")),
          };
        }
        providers.update({
          defaultModel: args.defaultModel === undefined ? undefined : model(args.defaultModel),
          effort: args.effort === undefined ? undefined : effort(args.effort),
          titleModel:
            args.titleModel === undefined ? undefined : args.titleModel === null ? null : model(args.titleModel),
          offered,
        });
        return answer(null);
      }
      case "files": {
        const args = fields(given, ["thread", "project", "query"]);
        return answer(await engine.files(scope(args), text(args.query, "query", maxFolder)));
      }
      case "commands": {
        const args = fields(given, ["thread", "project"]);
        return answer(engine.commands(scope(args)));
      }
      case "changes":
        return answer(await engine.changes(threadArg(given)));
      case "changesFile": {
        const args = fields(given, ["thread", "path"]);
        return answer(await engine.changesFile(id(args.thread, "thread"), folder(args.path, "path")));
      }
      case "branch":
        return answer(await engine.branch(threadArg(given)));
      case "review": {
        const args = fields(given, ["thread", "path", "change", "reviewed"]);
        const change = entry(args.change, "change");
        const path = folder(args.path, "path");
        await engine.review(id(args.thread, "thread"), path, change, flag(args.reviewed, "reviewed mark"));
        return answer(null);
      }
      case "tick": {
        const args = fields(given, ["thread", "reply", "box", "ticked"]);
        const reply = entry(args.reply, "reply");
        const box = integer(args.box, "box", 9999);
        await engine.tick(id(args.thread, "thread"), reply, box, flag(args.ticked, "tick"));
        return answer(null);
      }
      case "paths": {
        const args = fields(given, ["thread", "paths"]);
        if (!Array.isArray(args.paths) || args.paths.length > 200)
          throw new Refused("The paths must be a list of at most 200.");
        const paths = args.paths.map((path: unknown) => folder(path, "path"));
        return answer(engine.paths(id(args.thread, "thread"), paths));
      }
      case "providerModels":
        return answer(providers.catalog(providerArg(given)));
      case "entries": {
        const args = fields(given, ["thread", "minEntryId", "maxEntryId", "order", "limit"]);
        if (args.order !== "ascending" && args.order !== "descending") throw new Refused("The order is missing.");
        const query = {
          minEntryId: args.minEntryId === undefined ? undefined : entry(args.minEntryId, "first entry"),
          maxEntryId: args.maxEntryId === undefined ? undefined : entry(args.maxEntryId, "last entry"),
          order: args.order === "ascending" ? ("ascending" as const) : ("descending" as const),
        };
        const limit = integer(args.limit, "limit", 100);
        if (limit === 0) throw new Refused("The limit must be at least 1.");
        return answer(await engine.entries(id(args.thread, "thread"), query, limit));
      }
      default:
        throw new Refused("Unknown method.");
    }
  }

  const connected = () => [...clients.values()].filter(({ greeted }) => greeted).length;

  const websocket: WebSocketHandler<undefined> = {
    maxPayloadLength: maxMessage,
    backpressureLimit: maxWaiting,
    closeOnBackpressureLimit: true,
    // With one compressor for all sockets: the lists are sent whole after every change, and shrink to a fifth.
    perMessageDeflate: { compress: "shared", decompress: "shared" },

    open(socket) {
      clients.set(socket, {
        greeted: false,
        open: new Map(),
        behind: false,
        requests: 0,
        shows: null,
        visible: false,
      });
    },

    message(socket, data) {
      const client = clients.get(socket);
      if (!client) return;
      const refuse = (error: string, id?: number) => send(socket, client, { type: "error", id, error });
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return refuse("The message is not JSON.");
      }
      if (typeof message !== "object" || message === null) return refuse("The message is not an object.");
      const { type, build: theirs, id, method, args, thread, visible } = message as Record<string, unknown>;

      if (type === "hello") {
        if (client.greeted) return refuse("Hello was said before.");
        if (theirs !== build) {
          // An older client that the browser kept. Nothing else is said to it.
          logRefused("GET /api/ws", "a client of another build");
          send(socket, client, { type: "stale", build });
          return socket.close();
        }
        client.greeted = true;
        log(`client connected, ${connected()} now`);
        for (const message of settings()) send(socket, client, message);
        return send(socket, client, lists());
      }
      if (!client.greeted) return refuse("Say hello first.");
      if (type === "presence") {
        if (
          typeof visible !== "boolean" ||
          (thread !== null && (typeof thread !== "string" || !/^\d{1,15}$/.test(thread)))
        ) {
          return refuse("The presence is not a thread and whether it is visible.");
        }
        client.shows = thread;
        client.visible = visible;
        return;
      }
      if (type !== "request") return refuse("Unknown message type.");
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) return refuse("The request has no id.");
      // A close is taken in any case: it frees what the client no longer wants, and there is one for each open thread
      // at most.
      if (client.requests >= maxRequests && method !== "close") {
        return refuse("Too many requests are waiting for their answers.", id);
      }
      client.requests += 1;
      // Not awaited: a request does not wait for the one before it. The engine makes its changes one at a time.
      act(socket, client, id, method, args)
        // An error of the engine's is for the user to read, such as "That project name is already in use."
        .catch((error) => refuse(error instanceof Error ? error.message : String(error), id))
        .finally(() => {
          client.requests -= 1;
        });
    },

    drain(socket) {
      const client = clients.get(socket);
      if (!client || socket.getBufferedAmount() > 0) return;
      client.behind = false;
      for (const opened of client.open.values()) opened.wake?.();
    },

    close(socket) {
      const client = clients.get(socket);
      if (!client) return;
      clients.delete(socket);
      if (client.greeted) log(`client left, ${connected()} now`);
      for (const opened of client.open.values()) void close(opened);
      client.open.clear();
    },
  };

  /**
   * The files of `/api/` that are not the WebSocket, for a signed-in request whose `Origin` is
   * checked: `POST /api/upload`, `POST /api/answer`, `POST /api/live`, `GET /api/live`,
   * `GET /api/attachment` and `GET /api/file`. The rest is 404.
   */
  async function files(request: Request, route: string): Promise<Response> {
    const query = new URL(request.url, "http://localhost").searchParams;
    const get = (name: string) => query.get(name) ?? undefined;
    await started.promise;
    try {
      if (route === "POST /api/upload") {
        const thread = id(get("thread"), "thread");
        const file = text(get("name"), "name", maxName);
        if (file === "") throw new Refused("The file has no name.");
        const bytes = await bodyOf(request, mostUpload);
        if (!bytes) return new Response(`${file} is over 20 MB.`, { status: 413 });
        return Response.json({ id: await engine.upload(thread, file, bytes) } satisfies Uploaded);
      }
      if (route === "POST /api/answer") {
        const bytes = await bodyOf(request, 64 * 1024);
        if (!bytes) return new Response("The answer is too long.", { status: 413 });
        const given = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown> | null;
        await (given?.permission === undefined ? reply(given) : decide(given));
        push.stillWaits(engine, String(given!.thread)).catch((error) => logError(`push: ${(error as Error).message}`));
        return new Response(null, { status: 204 });
      }
      if (route === "POST /api/live") {
        const bytes = await bodyOf(request, 64 * 1024);
        if (!bytes) return new Response("The token is too long.", { status: 413 });
        const args = fields(JSON.parse(new TextDecoder().decode(bytes)), ["token", "environment", "thread"]);
        push.takeLive({
          token: deviceToken(args.token),
          environment: apnsEnvironment(args.environment),
          thread: args.thread === undefined ? null : id(args.thread, "thread"),
        });
        return new Response(null, { status: 204 });
      }
      if (route === "GET /api/live") {
        const all = [...engine.threads(), ...engine.threads({ archived: true })];
        const active = all.filter(({ state }) => state === "working" || state === "waiting");
        return Response.json(active.map(({ id }) => id));
      }
      if (route === "GET /api/attachment") {
        const image = await engine.attachment(
          id(get("thread"), "thread"),
          entry(queryNumber(get("entry")), "entry"),
          integer(queryNumber(get("image")), "picture", maxAttachments - 1),
        );
        if (!image) return new Response("No such picture.", { status: 404 });
        // An entry never changes.
        return pictureAnswer(Buffer.from(image.data, "base64"), image.mimeType, "private, max-age=31536000, immutable");
      }
      if (route === "GET /api/file") {
        const { bytes, type } = engine.picture(id(get("thread"), "thread"), folder(get("path"), "path"));
        // A file can change: the browser asks again each time.
        return pictureAnswer(bytes, type, "no-cache");
      }
    } catch (error) {
      // What the client sent, or what the engine refuses: no such thread, a file it does not take, a picture it does
      // not show.
      const status = error instanceof Refused || request.method === "POST" ? 400 : 404;
      // Without the error's words, which may repeat what was sent.
      if (request.method === "POST") logRefused(route, "400");
      return new Response(error instanceof Error ? error.message : String(error), { status });
    }
    return new Response("Not found", { status: 404 });
  }

  return {
    websocket,
    files,
    /** Settled once the transport has its engine. */
    ready: started.promise,
    /**
     * Gives the transport the engine, has every client get the lists again whenever they change, and has push follow
     * the threads, which it tells which ones a visible page shows.
     */
    start(opened: Engine) {
      engine = opened;
      push.follow(engine, (thread) => {
        for (const client of clients.values()) if (client.visible && client.shows === thread) return true;
        return false;
      });
      // A Changes tab of the folder asks for its changes again.
      engine.subscribeFolders((folder) => {
        const message = JSON.stringify({ type: "changed", folder } satisfies HostMessage);
        for (const [socket, client] of clients) if (client.greeted) send(socket, client, message);
      });
      engine.subscribe(() => {
        let message: string | undefined;
        for (const [socket, client] of clients) {
          if (client.greeted) send(socket, client, (message ??= lists()));
        }
      });
      // A key, a sign-in or a choice of Settings: every client gets the models and Settings again. A thread keeps its
      // model, and a reply that is being written is finished with it.
      providers.subscribe(() => {
        let messages: [string, string] | undefined;
        for (const [socket, client] of clients) {
          if (!client.greeted) continue;
          messages ??= settings();
          for (const message of messages) send(socket, client, message);
        }
      });
      started.resolve();
    },
  };
}
