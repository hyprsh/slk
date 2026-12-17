// The agent engine, and the projects and threads kept with it. This is the one module that imports pi-durable, pi-ai
// and chord: the rest of the host uses the API and the types below.
//
// Everything is in one SQLite file, <home>/slk.db. pi-durable keeps a conversation there for every thread. slk keeps
// its own state there too, in one document of pi-durable's (the index): the projects, and a row for every thread.
// The engine reads the index once, at start, and answers from its own copy of it.
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { encoder, type Op, type WireOp } from "@earendil-works/chord/delta";
import {
  type AssistantMessage,
  contentText,
  type ImageContent,
  isContextOverflow,
  type TextContent,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  type ConversationId,
  type ConversationView,
  type Cursor,
  configure,
  createRegistry,
  defineDoc,
  defineEntry,
  defineExtension,
  defineSignal,
  defineTool,
  type EntryId,
  type EntryRecord,
  Harness,
  type HookApi,
  hook,
  InboxDoc,
  type JsonObject,
  LiveDoc,
  type Page,
  type SetTimer,
  type SignalState,
  type SignalToken,
  type SubmissionId,
  section,
  type TaskId,
  type ToolExecutionApi,
  type ToolHookCall,
  type ToolHooks,
  ToolTask,
  type Tx,
  type Wrap,
  wrapTool,
} from "@earendil-works/pi-durable";
import { err, FileError, ok } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
  createBashTool,
  createCodingTools,
  createEditTool,
  createReadTool,
  createWriteTool,
  imageLimits,
} from "@earendil-works/pi-durable/tools";
import { dependencies } from "../package.json";
import type {
  Attachment,
  Decision,
  EditDetails,
  Effort,
  Failure,
  FailureKind,
  FileChange,
  FileDiff,
  FileList,
  FolderChanges,
  Issue,
  Model,
  Named,
  NewWorktree,
  PermissionAsk,
  PermissionDecision,
  PermissionTool,
  Project,
  Prompt,
  QuestionAnswer,
  QuestionAsk,
  QuestionOption,
  Resumed,
  ReadDetails,
  Reviewed,
  Ticked,
  Stopped,
  Thread,
  ThreadState,
  WaitsFor,
} from "./contract.ts";
import { type Step, stepsOf } from "./calls.ts";
import { changeOf } from "./change.ts";
import { branchOf, counted, fileOf, folderChanges, folderFile, type OwnChange, writeDetails } from "./changes.ts";
import { callKey, envPath, isDataFile, realTarget, toolPath, within } from "./gate.ts";
import { workerImages } from "./images.ts";
import { issuesIn, issuesOf } from "./issues.ts";
import { logError } from "./log.ts";
import { filesIn, picture } from "./pictures.ts";
import type { Providers } from "./providers.ts";
import { redact, redactJson } from "./redact.ts";
import {
  commandBody,
  commandsOf,
  fileReference,
  filesOf,
  invalidateFiles,
  mostReferenced,
  referencesOf,
  skillSection,
  skillsOf,
  skillText,
} from "./references.ts";
import { createUploads, mostAttached } from "./uploads.ts";
import { watchFolder, watchOf } from "./watch.ts";
import { makeWorktree, newWorktree } from "./worktrees.ts";
import { type WebKind, webMessage, webPrompt, withWebTools } from "./web.ts";

export type EngineOptions = {
  /** The data folder. The database is the file slk.db in it. */
  home: string;
  /**
   * The providers with their models and credentials, which Settings change while the host runs (host/providers.ts),
   * and the model that writes a thread's title after its first reply. Without one, the thread's own model does.
   */
  providers: Providers;
  /** How long a command may run, in seconds. Without it, 2 minutes, and up to 10 for a call that asks for more. */
  commandLimits?: CommandLimits;
  /**
   * How long the first retry of a model's request waits, in milliseconds, which doubles for each one after it. Without
   * it, pi-durable's 2 seconds. For the tests, which would otherwise wait 14 seconds for a request that keeps failing.
   */
  retryDelayMs?: number;
  /** For the tests: how long the image worker waits before it prepares a picture (SLK_TEST_IMAGE_DELAY_MS). */
  imageDelayMs?: number;
};

/** A thread, or a project for its thread that is not started yet: one of the two. */
export type Scope = { thread: string | null; project: string | null };

/** How long a command may run, in seconds: `usual` when its call says nothing, and what a call may ask for at `most`. */
type CommandLimits = { usual: number; most: number };

/** A thread's transcript as pi-durable shows it: a window of its newest entries and the documents of its conversation. */
type ThreadView = ConversationView;

/**
 * A new view of a thread, and chord's operations that turn the view before into it, in chord's compact wire form: a
 * `decoder` of chord's turns them back, one decoder for all the changes of a watch, in order.
 */
export type ThreadChange = { view: ThreadView; ops: readonly WireOp[] };

export type ThreadWatch = {
  /** The view when the watch began. */
  view: ThreadView;
  /**
   * Has `listener` get every change since `view`, one call at a time and never before `start` returns: the changes
   * made while it runs arrive together in the next call, folded. So a listener that waits for a slow reader holds
   * nothing back but its own next call.
   */
  start(listener: (change: ThreadChange) => void | Promise<void>): void;
  stop(): Promise<void>;
};

/** A page of a thread's entries, with `next` when there are more. */
type ThreadEntries = Page<EntryRecord, Cursor>;

/** A call that runs: its tool, and the arguments it runs with. */
export type Doing = { name: string; args: Arguments };

/** An answer to a question: the place of one of its options, from 0, or the user's own words. */
type GivenAnswer = { option: number | null; text: string | null };

export type Engine = {
  /** Every project, the deleted ones too, by name. */
  projects(): Project[];
  /** Refuses a name or a folder that another project has, with the design's messages. */
  createProject(input: { name: string; folder: string }): Promise<Project>;
  /**
   * Renames a project, changes its folder, sets "Allow all", or takes commands out of those that run without asking
   * (`disallow`). A new folder is the folder of the threads created after; the other two hold for every thread of the
   * project from the next call on.
   */
  updateProject(
    id: string,
    change: { name?: string; folder?: string; allowAll?: boolean; disallow?: readonly string[] },
  ): Promise<Project>;
  /** Archives the project's threads and frees its name and its folder. Nothing leaves the database. */
  deleteProject(id: string): Promise<void>;
  /**
   * The threads of all projects or of one, pinned first, then by last activity. Without `archived`, those that are
   * not archived; with it, the archive.
   */
  threads(filter?: { project?: string; archived?: boolean }): Thread[];
  /**
   * With `worktree`, the first prompt, it works in a worktree of its own (host/worktrees.ts). Under a `key` that one was
   * asked for before, it is that one.
   */
  createThread(
    input: { project: string; model: Model; effort: Effort },
    worktree?: string,
    key?: string,
  ): Promise<Thread>;
  /** The worktree that a thread of the project would get for a prompt, or nothing. */
  worktree(project: string, prompt: string): Promise<NewWorktree | null>;
  /** The open issues of a project's repository on GitHub (host/issues.ts). */
  issues(project: string): Promise<Issue[]>;
  /**
   * Renames a thread, pins or unpins it, archives or restores it, marks it read or unread, or changes the model and
   * the effort that its next request asks with: a reply that is being written is finished with the ones it began with.
   */
  updateThread(
    id: string,
    change: { title?: string; pinned?: boolean; archived?: boolean; unread?: boolean; model?: Model; effort?: Effort },
  ): Promise<Thread>;
  /**
   * Sends a prompt, and returns once it is stored. While the thread works, the prompt is a follow-up: it waits in the
   * thread's queue, the document `pi.inbox` of its view, and is answered after the reply, one follow-up at a time.
   * A prompt with a `key` that the thread has already taken one under changes nothing.
   */
  send(thread: string, prompt: string, attachments?: readonly string[], key?: string): Promise<void>;
  /** Whether the thread has taken a prompt under `key`. */
  sent(thread: string, key: string): Promise<boolean>;
  /**
   * Replaces the text of a follow-up that still waits in the queue. `followUp` is its id there. What it was sent with
   * stays, and `attachments` are added.
   */
  editFollowUp(thread: string, followUp: number, prompt: string, attachments?: readonly string[]): Promise<void>;
  /**
   * Takes a file for a prompt of the thread: a picture, fitted to the limits of the thread's
   * model, or a text. Returns the id that `send` and `editFollowUp` name it by, for 10 minutes.
   */
  upload(thread: string, name: string, bytes: Uint8Array): Promise<string>;
  /** The `image`th picture, from 0, that the prompt of the entry `entry` of the thread was sent with. */
  attachment(thread: string, entry: number, image: number): Promise<ImageContent | undefined>;
  /** A picture of the thread's folder that a reply shows, by its path there (host/pictures.ts). */
  picture(thread: string, path: string): { bytes: Uint8Array; type: string };
  /** Takes a follow-up out of the queue. */
  removeFollowUp(thread: string, followUp: number): Promise<void>;
  /**
   * Hands the queued follow-ups to the work that is under way: they join it together after its current round of
   * tools, and are answered together after a reply that calls no tool.
   */
  sendFollowUps(thread: string): Promise<void>;
  /**
   * Stops the thread's work, and returns once it has ended. What there is of the reply stays, and so does the queue.
   * A call that waits for a permission ends with the work, and never runs. The reply keeps when it was stopped.
   */
  stop(thread: string): Promise<void>;
  /**
   * Goes on with the reply that was stopped, without a prompt: the model is asked again with the thread as it is, and
   * answers the prompt or the results of the calls that the stop left. The follow-ups wait until that reply has ended.
   * Refused unless the thread's last reply was stopped and nothing runs.
   */
  resume(thread: string): Promise<void>;
  /**
   * Answers a permission that waits in the thread: `permission` is the id of the entry that asks. `always` also adds
   * the command to those the thread's project runs without asking. Refused when no such permission waits in the
   * thread, and nothing is changed then.
   */
  decide(thread: string, permission: number, decision: Decision): Promise<void>;
  /**
   * Answers a question that waits in the thread: `question` is the id of the entry that asks. The answer is the place
   * of one of its options, from 0, or the user's own words. Refused when no such question waits in the thread, and
   * for an option it does not have, and nothing is changed then.
   */
  answer(thread: string, question: number, answer: GivenAnswer): Promise<void>;
  /**
   * Goes on with another answer to a question that was answered, in a new thread from that question, in the same
   * folder. Stops the old one when it works.
   */
  changeAnswer(thread: string, question: number, answer: GivenAnswer): Promise<Thread>;
  /**
   * Watches a thread's transcript: its view now, and after `start` every change of it. The view is a window of the
   * newest entries. With `from`, the id of an entry, it begins at that entry when the window holds all that follow:
   * what a reader missed who has the entries before it.
   */
  watch(thread: string, options?: { from?: number }): Promise<ThreadWatch>;
  /** The entries of a thread with ids from `minEntryId` to `maxEntryId`, at most `limit` of them, in `order`. */
  entries(
    thread: string,
    query: { minEntryId?: number; maxEntryId?: number; order: "ascending" | "descending" },
    limit: number,
  ): Promise<ThreadEntries>;
  /**
   * For completion: the files of a thread's folder, or of a project's for a thread not started yet, whose path holds
   * `query`.
   */
  files(scope: Scope, query: string): Promise<FileList>;
  /** For completion: the user's commands, and the skills of a thread's folder or of a project's. */
  commands(scope: Scope): { commands: Named[]; skills: Named[] };
  /**
   * The changes of a thread's folder: in a repository of git's, what it holds that its last commit does not;
   * in none, the thread's own writes and edits of its files.
   */
  changes(thread: string): Promise<FolderChanges>;
  /** One file of what `changes` lists, with its diff. Refused for a file it does not list. */
  changesFile(thread: string, path: string): Promise<FileDiff>;
  /** The branch of a thread's folder, or nothing. */
  branch(thread: string): Promise<string | null>;
  /**
   * Marks the file `path` of a thread reviewed, or no longer, at the change whose result is the entry `change`: the
   * entry `slk.reviewed`. Refused unless that entry is the result of a write or an edit of that file in the thread that
   * did not fail.
   */
  review(thread: string, path: string, change: number, reviewed: boolean): Promise<void>;
  /**
   * Ticks the box `box` of the reply to the prompt entry `reply`, or unticks it: the entry `slk.ticked`, which the model
   * does not get. Refused unless that entry is a prompt of the thread whose reply is not being written.
   */
  tick(thread: string, reply: number, box: number, ticked: boolean): Promise<void>;
  /** Which of `paths` are files of the thread's folder (host/pictures.ts). */
  paths(thread: string, paths: readonly string[]): string[];
  /**
   * Calls `listener` with a thread's folder after a write, an edit or a command of the thread has ended, however it
   * ended. Returns what ends that.
   */
  subscribeFolders(listener: (folder: string) => void): () => void;
  /**
   * Calls `listener` after the projects or the rows of the threads changed. Returns what ends that. A change that a
   * call of this API made is told before the call's promise is settled for its caller.
   */
  subscribe(listener: () => void): () => void;
  /** The newest permission that waits in a thread, by the id of the entry that asks. */
  asked(thread: string): number | undefined;
  /** What a thread that works is doing: the first of its calls that run, or nothing between calls. */
  doing(thread: string): Doing | undefined;
  /** The step that is under way by the plan of the reply a thread works on. After a stop or a restart, by the next plan. */
  step(thread: string): string | undefined;
  /** Calls `listener` after every change of what a thread is doing. Returns what ends that. */
  subscribeDoing(listener: () => void): () => void;
  /** Stops the work, which goes on at the next start, and closes the database. */
  close(): Promise<void>;
};

/** A project as the engine holds it: all but whether its folder is missing, which is looked up when asked. */
class ProjectRow {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly folder: string,
    readonly deleted: boolean,
    readonly allowed: readonly string[],
    readonly allowAll: boolean,
  ) {}
}

/**
 * A permission or a question that waits: the tool call's task, which sleeps until it is answered, the key it sleeps
 * on, which for a permission is of the tool and the arguments that were shown (host/gate.ts), and the entry that asks,
 * whose id names the permission or the question.
 */
type Waiting = { kind: "permission" | "question"; task: number; key: string; entry: number; declined: boolean };

/**
 * A thread as the engine holds it: its row, its prompts that are not answered yet, as pi-durable's submissions, and
 * the permissions that wait in it.
 */
class ThreadRow {
  constructor(
    readonly id: string,
    readonly project: string,
    readonly folder: string,
    public title: string,
    public provider: string,
    public model: string,
    public effort: Effort,
    public state: ThreadState,
    public activity: number,
    public lastLine: string,
    public unread: boolean,
    public pinned: boolean,
    public archived: boolean,
    public pending: number[],
    public waiting: Waiting[],
    public failure: Failure | null,
  ) {}

  /** Not among the arguments: the compiler keeps 16 of them in the fast path. */
  issues: number[] = [];

  copy() {
    const copy = new ThreadRow(
      this.id,
      this.project,
      this.folder,
      this.title,
      this.provider,
      this.model,
      this.effort,
      this.state,
      this.activity,
      this.lastLine,
      this.unread,
      this.pinned,
      this.archived,
      this.pending,
      this.waiting,
      this.failure,
    );
    copy.issues = this.issues;
    return copy;
  }
}

/**
 * slk's own state as the database holds it, in one document of pi-durable's: what a start reads. The engine writes
 * every change of a row to it in the commit that the change belongs to, and answers from its own copy.
 */
type Index = {
  projects: Record<string, Omit<Project, "folderMissing">>;
  /** The id of the newest project. */
  lastProject: number;
  /**
   * By thread id, which is the id of the thread's conversation: the row, the prompts that are not answered yet, and
   * the permissions that wait.
   */
  threads: Record<string, Thread & { pending: number[]; waiting: Waiting[] }>;
};

/**
 * The entries a permission leaves in its thread, which the model does not get: what was asked, when the call began
 * to wait, and how the user decided. They are the thread's record of it, and what a client draws the card from.
 */
const PermissionEntry = defineEntry<PermissionAsk>("slk.permission");
const DecisionEntry = defineEntry<PermissionDecision>("slk.decision");
/**
 * The entries a stop leaves after what there was of the reply, and Resume before what follows, which the model does
 * not get either: when the user stopped it and resumed it. How long a reply ran is without the time between.
 */
const StoppedEntry = defineEntry<Stopped>("slk.stopped");
/** A file of the thread marked reviewed, or no longer. */
const ReviewedEntry = defineEntry<Reviewed>("slk.reviewed");
/** A box of a reply's task list ticked, or no longer. */
const TickedEntry = defineEntry<Ticked>("slk.ticked");
/** The results of tool calls: pi-durable's entry. */
const ToolResultEntry = defineEntry<JsonObject>("pi.tool-result");
const ResumedEntry = defineEntry<Resumed>("slk.resumed");

/** The entries a question leaves in its thread, which the model does not get either: what was asked, and the answer. */
const QuestionEntry = defineEntry<QuestionAsk>("slk.question");
/**
 * A prompt that names a command, a skill, a file or a thread, which the model gets more of than the user typed: the
 * entry holds what was typed, and its model message what the model got.
 */
const PromptEntry = defineEntry<Prompt>("slk.prompt");

/**
 * What the model gets of a prompt, and the entry it is placed as: `slk.prompt`, with the text as it was typed, when the
 * model gets more (`got`), or when it is sent with attachments, whose files follow its text and whose
 * pictures follow those. Otherwise the text alone, as pi-durable's `pi.user`.
 */
function promptInput(
  text: string,
  got: string | undefined,
  attached: readonly { part: ImageContent | TextContent; shown: Attachment }[],
): {
  content: string | (ImageContent | TextContent)[];
  entry: { kind: string; data: Prompt & JsonObject } | undefined;
} {
  if (attached.length === 0) {
    return { content: got ?? text, entry: got === undefined ? undefined : { kind: PromptEntry.kind, data: { text } } };
  }
  const files = attached.filter((one) => one.shown.kind === "file");
  const sorted = [...files, ...attached.filter((one) => one.shown.kind === "image")];
  return {
    content: [{ type: "text" as const, text: got ?? text }, ...sorted.map((one) => one.part)],
    entry: { kind: PromptEntry.kind, data: { text, attachments: sorted.map((one) => one.shown) } },
  };
}

/**
 * The most bytes of entries in a view or a page of them, as JSON (#49): more than a screen shows, and quick to load on
 * a phone. One entry that is larger is sent alone.
 */
const mostEntryBytes = 1_000_000;
/** How many of the entries, from the first, fit into one message: at least one. */
function fitting(entries: readonly unknown[]): number {
  let size = 0;
  for (const [index, entry] of entries.entries()) {
    size += Buffer.byteLength(JSON.stringify(entry));
    if (size > mostEntryBytes && index > 0) return index;
  }
  return entries.length;
}

type Block = { type: string; text?: string };
/** An entry's message with another content. */
const withContent = (entry: Record<string, unknown>, change: object) => ({
  ...entry,
  model: [{ ...(entry.model as object[])[0], ...change }],
});
/**
 * An entry without what no client shows: the text of a file that was read, of which the number of lines is shown
 * (`ReadDetails`), the files a prompt was sent with, which are named, and what the model thought.
 */
function leanEntry(entry: Record<string, unknown>): Record<string, unknown> {
  const message = (entry.model as [{ content: unknown; toolName?: string; isError?: boolean }] | undefined)?.[0];
  if (!message || !Array.isArray(message.content)) return entry;
  const content = message.content as Block[];
  if (entry.kind === "pi.tool-result") {
    if (message.toolName !== "read" || message.isError || content.some((block) => block.type !== "text")) return entry;
    // The engine writes its notes for the model as a last text, which is not the file's.
    const noted = (entry.data as { diagnostics: unknown[] }).diagnostics.length > 0;
    const text = content
      .slice(0, noted ? -1 : undefined)
      .map((block) => block.text)
      .join("");
    const lines = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    const left = content.map((block, index) =>
      noted && index === content.length - 1 ? block : { type: "text", text: "" },
    );
    return withContent(entry, { content: left, details: { lines } satisfies ReadDetails });
  }
  if (entry.kind === PromptEntry.kind) return withContent(entry, { content: leanPrompt(content) });
  if (entry.kind === "pi.assistant" && content.some((block) => block.type === "thinking")) {
    return withContent(entry, { content: content.filter((block) => block.type !== "thinking") });
  }
  return entry;
}
/** What the model gets of a prompt (`promptInput`), without the text of the files that follow the first block. */
const leanPrompt = (content: readonly Block[]) =>
  content.map((block, index) => (index > 0 && block.type === "text" ? { type: "text", text: "" } : block));

/**
 * A value of a thread's view as it goes to the clients: every entry lean (`leanEntry`), and every picture's data left
 * out, which would be megabytes of base64 each time (#49). A client loads the pictures it shows by their own address
 * (`/api/attachment`).
 */
function onWire(value: unknown): unknown {
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const next = onWire(item);
      if (next !== item) {
        copy ??= value.slice();
        copy[i] = next;
      }
    }
    return copy ?? value;
  }
  if (typeof value !== "object" || value === null) return value;
  let object = value as Record<string, unknown>;
  if (object.type === "image" && typeof object.data === "string") {
    return object.data === "" ? object : { ...object, data: "" };
  }
  if (Array.isArray(object.model)) object = leanEntry(object);
  // A follow-up in the queue, whose content is the one of the entry it will be.
  else if (
    (object.entry as { kind?: unknown } | undefined)?.kind === PromptEntry.kind &&
    Array.isArray(object.content)
  ) {
    object = { ...object, content: leanPrompt(object.content as Block[]) };
  }
  let copy: Record<string, unknown> | undefined;
  for (const key in object) {
    if (!Object.hasOwn(object, key)) continue;
    const field = object[key];
    const next = onWire(field);
    if (next !== field) {
      copy ??= { ...object };
      copy[key] = next;
    }
  }
  return copy ?? object;
}
/** The same of chord's operations: of every value they put into the view. */
function opsOnWire(ops: readonly Op[]): readonly Op[] {
  let copy: Op[] | undefined;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    let next: Op = op;
    if (op[0] === "r") {
      const value = onWire(op[1]);
      if (value !== op[1]) next = ["r", value] as Op;
    } else if (op[0] === "s") {
      const value = onWire(op[2]);
      if (value !== op[2]) next = ["s", op[1], value] as Op;
    } else if (op[0] === "p") {
      const items = onWire(op[4]);
      if (items !== op[4]) next = ["p", op[1], op[2], op[3], items] as Op;
    }
    if (next !== op) {
      copy ??= ops.slice();
      copy[i] = next;
    }
  }
  return copy ?? ops;
}
const AnswerEntry = defineEntry<QuestionAnswer>("slk.answer");

/** The answer to a question, which wakes the call that asks it: an option by its place, or the user's own words. */
const Answered = defineSignal({
  name: "slk.answer",
  version: 1,
  schema: {
    type: "object",
    properties: { option: { type: ["integer", "null"] }, text: { type: ["string", "null"] } },
    required: ["option", "text"],
    additionalProperties: false,
  },
}) as unknown as SignalToken<{ option: number | null; text: string | null }>;

/** The answer to a permission, which wakes the call that waits for it. */
const Answer = defineSignal({
  name: "slk.permission",
  version: 1,
  schema: {
    type: "object",
    properties: { decision: { enum: ["once", "always", "decline"] } },
    required: ["decision"],
    additionalProperties: false,
  },
}) as unknown as SignalToken<{ decision: Decision }>;

const Index = defineDoc<Index>({
  kind: "slk.index",
  version: 1,
  scope: "session",
  initial: () => ({ projects: {}, lastProject: 0, threads: {} }),
  // Changes are stored as operations. A full copy after every 64 bounds what a start replays.
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});

/** The pinned pi-durable: the version that writes the database. */
const engineVersion = dependencies["@earendil-works/pi-durable"];

/**
 * Creates the database file for its owner alone, and records in it the pi-durable version that writes it. Before a
 * newer version than the recorded one opens the file, the file is copied to slk.db.before-upgrade, in place of an
 * older copy: the storage format can change without notice. An older version does not open the file at all.
 */
function prepareDatabase(file: string) {
  // With node:fs and a mode, because SQLite creates a file that others can read. It gives -wal and -shm the file's mode.
  closeSync(openSync(file, "a", 0o600));
  const database = new DatabaseSync(file);
  try {
    database.exec(
      "CREATE TABLE IF NOT EXISTS slk_engine (one INTEGER PRIMARY KEY CHECK (one = 1), version TEXT NOT NULL) STRICT",
    );
    const wrote = database.prepare("SELECT version FROM slk_engine").get()?.version;
    if (wrote === engineVersion) return;
    if (typeof wrote === "string") {
      // Going back would replace the copy that going back needs, and this version may not know the newer format.
      if (Bun.semver.order(wrote, engineVersion) > 0) {
        throw new Error(
          `${file} was written by pi-durable ${wrote}, and this slk has ${engineVersion}. ` +
            "Start the newer slk, or put slk.db.before-upgrade in its place.",
        );
      }
      // After a crash, the newest commits are in the -wal file. This moves them into the file that is copied.
      const { busy } = database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
      if (busy !== 0) throw new Error(`${file} is open in another process`);
      // Whole before it has the name: a copy that a crash cut short never replaces a good one.
      const copy = `${file}.before-upgrade`;
      copyFileSync(file, `${copy}.tmp`);
      chmodSync(`${copy}.tmp`, 0o600);
      const descriptor = openSync(`${copy}.tmp`, "r+");
      fsyncSync(descriptor);
      closeSync(descriptor);
      renameSync(`${copy}.tmp`, copy);
      // The new name is in the folder, which is stored on its own.
      const folder = openSync(dirname(file), "r");
      fsyncSync(folder);
      closeSync(folder);
    }
    // Before pi-durable changes anything: a start that fails after this finds the new version and keeps the copy.
    database.prepare("INSERT OR REPLACE INTO slk_engine (one, version) VALUES (1, ?)").run(engineVersion);
  } finally {
    database.close();
  }
}

/** setTimeout, but a delay of zero runs at the next turn of the event loop: Bun's setTimeout(0) takes 1 ms. */
const setTimer: SetTimer = (callback, delayMs, { background }) => {
  if (delayMs <= 0 && !background) {
    const immediate = setImmediate(callback);
    return () => clearImmediate(immediate);
  }
  const timeout = setTimeout(callback, delayMs);
  if (background) timeout.unref();
  return () => clearTimeout(timeout);
};

const readIfPresent = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
/** Whether there is a folder at `path`. Not when a part of the path is a file, which `statSync` throws for. */
function isFolder(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

/**
 * slk's own prompt: how a reply reads well in the client, which upgrades plain Markdown, and the skill
 * for long write-ups. Under 500 tokens, which test/tools.test.ts checks.
 */
const style = `slk shows your replies as Markdown. Write for it:
- Lead with the answer, in short paragraphs; headings only in long replies.
- Use a table to compare, a task list (- [ ]) for what the user has to do, footnotes for sources ([^1], and [^1]: the source at the end), a blockquote for a quotation.
- Name a file by its path from the project's folder, plain or in backticks, and a thread as @thread:<id>, not as links: slk links them.
- Show a picture of the project's folder as ![what it shows](path); several in a row become a gallery.
- No HTML: it shows as text.
- Before a long write-up, such as a report or documentation, load the skill house-style.`;

/**
 * The instructions of every request of a thread: slk's lines on style, then AGENTS.md of the data folder, then AGENTS.md
 * of the thread's folder, so that what the files say comes after slk's, then the list of skills (host/references.ts).
 * They are read for each request, so an edit applies to the next prompt. Without tags: the model gets the files' text.
 */
const instructions = (home: string) =>
  defineExtension({
    name: "slk",
    sections: [
      section("slk", () => style, { tag: false }),
      section("AGENTS.md", () => readIfPresent(join(home, "AGENTS.md")), { tag: false }),
      section("AGENTS.md of the project", ({ agent }) => agent.cwd && readIfPresent(join(agent.cwd, "AGENTS.md")), {
        tag: false,
      }),
      section("Skills", ({ agent }) => agent.cwd && skillSection(skillsOf(agent.cwd, home)), { tag: false }),
    ],
  });

/**
 * What lets a call of a tool through or holds it, twice: `before` when pi-durable is about to run the
 * call, where it may wait for the user, and `run` when the tool begins, with the arguments it runs with, where a call
 * that is not allowed fails. `run` also tells the call's environment which file outside the thread's folder the call
 * may reach.
 */
type Arguments = Readonly<Record<string, unknown>>;
type Gate = {
  before: ToolHooks["beforeTool"];
  /** When a call has ended, whatever it came to. */
  ended(api: HookApi): void;
  run(
    tool: PermissionTool,
    args: Arguments,
    api: ToolExecutionApi,
    context: Parameters<ToolHooks["beforeTool"]>[2],
  ): Promise<void>;
};

/**
 * The agent's tools: pi-durable's `read`, `write`, `edit` and `bash`, which work in the thread's folder. `read`
 * returns an image, which the worker thread has fitted to the model's limits (host/images.ts). Each asks the gate
 * before it does anything.
 *
 * `bash` is pi-durable's with a time limit, and with a `description` that the model has to give: what the
 * command does and why, which the permission's card shows beside the command (no extra model call for a label).
 * pi-durable runs a command in a process group of its own, without an input, and kills the whole group when the time
 * is up and when the thread is stopped. It keeps the end of the output for the model, 2,000 lines or 50 KB, says in
 * the result when there was more, and where the whole of it is. `read` alone runs again after a crash.
 *
 * The descriptions of all four are slk's, and the parameters of `bash` and `edit`: each of pi-durable's rules once, for
 * the prompt's budget.
 *
 * `ask_user` is slk's own (`askUser`), and touches nothing. So are `plan`, and `skill` (`loadSkill`), which reads a
 * listed skill's `SKILL.md` and nothing else.
 */
const tools = (
  { usual, most }: CommandLimits,
  gate: Gate,
  asked: Asked,
  planned: Planned,
  home: string,
  touched: (folder: string) => void,
) =>
  defineExtension({
    name: "slk.tools",
    tools: [askUser(asked), plan(planned), loadSkill(home), web("search"), web("fetch")],
    wraps: [
      wrapTool(createBashTool(), (bash) => ({
        ...bash,
        description: `Run a bash command in the current working directory. Returns stdout and stderr together, cut to the last 2000 lines or 50KB; if cut, the full output is in a temp file. The command gets no input. Background processes it leaves are killed when it ends. The user may be asked to allow the command first.`,
        parameters: {
          type: "object",
          properties: {
            command: { type: "string" },
            description: {
              type: "string",
              description: "What the command does and why, in one short sentence for the user",
            },
            timeout: { type: "number", description: `Seconds until it is killed (default ${usual}, at most ${most})` },
          },
          required: ["command", "description"],
        } as unknown as typeof bash.parameters,
        // A model that leaves the description out is not asked again for it: the card then shows the command alone.
        prepareArguments: (args) =>
          (typeof args === "object" && args !== null && !("description" in args)
            ? { ...args, description: "" }
            : args) as ReturnType<NonNullable<typeof bash.prepareArguments>>,
        execute: async (args, api, context) => {
          try {
            await gate.run("bash", args, api, context);
            return await bash.execute({ ...args, timeout: Math.min(args.timeout ?? usual, most) }, api, context);
          } finally {
            touched(threadEnv(api).cwd);
          }
        },
      })) as unknown as Wrap,
      // A read changes nothing, so a read that a killed host was doing runs again at the next start. The others
      // are pi-durable's default, which runs nothing again: the model is told that the call was interrupted.
      wrapTool(createReadTool(), (read) => ({
        ...read,
        description:
          "Read a text file or an image (jpg, png, gif, webp, bmp). Text is cut at 2000 lines or 50KB, whichever comes first: to get the rest, continue with offset.",
        replay: "safe",
        execute: async (args, api, context) => {
          await gate.run("read", args, api, context);
          return read.execute(args, api, context);
        },
      })) as unknown as Wrap,
      // A write and an edit say in their result which file they changed and how many lines: an edit counts the
      // patch pi-durable gives, and a write what its environment found in the file as it wrote it.
      wrapTool(createWriteTool(), (write) => ({
        ...write,
        description: "Write a file: creates it and its parent directories, or overwrites it.",
        execute: async (args, api, context) => {
          const env = threadEnv(api);
          try {
            await gate.run("write", args, api, context);
            env.keeps = true;
            const result = await write.execute(args, api, context);
            // A write does not wait for the outside world (a park): it has a result.
            if (result.kind !== undefined) return result;
            const change = env.wrote ?? {
              exists: false,
              size: 0,
              patch: "",
              hidden: "",
              problem: "Nothing was written.",
            };
            const details: JsonObject = writeDetails(fileOf(env.cwd, args.path), change, args.content);
            return { ...result, details };
          } finally {
            touched(env.cwd);
          }
        },
      })) as unknown as Wrap,
      wrapTool(createEditTool(), (edit) => ({
        ...edit,
        description:
          "Replace exact text in a file. Every oldText is matched against the original file, not incrementally: it must occur exactly once there, and edits must not overlap. Merge changes to the same or nearby lines into one edit, but do not include large unchanged regions to connect distant changes.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Path to the file to edit (relative or absolute)" },
            edits: {
              type: "array",
              items: {
                type: "object",
                properties: { oldText: { type: "string" }, newText: { type: "string" } },
                required: ["oldText", "newText"],
              },
            },
          },
          required: ["path", "edits"],
        } as unknown as typeof edit.parameters,
        execute: async (args, api, context) => {
          const env = threadEnv(api);
          try {
            await gate.run("edit", args, api, context);
            const result = await edit.execute(args, api, context);
            if (result.kind !== undefined) return result;
            const { added, removed } = counted(result.details?.patch ?? "");
            const details: EditDetails = { ...result.details!, file: fileOf(env.cwd, args.path), added, removed };
            return { ...result, details };
          } finally {
            touched(env.cwd);
          }
        },
      })) as unknown as Wrap,
    ],
    hooks: [
      hook(ToolTask, {
        beforeTool: gate.before,
        // A question that the stop ended was not answered, which is what the model is told in place of the abort. One
        // that was answered just before the stop tells its answer.
        async afterTool(call, result, api, context) {
          gate.ended(api);
          if (call.name !== "ask_user" || !result.diagnostics?.some((one) => one.code === "aborted")) return undefined;
          const state = await api.readSignal(Answered, "answer", context);
          const given = call.arguments as { options?: { title?: string; description?: string }[] };
          const text = state?.kind === "value" ? told(optionsOf(given.options ?? []), state.value) : notAnswered;
          return { output: [{ type: "text", text }], isError: state?.kind !== "value" };
        },
      }),
    ],
  });

/** The environment of a call of a thread's: every call has one (`env` of the harness). */
function threadEnv(api: ToolExecutionApi): ThreadEnv {
  if (!(api.env instanceof ThreadEnv)) throw new Error("This call has no environment of a thread.");
  return api.env;
}

/** Has a call of `ask_user` wait for its answer: the engine's, which notes the question in its thread. */
type Context = Parameters<ToolHooks["beforeTool"]>[2];
type Asked = (api: ToolExecutionApi, question: string, options: QuestionOption[], context: Context) => Promise<void>;

/** The options of a call of `ask_user`, as its card shows them: trimmed, and an empty description where it has none. */
const optionsOf = (given: readonly { title?: string; description?: string }[]): QuestionOption[] =>
  given.map((option) => ({
    title: String(option.title ?? "").trim(),
    description: String(option.description ?? "").trim(),
  }));

/** What the model is told of the answer: the chosen option's title and description, or the user's own words. */
function told(options: readonly QuestionOption[], { option, text }: GivenAnswer) {
  const chosen = option === null ? undefined : options[option];
  return chosen
    ? `The user chose: ${chosen.title}${chosen.description === "" ? "" : `\n${chosen.description}`}`
    : `The user answered in their own words:\n${text ?? ""}`;
}

/** What the model is told of an answer that was changed, after the result of the call, which still has the first one. */
const toldAnew = ({ question, options }: QuestionAsk, answer: GivenAnswer) =>
  `The user changed their answer to "${question}". ${told(options, answer)}

Go on from here with this answer, not the earlier one. What was done after the earlier answer is not in this conversation, but the files it changed are as it left them: look at them before you rely on them.`;

/** Refuses an answer that the question cannot have. */
function checkAnswer(options: readonly QuestionOption[], { option, text }: GivenAnswer) {
  if ((option === null) === (text === null)) throw new Error("An answer is an option or a text.");
  if (text?.trim() === "") throw new Error("Enter an answer.");
  if (option !== null && option >= options.length) throw new Error("This question has no such option.");
}

/** What the model is told of a question that the user did not answer, because the reply was stopped. */
const notAnswered = "The user did not answer: the reply was stopped before an answer was given.";

/**
 * `ask_user`: a question with options, which waits for the user's answer as a permission does, and is answered
 * on a card in the thread: with an option, or with the user's own words, typed into the composer. The call notes the
 * question in its thread and parks in pi-durable on a signal: it holds nothing of the process, and a restart runs none
 * of its code while it waits. The answer is delivered in the commit that records it, and the call runs again to give
 * it to the model. Replay-safe: a call that a killed host cut off before it parked asks again, and finds its question.
 */
const askUser = (asked: Asked) =>
  defineTool({
    name: "ask_user",
    description:
      "Ask the user a question with 2 to 6 options, and wait for the answer: an option, or the user's own words. Ask before acting on a decision only the user can make. Never ask what you can find out yourself.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string" },
        options: {
          type: "array",
          minItems: 2,
          maxItems: 6,
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "A few words" },
              description: { type: "string", description: "One line" },
            },
            required: ["title"],
          },
        },
      },
      required: ["question", "options"],
    },
    replay: "safe",
    // An answer in the user's own words is as long as a prompt may be, which the model gets whole.
    outputLimits: { maxBytes: 4 * 256 * 1024 + 1024, maxLines: 256 * 1024 + 2 },
    async execute(given, api, context) {
      const args = given as { question: string; options: { title?: string; description?: string }[] };
      const options = optionsOf(args.options);
      if (args.question.trim() === "" || options.some((option) => option.title === "")) {
        throw new Error("A question and the title of every option must have a text.");
      }
      const state = await api.readSignal(Answered, "answer", context);
      if (state?.kind === "value") return { output: [{ type: "text", text: told(options, state.value) }] };
      await asked(api, args.question.trim(), options, context);
      return { kind: "sleep", signals: [Answered.key("answer")] };
    },
  });

/** Notes the steps of a thread's plan: the engine's. */
type Planned = (thread: string, steps: readonly Step[]) => void;

/**
 * `plan`: the steps of a task, for the user to see. Each call has the whole list, so that the last one of a reply, which
 * is stored with it, is all of its plan: there is nothing else to keep.
 */
const plan = (planned: Planned) =>
  defineTool({
    name: "plan",
    description:
      "Show the user the steps of a task that takes three or more. Give the whole list each time: at the start, and when a step begins or is done. One step at a time is active.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: 'A few words, such as "Build the entry view"' },
              state: { type: "string", enum: ["open", "active", "done"] },
              file: { type: "string", description: "The file it is about, if one" },
            },
            required: ["title", "state"],
          },
        },
      },
      required: ["steps"],
    },
    replay: "safe",
    async execute(given, api) {
      const steps = stepsOf(given as Arguments);
      if (steps.length === 0) throw new Error("A plan needs a step with a title.");
      planned(String(api.conversationId), steps);
      return { output: [{ type: "text", text: "Shown." }] };
    },
  });

/**
 * `skill`: a skill's instructions, by its name in the system prompt's list. It reads the `SKILL.md` of a skill
 * of the thread's folder or the user's, as `skillsOf` lists them, by the real path that it judged: never a file of the
 * data folder `home`, and of the thread's folder only one that is in it. A skill the user names as a prompt's first
 * word gives the model the same. Its other files are read with `read`, which asks outside the folder.
 */
const loadSkill = (home: string) =>
  defineTool({
    name: "skill",
    description: "Load a skill from the list of skills: its instructions, and the folder of its other files.",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    replay: "safe",
    async execute(given, api) {
      const name = String((given as { name?: unknown }).name ?? "");
      if (!(api.env instanceof ThreadEnv)) throw new Error("This call has no environment of a thread.");
      const skills = skillsOf(api.env.cwd, home);
      const skill = skills.find((one) => one.name === name);
      if (!skill)
        throw new Error(`There is no skill ${name}. The skills: ${skills.map((one) => one.name).join(", ")}.`);
      return { output: [{ type: "text", text: skillText(skill) }] };
    },
  });

/**
 * `web_search` and `web_fetch`: one request of their own to the thread's model, with the provider's own tool to
 * search or to read a page (host/web.ts), whose answer is the call's result. They touch nothing of the Mac, and ask
 * nothing. A call that a killed host cut off runs again: it changes nothing.
 */
const web = (kind: WebKind) =>
  defineTool({
    name: kind === "search" ? "web_search" : "web_fetch",
    description:
      kind === "search"
        ? "Search the web: an answer with its sources' URLs."
        : "Read a web page: what prompt asks of it, or its main content.",
    parameters:
      kind === "search"
        ? { type: "object", properties: { query: { type: "string" } }, required: ["query"] }
        : {
            type: "object",
            properties: {
              url: { type: "string" },
              prompt: { type: "string" },
            },
            required: ["url"],
          },
    replay: "safe",
    async execute(given, api, context) {
      const args = given as { query?: string; url?: string; prompt?: string };
      if (kind === "search" && !args.query?.trim()) throw new Error("The query is empty.");
      if (kind === "fetch" && !/^https?:\/\/\S+$/i.test(args.url ?? ""))
        throw new Error("The URL must be http or https.");
      const ref = (await api.agent(context)).model;
      const model = ref && api.models.getModel(ref.provider, ref.modelId);
      if (!model) throw new Error("This thread has no model.");
      const message = await api.models.completeSimple(
        model,
        {
          systemPrompt: webPrompt(kind, new Date(api.now()).toDateString()),
          messages: [{ role: "user", content: webMessage(kind, args), timestamp: api.now() }],
        },
        {
          signal: context.abortSignal,
          // Low, whatever the thread's: a model's own default can think for minutes before and after a search
          // (GLM 5.4 on OpenRouter: 72 to 99 s, 5 to 37 s at low).
          reasoning: "low",
          onPayload: (payload) => withWebTools(model.provider, model.api, kind, payload as Record<string, unknown>),
        },
      );
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        throw new Error(message.errorMessage ?? "The provider gave no answer.");
      }
      // Not "\n\n": Anthropic cuts a sentence into texts where it cites a source.
      const text = contentText(message.content, "").trim();
      if (text === "") throw new Error("The provider gave no answer.");
      // An answer the provider cut short, at its length or at Anthropic's pause of a long search, says so.
      const cut = message.stopReason === "length" || message.rawStopReason === "pause_turn";
      return { output: [{ type: "text", text: cut ? `${text}\n\n(The answer was cut off.)` : text }] };
    },
  });

/** What `read`, `write` and `edit` do with a file, each by the method of the environment that does it. */
const fileMethods = [
  "readTextFile",
  "openTextLineReader",
  "readTextLines",
  "readBinaryFile",
  "openBinaryReader",
  "writeFile",
  "appendFile",
  "truncateFile",
  "flushFile",
  "flushDir",
  "fileInfo",
  "listDir",
  "openDirReader",
  "createDir",
  "remove",
] as const;
// Not `canonicalPath`: pi-durable's queue of writes to one file asks it for the file and for each folder above a new
// one, to key the queue. It answers a real path and nothing of a file's content, as the gate's own lookup does.

/**
 * The commands that run are noted in the folder `running` of the data folder: a file for each
 * command's process group, named by its id, which pi-durable gives the group of the shell it starts. It holds the
 * host's process id and when the command began, and is removed when the command has ended and its group is killed.
 * A note that is left is of a host that was killed while the command ran. Not synced to the disk: what outlives a
 * killed host is a process, which the system keeps the file for, and what the system's own end loses ends with it.
 */
const commandNote = (home: string, group: number) => join(home, "running", String(group));
const noteCommand = (home: string, group: number) =>
  writeFileSync(commandNote(home, group), `${process.pid} ${now()}`, { mode: 0o600 });

/** Whether a process is there: one of another user's is, which `kill` may not signal. */
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** `ps`'s time since a process began, `[[dd-]hh:]mm:ss`, in seconds. */
function elapsed(time: string) {
  const [days, clock] = time.includes("-") ? time.split("-") : ["0", time];
  let seconds = 0;
  for (const part of clock!.split(":")) seconds = seconds * 60 + Number(part);
  return Number(days) * 86_400 + seconds;
}

/**
 * Ends the commands that a host which was killed left running: the process group of every note it left. Only a
 * group whose shell is still there, and began when the note says, within the seconds that `ps` counts in: a process
 * id that the system has given to another program since is left alone. So is a group whose shell has ended since
 * and left processes behind, which nothing here can tell from another program's. A note of a host that still runs is
 * of another host of this data folder, and is left too. Done before the engine runs anything, while it opens.
 */
async function endLeftCommands(home: string) {
  const folder = join(home, "running");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const notes = new Map<number, number>();
  for (const name of readdirSync(folder)) {
    const [host, began] = readFileSync(join(folder, name), "utf8").split(" ").map(Number);
    if (host !== process.pid && alive(host!)) continue;
    notes.set(Number(name), began!);
  }
  if (notes.size === 0) return;
  // One `ps` for all of them. It leaves out the processes that are not there.
  const listed = await Bun.spawn(["/bin/ps", "-o", "pid=,etime=", "-p", [...notes.keys()].join(",")]).stdout.text();
  const at = now();
  for (const line of listed.trim().split("\n")) {
    const [pid, time] = line.trim().split(/\s+/);
    const began = notes.get(Number(pid));
    if (began === undefined || time === undefined) continue;
    // `ps` counts whole seconds, so the process began between `seconds + 1` and `seconds` ago. The note is written
    // a moment after the shell is started, and a second is allowed for each side.
    // A note that the killed host did not finish writing has no time, and nothing is killed for it.
    const seconds = elapsed(time);
    if (!(began >= at - (seconds + 2) * 1000 && began <= at - (seconds - 1) * 1000)) continue;
    try {
      process.kill(-Number(pid), "SIGKILL");
    } catch {
      // It has ended meanwhile.
    }
  }
  for (const group of notes.keys()) rmSync(commandNote(home, group));
}

/**
 * pi-durable's environment for one tool call: the thread's folder, as the place its tools work in.
 *
 * **It is where the permissions hold for files.** Whatever a tool does with a file comes through here, with the path
 * it really uses, and is judged by where that path leads when it is used: inside the thread's folder it is done,
 * inside slk's own data folder never, and anywhere else only for the one real path the call was allowed, `granted`,
 * which the tool's wrapper sets from the answer the user gave for exactly these arguments. So a path that the gate
 * judged and that leads elsewhere by the time the tool uses it, because a link was changed or because pi-durable read
 * the path in another way than the gate did, is refused and not followed. Between this check and the system opening
 * the file there is no time a tool could use, only another program.
 *
 * **A command ends with everything it started.** pi-durable kills a command's process group when the command's time
 * is up and when its thread is stopped, and lets go of the group when the shell has ended. What the shell left in
 * the background would then run on, out of anyone's reach, also after the host is closed: there are no background
 * processes until `v0.5`. So the group is killed when the command has ended, however it ended. What has left
 * the group, as a daemon does, is not reached. A group that runs is noted in the data folder until then, so that the
 * next start ends it when this host is killed first (`endLeftCommands`).
 */
class ThreadEnv extends NodeExecutionEnv {
  /** The real path outside the thread's folder that this call may reach. */
  granted: string | undefined;
  /** Whether this call is a `write`'s, which keeps what it changed in `wrote` as it writes. */
  keeps = false;
  wrote: FileChange | undefined = undefined;

  constructor(
    cwd: string,
    private readonly home: string,
  ) {
    super({ cwd });
    // Every method that reaches a file is wrapped once, here: a method of pi-durable's that is not in the list and
    // not below reaches no file by a path it is given.
    const env = this as unknown as Record<string, (path: string, ...rest: unknown[]) => Promise<unknown>>;
    for (const name of fileMethods) {
      const reach = env[name]!;
      env[name] = async (path, ...rest) => {
        const refusal = this.refusal(path);
        return refusal ? err(refusal) : reach.call(this, path, ...rest);
      };
    }
  }

  /** Why the call may not reach what `path` leads to, or nothing when it may. */
  private refusal(path: string): FileError | undefined {
    let real: string;
    try {
      // The path as the environment itself takes it, which is what the file method below opens.
      real = realTarget(envPath(this.cwd, path));
      if (isDataFile(real, this.home)) return new FileError("permission_denied", unavailable, path);
      if (real === this.granted || within(real, this.cwd)) return undefined;
    } catch (error) {
      return new FileError("permission_denied", `This path cannot be resolved: ${(error as Error).message}`, path);
    }
    return new FileError(
      "permission_denied",
      `This path leads outside the thread's folder, to ${real}, which no permission was given for.`,
      path,
    );
  }

  /**
   * A write's change is worked out from the file as it is when it is written: within pi-durable's queue of the
   * writes of one file, so that another write or edit of it does not come between.
   */
  override async writeFile(
    ...args: Parameters<NodeExecutionEnv["writeFile"]>
  ): ReturnType<NodeExecutionEnv["writeFile"]> {
    if (this.keeps) {
      const content = { content: String(args[1]) };
      this.wrote = changeOf("write", realTarget(envPath(this.cwd, args[0])), content, this.home);
    }
    return super.writeFile(...args);
  }

  /** A file that the call may not reach is, to the call, not there. */
  override async exists(...args: Parameters<NodeExecutionEnv["exists"]>): ReturnType<NodeExecutionEnv["exists"]> {
    return this.refusal(args[0]) ? ok(false) : super.exists(...args);
  }

  // `renameFile` and `remove` act on a link itself and not on where it leads, but are judged by where it leads. No tool
  // of pi-durable's calls either; one that does needs them judged by the link's own path.
  override async renameFile(
    ...args: Parameters<NodeExecutionEnv["renameFile"]>
  ): ReturnType<NodeExecutionEnv["renameFile"]> {
    const refusal = this.refusal(args[0]) ?? this.refusal(args[1]);
    return refusal ? err(refusal) : super.renameFile(...args);
  }

  /** No tool watches files, and nothing else uses a thread's environment. */
  override async watch(..._args: Parameters<NodeExecutionEnv["watch"]>): ReturnType<NodeExecutionEnv["watch"]> {
    return err(new FileError("not_supported", "A thread's environment watches no files."));
  }

  override async exec(...args: Parameters<NodeExecutionEnv["exec"]>) {
    // pi-durable notes the process of a command here while it runs. Its types hide the field, and the test of a
    // command that leaves a child behind fails when it is gone.
    const running = (this as unknown as { activeChildPids: Set<number> }).activeChildPids;
    const started: number[] = [];
    running.add = (pid) => {
      started.push(pid);
      noteCommand(this.home, pid);
      return Set.prototype.add.call(running, pid);
    };
    try {
      return await super.exec(...args);
    } finally {
      for (const pid of started) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // Nothing of the group is left, which is the usual end.
        }
        rmSync(commandNote(this.home, pid), { force: true });
      }
    }
  }
}

/** What the model is told of a path in slk's own data folder, which no tool reads or writes. */
const unavailable = "This path is not available: it is in slk's own data folder, which the agent's tools do not reach.";
/** What the model is told of a call that the user declined. */
const declined = "The user declined this call. It was not run.";
/** What an answer is refused with when its permission does not wait. */
const notWaiting = "This permission is not waiting for an answer.";
/** And when its question does not. */
const notAsked = "This question is not waiting for an answer.";
/** What Resume and Retry are refused with when there is nothing to go on with. */
const notResumable = "This thread has no stopped or failed reply to resume.";

/** `text` on one line, cut after `length` characters. */
function shorten(text: string, length: number): string {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > length ? `${line.slice(0, length - 1).trimEnd()}…` : line;
}

/**
 * What a thread waits for: a permission that was not declined, an answer, or both, in this order. Nothing unless it is
 * in the state `waiting`.
 */
function waitsFor(row: ThreadRow): WaitsFor[] {
  const list: WaitsFor[] = [];
  if (row.state !== "waiting") return list;
  if (row.waiting.some((one) => one.kind === "permission" && !one.declined)) list.push("permission");
  if (row.waiting.some((one) => one.kind === "question")) list.push("answer");
  return list;
}

/**
 * Whether a run that ended this way can be gone on with by pi-durable's `continue`: one that was stopped or failed. Not
 * one that ended with nothing to answer, which would end so again, nor a reset, which slk does not make.
 */
const resumable = (reason: string | undefined) =>
  reason !== undefined && reason !== "nothing_to_answer" && reason !== "reset";

/**
 * Why a run failed, in the kinds an error card names, by pi-durable's reason and the provider's message (pi-ai
 * has no kinds of its own). The patterns are pi-ai's where it has them: a prompt too long is pi-ai's
 * `isContextOverflow`, and what is retried follows its `isRetryableAssistantError`, whose patterns these group.
 */
function failureKind(reason: string, detail: string): FailureKind {
  if (reason === "no_model") return "no_model";
  if (reason === "interrupted" || reason === "restart_limit") return "interrupted";
  if (reason !== "model_error") return "other";
  // pi-ai's own words when the provider has no credential to sign in with.
  if (/^Provider is not configured/.test(detail)) return "no_key";
  // The status of an HTTP error, which pi-ai puts first ("429: {…}", "401 {…}"): it counts before the words that follow,
  // which may hold any number. A number in the words counts only where there is no status.
  const status = Number(/^(\d{3})\b/.exec(detail)?.[1] ?? 0);
  const number = (codes: string) => status === 0 && new RegExp(`(?<![\\w.-])(?:${codes})(?![\\w.-])`).test(detail);
  const says = (words: RegExp) => words.test(detail);
  // Before a rate limit: a plan or a quota that is used up is sent as 429 too, and pi-ai does not retry it.
  if (
    says(/insufficient_quota|quota exceeded|exceeded your current quota|billing|out of budget|usage.?limit|allowance/i)
  )
    return "quota";
  const message = { role: "assistant", stopReason: "error", errorMessage: detail, content: [] };
  if (isContextOverflow(message as unknown as AssistantMessage)) return "context";
  if (
    status === 401 ||
    status === 403 ||
    number("401|403") ||
    says(
      /unauthori[sz]ed|authentication|invalid[ _-]?(?:x-)?api[ _-]?key|incorrect api key|permission_error|expired|oauth refresh failed/i,
    )
  )
    return "sign_in";
  if (says(/refused to|refusal|content_filter|content.?policy|sensitive|safety/i)) return "refused";
  if (status === 429 || number("429") || says(/rate.?limit|too many requests|throttl/i)) return "rate_limit";
  if (
    status === 503 ||
    status === 529 ||
    number("503|529") ||
    says(/overloaded|capacity|server_busy|servers are currently busy|high demand|temporarily unavailable/i)
  )
    return "overloaded";
  if (status >= 500 || number("5\\d\\d") || says(/server.?error|internal.?error|api_error|returned an error/i))
    return "server";
  if (
    says(
      /connection|network|fetch failed|socket|ECONN|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|getaddrinfo|timed? ?out|terminated|interrupted|disconnected|ended without|stream ended|websocket|upstream/i,
    )
  )
    return "unreachable";
  return "other";
}

/**
 * Why a thread's run failed, for its row: the kind, and the provider of its model as the card names it, with the
 * environment variable its key is read from.
 */
function failureOf(reason: string, detail: string, provider: { name: string; env: string }): Failure {
  return { kind: failureKind(reason, detail), provider: provider.name, key: provider.env };
}

/** Writes to the host's log, without the secrets that an error may hold. */
const log = (...parts: unknown[]) =>
  logError(redact(`engine: ${parts.map((part) => (typeof part === "string" ? part : Bun.inspect(part))).join(" ")}`));

/**
 * An answer of the model without the secrets that a provider's error may hold, in its error and its notes of
 * what went wrong on the way (`diagnostics`, which a provider adds before it asks again). In place: the same object is
 * every event's partial answer, the last event's and the stream's result.
 */
function redacted(message: AssistantMessage): AssistantMessage {
  if (message.errorMessage !== undefined) message.errorMessage = redact(message.errorMessage);
  if (message.diagnostics !== undefined) {
    message.diagnostics = redactJson(message.diagnostics) as AssistantMessage["diagnostics"];
  }
  return message;
}

/** The time, as a number: the compiler does not know what Date.now() returns. */
const now = () => Number(Date.now());

/** The text of a message that is a finished reply; of any other, nothing. */
function replyText(message: AssistantMessage): string | undefined {
  const stopped = String(message.stopReason);
  return stopped === "stop" || stopped === "length" ? contentText(message.content, "") : undefined;
}

/** The folder as a real path, or nothing when there is no such folder. */
function realFolder(folder: string): string | undefined {
  return isFolder(folder) ? String(realpathSync(folder)) : undefined;
}

/** A folder as it is typed: a `~` at its start is the home folder, as in a shell. */
function typedFolder(folder: string): string {
  return folder === "~" || folder.startsWith("~/") ? `${homedir()}${folder.slice(1)}` : folder;
}

/** The real path that a folder has, or would have once it is created. */
function realPlace(folder: string): string {
  return realFolder(folder) ?? join(realPlace(dirname(folder)), basename(folder));
}

/** Creates a folder, with those it is in. */
function createFolder(folder: string) {
  try {
    mkdirSync(folder, { recursive: true });
  } catch (error) {
    throw new Error(`Couldn’t create the folder: ${(error as Error).message}`, { cause: error });
  }
}

/** What a change of a follow-up is refused with when the follow-up is no longer in the queue. */
const followUpSent = "This follow-up is no longer queued.";

/**
 * Extracts a thread title from the model's answer: first non-empty line, stripped of outer quotes/formatting and the
 * leading `"<language>: "` prefix (#71), bounded to 80 characters. Returns `""` when no title remains.
 */
export function parseTitle(raw: string): string {
  const line = raw.trim().split("\n")[0]!.trim();
  const unwrapped = line.replace(/^["'“‘`*]+|["'”’`*.]+$/g, "").trim();
  const match = /^[\p{L} ]{2,24}:\s*(.*)$/u.exec(unwrapped);
  const named = match ? match[1]! : unwrapped;
  return shorten(named.replace(/^["'“‘`*]+|["'”’`*.]+$/g, "").trim(), 80);
}

const titlePrompt =
  "Write a title of at most six words for this conversation, in the language the prompt is written in: names of places, people, or files, quoted text, and the reply do not decide it. Answer with one line: that language, a colon, and the title, as in `English: Comparing three Sunday hikes`.";

/** Opens the database of the data folder and goes on with the work an earlier process left. */
export async function openEngine({
  home,
  providers,
  commandLimits,
  retryDelayMs,
  imageDelayMs,
}: EngineOptions): Promise<Engine> {
  // While the database is opened, and before any of the work that a killed host left is resumed.
  const leftCommands = endLeftCommands(home);
  const file = join(home, "slk.db");
  prepareDatabase(file);
  const { models } = providers;
  // A provider's error may hold a key or a token, which nothing of the host keeps, shows or sends. So it is taken
  // out of every answer before pi-durable has it: of the partial answer of each event, which pi-durable shows while it
  // streams and keeps when it is cut off, and of the result, from which the answer's entry, a retry's error and the
  // run's failure are made. The title's request is one of these too.
  const streamSimple = models.streamSimple.bind(models);
  models.streamSimple = (model, request, options) => {
    const stream = streamSimple(model, request, options);
    const result = stream.result.bind(stream);
    const events = stream[Symbol.asyncIterator].bind(stream);
    stream.result = async () => redacted(await result());
    stream[Symbol.asyncIterator] = async function* () {
      for await (const event of { [Symbol.asyncIterator]: events }) {
        const partial = "partial" in event ? event.partial : undefined;
        if (partial?.errorMessage !== undefined || partial?.diagnostics !== undefined) redacted(partial!);
        yield event;
      }
    };
    return stream;
  };
  const registry = createRegistry();
  registry.install(instructions(home));
  const images = workerImages(imageDelayMs);
  registry.install(createCodingTools({ images }));
  const uploads = createUploads(images);
  // The gate is the engine's, further down: it reads the rows.
  registry.install(
    tools(
      commandLimits ?? { usual: 120, most: 600 },
      {
        before: (call, api, context) => before(call, api, context),
        run: (tool, args, api, context) => run(tool, args, api, context),
        ended: (api) => ended(api),
      },
      (api, question, options, context) => asked(api, question, options, context),
      (id, all) => planned(id, all),
      home,
      (folder) => {
        invalidateFiles(folder);
        // A watched folder tells by itself, with what the call changed; this has it tell also when it saw nothing.
        const watched = watchOf(folder);
        if (watched) watched.tell();
        else folderChanged(folder);
      },
    ),
  );
  const harness = await Harness.open(
    await openNodeSqliteStorage(file),
    {
      models,
      registry,
      // Every chunk of a reply is shown when it arrives, not on a timer of 100 ms. Follow-ups that were handed
      // to the work under way join it together, and not one for each round of tools. The first retry waits 2 seconds,
      // pi-durable's own default, unless a test says otherwise.
      settings: {
        progress: { partialIntervalMs: 0 },
        steeringMode: "all",
        retry: { baseDelayMs: retryDelayMs ?? 2000 },
        // pi-durable's default, said: what is queued behind a reply that failed waits for the next prompt.
        afterFailedRun: "keep",
      },
      // A tool works in the folder its thread was created with.
      env({ cwd }) {
        if (cwd === undefined) throw new Error("This thread has no folder.");
        return new ThreadEnv(cwd, home);
      },
      setTimer,
      // What fails without failing a call of this module, such as a task of a thread.
      onReport: (report) => log(`${report.kind}:`, report.error),
    },
    context,
  );
  const closing = new AbortController();
  let closed = false;
  // A failed write ends pi-durable's work for good. The host ends with it, and what starts it again starts anew.
  void harness.closed.then((end) => {
    if (end.kind === "failed") process.exit(1);
  });
  /** One commit of pi-durable's: all of it is stored, or nothing. */
  const commit = <T>(write: (tx: Tx) => T | Promise<T>) => harness.commit(write, context);
  /** Whether a thread has a prompt that was sent under `key`: pi-durable keeps the key with the prompt. */
  const taken = async (id: string, key: string) =>
    (await commit((tx) => tx.submissionByRequest(Number(thread(id).id) as ConversationId, key))) !== undefined;
  const conversationOf = async (thread: string) =>
    (await harness.conversation(Number(thread) as ConversationId, context))!;

  /** An entry that a thread has, also one from before it was made of another thread. */
  const entryOf = async (tx: Tx, thread: string, id: number) =>
    (
      await tx.scanEntries(
        {
          conversationId: Number(thread) as ConversationId,
          minEntryId: id as EntryId,
          maxEntryId: id as EntryId,
          order: "ascending",
        },
        1,
      )
    ).items[0];

  /** A row's failure as the index holds it. A row stored before there were failures says nothing of why. */
  function failureStored(value: Failure | null | undefined, state: string): Failure | null {
    if (value)
      return { kind: String(value.kind) as FailureKind, provider: String(value.provider), key: String(value.key) };
    return state === "failed" ? { kind: "other", provider: "", key: "" } : null;
  }

  // The engine's own copy of the index. Every change goes through `change`, one at a time: it is checked against the
  // copy, stored in a commit, and only then made in the copy.
  const projects = new Map<string, ProjectRow>();
  const threads = new Map<string, ThreadRow>();
  const stored = await harness.snapshot(Index, context);
  let lastProject = Number(stored?.lastProject ?? 0);
  for (const value of Object.values(stored?.projects ?? {})) {
    // A project that was stored before there were permissions has neither field: it allows nothing.
    const allowed: string[] = [];
    for (const command of (value.allowed as string[] | undefined) ?? []) allowed.push(String(command));
    const row = new ProjectRow(
      String(value.id),
      String(value.name),
      String(value.folder),
      value.deleted === true,
      allowed,
      value.allowAll === true,
    );
    projects.set(row.id, row);
  }
  for (const value of Object.values(stored?.threads ?? {})) {
    const id = String(value.id);
    const pending: number[] = [];
    for (const submission of value.pending) pending.push(Number(submission));
    const waiting: Waiting[] = [];
    for (const one of (value.waiting as Waiting[] | undefined) ?? []) {
      waiting.push({
        // A row stored before there were questions waits for permissions alone.
        kind: one.kind === "question" ? "question" : "permission",
        task: Number(one.task),
        key: String(one.key),
        entry: Number(one.entry),
        declined: one.declined === true,
      });
    }
    const row = new ThreadRow(
      id,
      String(value.project),
      String(value.folder),
      String(value.title),
      String(value.model.provider),
      String(value.model.id),
      String(value.effort) as Effort,
      String(value.state) as ThreadState,
      Number(value.activity),
      String(value.lastLine),
      value.unread === true,
      value.pinned === true,
      value.archived === true,
      pending,
      waiting,
      failureStored(value.failure, String(value.state)),
    );
    // A row from before there were any has none.
    row.issues = (value.issues ?? []).map(Number);
    threads.set(id, row);
  }

  const listeners = new Set<() => void>();
  /** The calls that run, by thread and by task, for `doing`. */
  const running = new Map<string, Map<number, Doing>>();
  const doingListeners = new Set<() => void>();
  /** The step that is under way, by thread, for `step`. */
  const steps = new Map<string, string>();
  /** Who hears of the folders whose files a call may have changed. */
  const folderListeners = new Set<(folder: string) => void>();
  const folderChanged = (folder: string) => {
    for (const listener of folderListeners) listener(folder);
  };
  let changed = false;
  let last: Promise<unknown> = Promise.resolve();
  /**
   * Runs one change of the index after those before it, and tells the listeners if it changed the copy. They are told
   * before the caller goes on: the caller waits for the same promise, and began to wait after this function did.
   */
  function change<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work);
    last = result.then(
      () => {
        if (!changed) return;
        changed = false;
        // A listener that throws must not stop the changes after this one.
        for (const listener of listeners) Promise.try(listener).catch((error) => log(error));
      },
      () => {},
    );
    return result;
  }
  /** Makes a stored change in the copy. */
  function keepProject(row: ProjectRow) {
    projects.set(row.id, row);
    changed = true;
  }
  function keepThread(row: ThreadRow) {
    threads.set(row.id, row);
    if (!busy(row.state)) {
      running.delete(row.id);
      steps.delete(row.id);
    }
    changed = true;
  }
  /** Stores a project's row, in the commit of `tx`. */
  async function storeProject(tx: Tx, row: ProjectRow) {
    const draft = await tx.doc(Index);
    draft.lastProject = lastProject;
    draft.projects[row.id] = {
      id: row.id,
      name: row.name,
      folder: row.folder,
      deleted: row.deleted,
      allowed: [...row.allowed],
      allowAll: row.allowAll,
    };
  }
  /** Stores a thread's row, in the commit of `tx`. */
  async function storeThread(tx: Tx, row: ThreadRow) {
    const draft = await tx.doc(Index);
    draft.threads[row.id] = {
      ...threadOf(row),
      pending: [...row.pending],
      waiting: row.waiting.map((one) => ({
        kind: one.kind,
        task: one.task,
        key: one.key,
        entry: one.entry,
        declined: one.declined,
      })),
    };
  }

  const projectOf = (row: ProjectRow): Project => ({
    id: row.id,
    name: row.name,
    folder: row.folder,
    folderMissing: !isFolder(row.folder),
    deleted: row.deleted,
    allowed: [...row.allowed],
    allowAll: row.allowAll,
  });
  const threadOf = (row: ThreadRow): Thread => ({
    id: row.id,
    project: row.project,
    folder: row.folder,
    title: row.title,
    model: { provider: row.provider, id: row.model },
    effort: row.effort,
    state: row.state,
    waitsFor: waitsFor(row),
    failure: row.failure && { kind: row.failure.kind, provider: row.failure.provider, key: row.failure.key },
    activity: row.activity,
    lastLine: row.lastLine,
    unread: row.unread,
    pinned: row.pinned,
    archived: row.archived,
    issues: [...row.issues],
  });
  function thread(id: string) {
    const row = threads.get(id);
    if (!row) throw new Error("No such thread.");
    return row;
  }
  function project(id: string) {
    const row = projects.get(id);
    if (!row || row.deleted) throw new Error("No such project.");
    return row;
  }
  /**
   * The name and the folder a project may get, or the error that says why not. `id` is the project they are for,
   * which may keep its own, or empty for a new one, whose folder need not exist yet. Nothing stands for a name or a
   * folder that stays.
   */
  function checked(id: string, givenName: string | undefined, givenFolder: string | undefined) {
    const name = givenName?.trim();
    if (name === "" || givenFolder?.trim() === "") throw new Error("Enter a name and working folder.");
    const typed = givenFolder === undefined ? undefined : typedFolder(givenFolder.trim());
    let folder = typed === undefined ? undefined : realFolder(typed);
    if (typed !== undefined && folder === undefined) {
      if (id !== "") throw new Error("That folder does not exist.");
      if (!isAbsolute(typed)) throw new Error("Start the folder with / or ~/.");
      folder = realPlace(typed);
    }
    for (const other of projects.values()) {
      if (other.id === id || other.deleted) continue;
      if (other.name === name) throw new Error("That project name is already in use.");
    }
    for (const other of projects.values()) {
      if (other.id === id || other.deleted) continue;
      // Folders are compared as real paths. The folder of another project may have become a link since it was stored.
      if (realPlace(other.folder) === folder) {
        throw new Error("That folder already belongs to a project.");
      }
    }
    return { name, folder };
  }

  /**
   * Creates a thread of a project that works in the folder `own`, or in the project's without it (empty). With `from`,
   * it begins as that thread was at its entry `at`, with its title, and then has the answer.
   */
  const createIn = (
    own: string,
    projectId: string,
    model: Model,
    effort: Effort,
    from?: { thread: ThreadRow; at: EntryId; asks: QuestionAsk; answer: QuestionAnswer },
  ) =>
    change(async () => {
      const { folder: shared } = project(projectId);
      const folder = String(own || shared);
      let row: ThreadRow | undefined;
      const options = {
        ownership: { kind: "ownerless" },
        // In the commit that creates the conversation: there is no thread without a row, and no row without a thread.
        async init(tx: Tx, conversation: ConversationId) {
          const agent = {
            model: { provider: model.provider, modelId: model.id },
            thinkingLevel: effort,
            cwd: folder,
          };
          await configure(tx, conversation, agent);
          const id = String(conversation);
          row = new ThreadRow(
            id,
            projectId,
            folder,
            from ? from.thread.title : "",
            model.provider,
            model.id,
            effort,
            "idle",
            now(),
            "",
            false,
            false,
            false,
            [],
            [],
            null,
          );
          if (from) row.issues = from.thread.issues;
          await storeThread(tx, row);
          if (!from) return;
          // The time until now is not the reply's: it goes on as a resumed one does.
          await tx.appendEntry(ResumedEntry, conversation, { data: { at: now() } });
          const content = toldAnew(from.asks, from.answer);
          await tx.appendEntry(AnswerEntry, conversation, {
            data: from.answer,
            model: [{ role: "user", content, timestamp: now() }],
          });
        },
      } as const;
      if (from) await (await conversationOf(from.thread.id)).fork(from.at, options, context);
      else await harness.createConversation(options, context);
      keepThread(row!);
      return threadOf(row!);
    });

  /** The threads that were asked for under a key, the last ones: a client whose answer was lost asks again. */
  const keyed = new Map<string, Promise<Thread>>();
  async function create(
    { project: id, model, effort }: { project: string; model: Model; effort: Effort },
    worktree: string | undefined,
  ) {
    if (worktree === undefined) return createIn("", id, model, effort);
    // Before the engine's change: the others do not wait until its files are written.
    const own = await makeWorktree(project(id).folder, worktree);
    try {
      return await createIn(String(own.folder), id, model, effort);
    } catch (error) {
      await own.remove();
      throw error;
    }
  }

  /** The first prompt of every thread that still has it as its title, and whether a model was asked for a better one. */
  const untitled = new Map<string, { prompt: string; asked: boolean }>();

  /** Asks a model for the title, once. A failure leaves the title as it is, and so does a title set by hand meanwhile. */
  async function writeTitle(id: string, first: { prompt: string }, reply: string) {
    try {
      const row = thread(id);
      const titleModel = providers.titleModel();
      const model = titleModel
        ? models.getModel(titleModel.provider, titleModel.id)
        : models.getModel(row.provider, row.model);
      if (!model) return;
      const content = `Prompt:\n${shorten(first.prompt, 2000)}\n\nReply:\n${shorten(reply, 2000)}`;
      const message = await models.completeSimple(
        model,
        { systemPrompt: titlePrompt, messages: [{ role: "user", content, timestamp: now() }] },
        { signal: closing.signal, maxRetries: 0 },
      );
      const title = parseTitle(replyText(message) ?? "");
      if (title === "") return;
      await change(async () => {
        if (untitled.get(id) !== first) return;
        const next = thread(id).copy();
        next.title = title;
        await commit((tx) => storeThread(tx, next));
        keepThread(next);
      });
    } catch (error) {
      if (!closed) log("title:", error);
    } finally {
      if (untitled.get(id) === first) untitled.delete(id);
    }
  }

  /**
   * Brings a thread's row up to what pi-durable stored for its conversation: its state, and the reply to each prompt
   * that the row still waits for. pi-durable stores a reply in a commit of its own that nothing of slk's can join, so
   * the row follows in the next commit. It changes nothing when the row is current, so it can run at any time, and it
   * runs at start for the threads that worked when the last process ended.
   */
  async function sync(id: string) {
    const reply = await change(async () => {
      const row = threads.get(id);
      if (!row) return;
      const next = row.copy();
      next.pending = [];
      let text: string | undefined;
      let ended = false;
      await commit(async (tx) => {
        const { run } = await settle(tx, next);
        // What was handed to work that has ended without taking it in, stopped or failed, waits its turn again, as
        // the rest of the queue does: nothing is under way that it could join.
        if (!run) {
          for (const item of (await tx.doc(InboxDoc, Number(id) as ConversationId)).items) {
            if (item.mode === "steer") item.mode = "followUp";
          }
        }
        // Every prompt that has its reply since the row was written, or that was given up.
        for (const submission of row.pending) {
          const settled = await tx.submission(submission as SubmissionId);
          // One that was taken back from the queue was never placed, and has no entry.
          if (settled?.status === "done" || (settled?.status === "unanswered" && settled.entry !== undefined))
            ended = true;
          // An answer to a prompt, or to Resume, which asks without one.
          if (settled?.status === "done" && settled.type !== "write") {
            const message = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0];
            if (message?.role === "assistant") text = replyText(message);
          } else if (settled?.status !== "unanswered") next.pending.push(submission);
        }
        if (text !== undefined) {
          next.lastLine = shorten(text.trimEnd().split("\n").at(-1) ?? "", 200);
          next.unread = true;
        }
        if (same(next, row)) return;
        if (!busy(next.state) || text !== undefined) next.activity = now();
        await storeThread(tx, next);
      });
      if (!same(next, row)) keepThread(next);
      // The plan ends with its reply: the next prompt's may have none.
      if (ended) steps.delete(id);
      return text;
    });
    const first = untitled.get(id);
    if (reply !== undefined && first && !first.asked) {
      first.asked = true;
      void writeTitle(id, first, reply);
    }
  }

  /** Whether a thread works on a reply: also while a call of it waits for the user. */
  const busy = (state: ThreadState) => state === "working" || state === "waiting";
  /** Whether `sync` left a row as it was. */
  const same = (next: ThreadRow, row: ThreadRow) =>
    next.state === row.state &&
    next.failure?.kind === row.failure?.kind &&
    next.pending.length === row.pending.length &&
    next.waiting.length === row.waiting.length;

  /**
   * Sets a row's state, and what waits in it, by what pi-durable holds of its conversation in the commit of `tx`: a
   * permission waits as long as its call is one of the round of tools that is under way and has not ended. Returns
   * pi-durable's document. It reads, so it comes before what the commit writes.
   */
  async function settle(tx: Tx, next: ThreadRow) {
    const live = await tx.doc(LiveDoc, Number(next.id) as ConversationId);
    const calls = live.run ? (live.tools ?? []) : [];
    next.waiting = next.waiting.filter((one) =>
      calls.some((slot) => Number(slot.taskId) === one.task && String(slot.status) !== "done"),
    );
    // A declined call is kept until its task ends, as what the gate reads first; the thread no longer waits for it.
    if (live.run) next.state = next.waiting.some((one) => !one.declined) ? "waiting" : "working";
    else if (!live.runFailure) next.state = "idle";
    else next.state = String(live.runFailure.reason) === "aborted" ? "stopped" : "failed";
    // Why it failed, until it works again.
    next.failure =
      next.state === "failed"
        ? failureOf(
            String(live.runFailure!.reason),
            String(live.runFailure!.detail ?? ""),
            providers.describe(next.provider),
          )
        : null;
    return live;
  }

  /** What the policy says of a call: it runs, with these arguments if they are given, it does not, or the user is asked. */
  type Verdict =
    | { kind: "run"; args?: Arguments; granted?: string }
    | { kind: "block"; reason: string }
    | { kind: "ask"; key: string; args: Arguments; ask: Omit<PermissionAsk, "call"> };

  /**
   * The policy, for a call of `tool` with `args` in the thread of `row`. `answered` reads the answer the
   * user gave this call under a key, which is of the tool and of the arguments that were shown: an answer for other
   * arguments is under another key, and so is no answer to these.
   *
   * - `read`, `write` and `edit` are judged by the real path their path leads to. In slk's own data folder: never, and
   *   nobody is asked. In the thread's folder: always. Anywhere else the user is asked, every time, and an allowed
   *   call runs with the real path that was shown in place of the path it gave.
   * - `bash` asks, unless the thread's project is set to "Allow all" or lists this command, letter for letter. An
   *   answer the call has already got counts before either: a command that was declined does not run because the
   *   project came to allow it meanwhile.
   * - `ask_user` runs: it touches nothing, and waits for the user by itself.
   * - `plan` runs: it touches nothing.
   * - `skill` runs: it reads a listed skill's `SKILL.md` alone, which it judges itself as the list does (`loadSkill`):
   *   never a file of the data folder, and in the thread's folder only what is in it. The user put their own skills
   *   where they are, as they put the data folder's AGENTS.md.
   * - `web_search` and `web_fetch` run: what they send goes to the thread's provider, which reads the web itself, and
   *   nothing of the Mac is reached.
   * - Any other tool is refused: a tool that is added needs a rule here first.
   */
  async function judge(
    row: ThreadRow,
    tool: string,
    args: Arguments,
    answered: (key: string) => Promise<SignalState<{ decision: Decision }> | undefined>,
    wasDeclined: () => Promise<boolean>,
  ): Promise<Verdict> {
    if (["ask_user", "plan", "skill", "web_search", "web_fetch"].includes(tool)) return { kind: "run" };
    // A call that was declined stays declined, whatever it would reach now: a path that leads into the folder since,
    // or a command that the project came to allow, does not undo the user's answer.
    if (await wasDeclined()) return { kind: "block", reason: declined };
    if (tool === "bash") {
      const command = typeof args.command === "string" ? args.command : "";
      const key = callKey(tool, args);
      const answer = await answered(key);
      if (answer)
        return answer.kind === "value" && answer.value.decision !== "decline"
          ? { kind: "run" }
          : { kind: "block", reason: declined };
      const project = projects.get(row.project);
      if (project && !project.deleted && (project.allowAll || project.allowed.includes(command.trim()))) {
        return { kind: "run" };
      }
      const description = typeof args.description === "string" ? args.description.trim() : "";
      return { kind: "ask", key, args, ask: { tool, command, description } };
    }
    if (tool === "read" || tool === "write" || tool === "edit") {
      if (typeof args.path !== "string") return { kind: "block", reason: "This call names no path." };
      const real = realTarget(toolPath(row.folder, args.path));
      if (isDataFile(real, home)) return { kind: "block", reason: unavailable };
      if (within(real, row.folder)) return { kind: "run" };
      const shown = { ...args, path: real };
      const key = callKey(tool, shown);
      const answer = await answered(key);
      if (!answer) return { kind: "ask", key, args: shown, ask: { tool, path: real } };
      if (answer.kind !== "value" || answer.value.decision === "decline") return { kind: "block", reason: declined };
      return { kind: "run", args: shown, granted: real };
    }
    return { kind: "block", reason: `slk has no rule for the tool ${tool}, so it is not run.` };
  }

  /**
   * Whether the user declined the call of `task`, as the index says it in what is committed: the answer and the mark
   * are stored in one commit, which the engine's own copy of the index may not have taken in yet when the call wakes.
   */
  async function declinedIn(
    api: HookApi | ToolExecutionApi,
    id: string,
    task: number,
    context: Parameters<ToolHooks["beforeTool"]>[2],
  ) {
    const stored = await api.snapshot(Index, context);
    return (stored?.threads[id]?.waiting ?? []).some((one) => Number(one.task) === task && one.declined === true);
  }

  /**
   * The gate before a call (pi-durable's `beforeTool`): lets it through, refuses it, or has it wait for the user. A
   * call that waits sleeps in pi-durable until its answer is delivered as a signal, and holds nothing of this process
   * meanwhile: after a restart pi-durable asks here again, and the call sleeps on. A throw refuses the call.
   */
  async function before(call: ToolHookCall, api: HookApi, context: Parameters<ToolHooks["beforeTool"]>[2]) {
    const id = String(api.conversationId);
    const task = Number(api.taskId);
    const row = threads.get(id);
    if (!row) return { block: "This call is not of a thread." };
    const verdict = await judge(
      row,
      call.name,
      call.arguments,
      (key) => api.readSignal(Answer, key, context),
      () => declinedIn(api, id, task, context),
    );
    if (verdict.kind === "ask") {
      // What the card shows of a write or an edit: worked out from the arguments the answer is bound to.
      const { tool, path } = verdict.ask;
      const asks =
        tool === "write" || tool === "edit"
          ? { tool, path, change: changeOf(tool, path!, verdict.args, home) }
          : verdict.ask;
      await ask(id, task, call.id, verdict.key, asks);
      return { sleep: { signals: [Answer.key(verdict.key)] } };
    }
    // It waited for another answer than it now needs, or for none: what the card showed is no longer what would run.
    if (row.waiting.some((one) => one.kind === "permission" && one.task === task)) await forget(id, task);
    if (verdict.kind === "block") return { block: verdict.reason };
    const calls = running.get(id) ?? new Map<number, Doing>();
    running.set(id, calls);
    calls.set(task, { name: call.name, args: verdict.args ?? call.arguments });
    for (const listener of doingListeners) listener();
    return verdict.args ? { arguments: verdict.args as JsonObject } : undefined;
  }

  /** A call has ended: it is no longer what its thread is doing. */
  function ended(api: HookApi) {
    if (running.get(String(api.conversationId))?.delete(Number(api.taskId)))
      for (const listener of doingListeners) listener();
  }

  /**
   * The gate where a tool begins, with the arguments it runs with: a call the policy does not let run as it is now
   * fails here, whatever let it come this far. Tells the call's environment the file outside the thread's folder
   * that the user allowed it.
   */
  async function run(
    tool: PermissionTool,
    args: Arguments,
    api: ToolExecutionApi,
    context: Parameters<ToolHooks["beforeTool"]>[2],
  ) {
    const id = String(api.conversationId);
    const row = threads.get(id);
    if (!row) throw new Error("This call is not of a thread.");
    const verdict = await judge(
      row,
      tool,
      args,
      (key) => api.readSignal(Answer, key, context),
      () => declinedIn(api, id, Number(api.taskId), context),
    );
    if (verdict.kind === "block") throw new Error(verdict.reason);
    if (verdict.kind === "ask") throw new Error("This call changed after it was allowed. It was not run.");
    if (!(api.env instanceof ThreadEnv)) throw new Error("This call has no environment of a thread.");
    api.env.granted = verdict.granted;
  }

  /**
   * Has a call wait for the user: the entry that asks, and the thread's row, which says that the thread waits, in one
   * commit. Nothing when the call already waits for this answer, as after a restart.
   */
  function ask(id: string, task: number, call: string, key: string, asks: Omit<PermissionAsk, "call">) {
    return change(async () => {
      const row = thread(id);
      if (row.waiting.some((one) => one.task === task && one.key === key)) return;
      const next = row.copy();
      await commit(async (tx) => {
        // Not for a call that ended while this waited its turn, as one of a thread that was stopped.
        // A decline of this call stays: it is what the gate reads first, until the call's task ends (settle).
        next.waiting = [
          ...row.waiting.filter((one) => one.task !== task || one.declined),
          { kind: "permission", task, key, entry: 0, declined: false },
        ];
        await settle(tx, next);
        const waits = next.waiting.find((one) => one.task === task);
        if (!waits) throw new Error("This call has ended.");
        const entry = await tx.appendEntry(PermissionEntry, Number(id) as ConversationId, { data: { call, ...asks } });
        waits.entry = Number(entry.id);
        await storeThread(tx, next);
      });
      keepThread(next);
    });
  }

  /**
   * Has a call of `ask_user` wait for the user: the entry that asks and the thread's row, which says that the thread
   * waits for an answer, in one commit. Nothing when the call already waits, as when it asks again after a killed host
   * cut it off before it parked.
   */
  function asked(api: ToolExecutionApi, question: string, options: QuestionOption[], context: Context) {
    const id = String(api.conversationId);
    const task = Number(api.taskId);
    return change(async () => {
      const row = thread(id);
      if (row.waiting.some((one) => one.task === task)) return;
      // Nor when it was answered while this waited its turn: a call that asks again after a killed host found no answer
      // before that, and the answer then took its question off the row.
      if ((await api.readSignal(Answered, "answer", context)) !== undefined) return;
      const next = row.copy();
      await commit(async (tx) => {
        next.waiting = [...row.waiting, { kind: "question", task, key: "answer", entry: 0, declined: false }];
        await settle(tx, next);
        const waits = next.waiting.find((one) => one.task === task);
        if (!waits) throw new Error("This call has ended.");
        const data = { call: String(api.callId), question, options };
        waits.entry = Number((await tx.appendEntry(QuestionEntry, Number(id) as ConversationId, { data })).id);
        await storeThread(tx, next);
      });
      keepThread(next);
    });
  }

  /** Notes the step that is under way by a plan, for `step`. */
  function planned(id: string, all: readonly Step[]) {
    const active = all.find((step) => step.state === "active");
    if (active) steps.set(id, active.title);
    else steps.delete(id);
  }

  /** Takes a call out of those that wait in its thread. */
  function forget(id: string, task: number) {
    return change(async () => {
      const next = thread(id).copy();
      await commit(async (tx) => {
        // Not a decline: pi-durable stores the block of a declined call in a commit after this one, and a host that
        // ends between the two asks the gate again, which must still find it. It goes when the task ends (settle).
        next.waiting = next.waiting.filter((one) => one.task !== task || one.declined);
        await settle(tx, next);
        await storeThread(tx, next);
      });
      keepThread(next);
    });
  }

  /**
   * What the model gets of a prompt that names something, or nothing when it names nothing: a command's
   * prompt in place of its first word, or a skill's instructions, with the rest of the prompt after it; then each file
   * and thread it names, after the prompt. A name that leads to nothing stays text. Read once, when the prompt is sent.
   */
  async function expand(row: ThreadRow, prompt: string): Promise<string | undefined> {
    const { command, paths, threads: named } = referencesOf(prompt);
    let text = prompt;
    if (command) {
      let body = commandBody(home, command.name);
      if (body === undefined) {
        const skill = skillsOf(row.folder, home).find((one) => one.name === command.name);
        if (skill) body = skillText(skill);
      }
      if (body !== undefined) text = command.rest === "" ? body : `${body}\n\n${command.rest}`;
    }
    const blocks: string[] = [];
    const left = { bytes: mostReferenced };
    for (const path of paths) {
      const block = fileReference(row.folder, home, path, left);
      if (block !== undefined) blocks.push(block);
    }
    for (const id of named) {
      const block = await summary(id);
      if (block !== undefined) blocks.push(block);
    }
    return text === prompt && blocks.length === 0 ? undefined : [text, ...blocks].join("\n\n");
  }

  /**
   * What the model gets of a thread a prompt names, without a model's call: its title, its prompts as they were
   * typed, each cut to 200 characters, the first and as many of the newest as fit in 800, and the last 600 characters
   * of its last reply. Of its newest 1,000 entries. Nothing when there is no such thread.
   */
  async function summary(id: string): Promise<string | undefined> {
    const row = threads.get(id);
    if (!row) return undefined;
    const conversation = await conversationOf(id);
    const prompts: string[] = [];
    let reply: string | undefined;
    let cursor: Cursor | undefined;
    for (let page = 0; page < 10; page++) {
      const found = await conversation.entries({ order: "descending" }, 100, cursor, context);
      for (const entry of found.items) {
        const message = entry.model?.[0];
        if (entry.kind === "slk.prompt") prompts.push(String((entry.data as Prompt).text));
        else if (entry.kind === "pi.user" && message?.role === "user") prompts.push(contentText(message.content, ""));
        else if (reply === undefined && entry.kind === "pi.assistant" && message?.role === "assistant") {
          const text = replyText(message)?.trim();
          if (text) reply = text;
        }
      }
      cursor = found.next;
      if (cursor === undefined) break;
    }
    // Oldest first: the first prompt, then the newest that fit.
    prompts.reverse();
    const lines = prompts.map((prompt) => `- ${shorten(prompt, 200)}`);
    const kept = lines.slice(0, 1);
    // With the line that says that some are left out, and a line break after each.
    let length = (kept[0]?.length ?? 0) + 5;
    let newest = lines.length;
    while (newest > 1 && length + lines[newest - 1]!.length + 1 <= 800) length += lines[--newest]!.length + 1;
    if (newest > 1) kept.push("- …");
    kept.push(...lines.slice(newest));
    const end = reply === undefined ? "" : reply.length > 600 ? `…${reply.slice(-600).replace(/^\S*\s/, "")}` : reply;
    const parts = [`Its prompts:\n${kept.join("\n")}`];
    if (end !== "") parts.push(`The end of its last reply:\n${end}`);
    return `<thread id="${id}" title=${JSON.stringify(row.title)}>\n${parts.join("\n\n")}\n</thread>`;
  }

  /**
   * The thread's own changes of files, oldest first, as the results of its writes and edits that did not fail say
   * them: what its folder's changes are without git. Of its newest 10,000 entries. The patches of the changes of
   * `file` alone, when it is given: a list needs none.
   */
  async function ownChanges(id: string, file?: string): Promise<OwnChange[]> {
    const conversation = await conversationOf(id);
    const changes: OwnChange[] = [];
    let cursor: Cursor | undefined;
    for (let page = 0; page < 100; page++) {
      const found = await conversation.entries({ order: "descending" }, 100, cursor, context);
      for (const entry of found.items) {
        const result =
          entry.kind === ToolResultEntry.kind ? (entry.model?.[0] as ToolResultMessage | undefined) : undefined;
        if (result?.role !== "toolResult" || result.isError) continue;
        if (result.toolName !== "write" && result.toolName !== "edit") continue;
        const details = result.details as Record<string, unknown> | undefined;
        // A change made before results said their file is left out.
        if (typeof details?.file !== "string") continue;
        const count = (value: unknown) => (typeof value === "number" ? value : null);
        changes.push({
          file: details.file,
          created: details.created === true,
          added: count(details.added),
          removed: count(details.removed),
          patch: details.file === file && typeof details.patch === "string" ? details.patch : "",
          hidden: details.hidden === "binary" || details.hidden === "large" ? details.hidden : "",
        });
      }
      cursor = found.next;
      if (cursor === undefined) break;
    }
    return changes.reverse();
  }

  /** The folder of a thread, which must be there for its changes. */
  function changesFolder(id: string) {
    const { folder } = thread(id);
    if (!isFolder(folder)) throw new Error(`This thread's folder is missing: ${folder}`);
    return folder;
  }

  /** The folder completion looks in: a thread's, or a project's. */
  function folderOf({ thread: threadId, project: projectId }: Scope) {
    return threadId !== null ? thread(threadId).folder : project(projectId!).folder;
  }

  const stale = new Set<string>();
  harness.observeCommits({
    // Called for every stored commit, where nothing may call the engine: the rows are brought up after it.
    advance({ changes }) {
      for (const stored of changes) {
        // A run begins and ends with a prompt: placed, then answered or given up.
        if (stored.type !== "submission" || stored.value.status === "queued") continue;
        const id = String(stored.value.conversationId);
        if (!threads.has(id) || stale.has(id)) continue;
        stale.add(id);
        queueMicrotask(() => {
          stale.delete(id);
          sync(id).catch((error) => {
            if (!closed) log("thread", id, error);
          });
        });
      }
    },
    end() {},
  });
  for (const row of threads.values()) if (busy(row.state)) await sync(row.id);
  await leftCommands;
  // Goes on with the replies the last process left unfinished.
  harness.resume();

  const engine: Engine = {
    projects: () => [...projects.values()].sort((a, b) => a.name.localeCompare(b.name)).map(projectOf),

    createProject: (input) =>
      change(async () => {
        const check = () => checked("", input.name ?? "", input.folder ?? "");
        createFolder(check().folder!);
        // Again, now that the folder is there: the disk may take it for another project's, spelled in other letters.
        const { name, folder } = check();
        const row = new ProjectRow(String(lastProject + 1), name!, folder!, false, [], false);
        lastProject += 1;
        await commit((tx) => storeProject(tx, row));
        keepProject(row);
        return projectOf(row);
      }),

    updateProject: (id, input) =>
      change(async () => {
        const row = project(id);
        const { name, folder } = checked(id, input.name, input.folder);
        const { disallow } = input;
        const next = new ProjectRow(
          id,
          name ?? row.name,
          folder ?? row.folder,
          false,
          disallow === undefined ? row.allowed : row.allowed.filter((command) => !disallow.includes(command)),
          input.allowAll ?? row.allowAll,
        );
        await commit((tx) => storeProject(tx, next));
        keepProject(next);
        return projectOf(next);
      }),

    deleteProject: (id) =>
      change(async () => {
        const row = project(id);
        const next = new ProjectRow(id, row.name, row.folder, true, row.allowed, row.allowAll);
        const archived: ThreadRow[] = [];
        for (const thread of threads.values()) {
          if (thread.project !== id || thread.archived) continue;
          const copy = thread.copy();
          copy.archived = true;
          archived.push(copy);
        }
        await commit(async (tx) => {
          await storeProject(tx, next);
          for (const thread of archived) await storeThread(tx, thread);
        });
        keepProject(next);
        for (const thread of archived) keepThread(thread);
      }),

    threads(filter) {
      const archived = filter?.archived === true;
      const rows: ThreadRow[] = [];
      for (const row of threads.values()) {
        if (row.archived !== archived || (filter?.project !== undefined && row.project !== filter.project)) continue;
        rows.push(row);
      }
      return rows
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.activity - a.activity || Number(b.id) - Number(a.id))
        .map(threadOf);
    },

    worktree: async (id, prompt) => newWorktree(project(id).folder, prompt),

    async issues(id) {
      const { folder } = project(id);
      if (!isFolder(folder)) throw new Error(`This project's folder is missing: ${folder}`);
      return issuesOf(folder);
    },

    createThread: (input, worktree, key) => {
      if (key === undefined) return create(input, worktree);
      let creating = keyed.get(key);
      if (!creating) {
        keyed.set(key, (creating = create(input, worktree)));
        if (keyed.size > 100) keyed.delete(keyed.keys().next().value!);
      }
      return creating;
    },

    updateThread: (id, { title, pinned, archived, unread, model, effort }) =>
      change(async () => {
        const next = thread(id).copy();
        const asks = model !== undefined || effort !== undefined;
        if (model !== undefined) {
          next.provider = model.provider;
          next.model = model.id;
        }
        if (effort !== undefined) next.effort = effort;
        if (asks) {
          const known = providers
            .offered()
            .find((model) => model.provider === next.provider && model.id === next.model);
          if (!known) throw new Error("No such model.");
          if (!known.efforts.includes(next.effort)) throw new Error("That model does not have this effort.");
        }
        if (title !== undefined) {
          if (title.trim() === "") throw new Error("Enter a title.");
          next.title = title.trim();
        }
        if (pinned !== undefined) next.pinned = pinned;
        if (unread !== undefined) next.unread = unread;
        if (archived !== undefined) {
          if (!archived && projects.get(next.project)!.deleted) throw new Error("This thread's project was deleted.");
          next.archived = archived;
        }
        // The row and what the conversation asks with in one commit. A request that is under way keeps what it began with.
        await commit(async (tx) => {
          if (asks) {
            const agent = { model: { provider: next.provider, modelId: next.model }, thinkingLevel: next.effort };
            await configure(tx, Number(id) as ConversationId, agent);
          }
          await storeThread(tx, next);
        });
        keepThread(next);
        // A title set by hand is never overwritten.
        if (title !== undefined) untitled.delete(id);
        return threadOf(next);
      }),

    sent: (id, key) => change(() => taken(id, key)),

    send: (id, prompt, attachments = [], key) =>
      change(async () => {
        const next = thread(id).copy();
        if (key !== undefined && (await taken(id, key))) return;
        if (prompt.trim() === "") throw new Error("Enter a prompt.");
        // Refused before anything is stored, and nothing creates the folder again.
        if (!isFolder(next.folder)) throw new Error(`This thread's folder is missing: ${next.folder}`);
        const first = next.title === "";
        if (first) {
          next.title = shorten(prompt, 80);
          next.issues = issuesIn(prompt);
        }
        // A thread that waits for the user goes on waiting: the prompt is a follow-up. One that failed works again.
        if (next.state !== "waiting") next.state = "working";
        next.failure = null;
        next.activity = now();
        const conversation = await conversationOf(id);
        // The thread keeps the prompt as it was typed, and the model gets what it names, and what it was sent with.
        const { content, entry } = promptInput(prompt, await expand(next, prompt), uploads.take(id, attachments));
        // The prompt and the row in one commit, so that the row never says idle while a prompt waits for its reply.
        // A prompt that is queued stays queued when the work before it is stopped.
        await commit(async (tx) => {
          // What was handed to work that has ended is a follow-up again, also before that work's own `sync` has run:
          // the run this prompt starts would otherwise take it in with the prompt, all at once.
          const conversationId = Number(id) as ConversationId;
          if (!(await tx.doc(LiveDoc, conversationId)).run) {
            for (const item of (await tx.doc(InboxDoc, conversationId)).items) {
              if (item.mode === "steer") item.mode = "followUp";
            }
          }
          const input = { type: "input", content, onAbort: "keep", entry, requestId: key } as const;
          next.pending = [...next.pending, Number(await conversation.admit(tx, input))];
          await storeThread(tx, next);
        });
        keepThread(next);
        if (first) untitled.set(id, { prompt, asked: false });
      }),

    // pi-durable can withdraw a queued input, and no more. To replace its text, or to hand it to the work under way,
    // the engine writes pi-durable's own document of the queue, in one commit: the next step of the work reads the
    // text and the mode of an item there, and nowhere else. Like every change, these wait for the ones before
    // them: a prompt that was sent first is in the queue first.
    editFollowUp: (id, followUp, prompt, attachments = []) =>
      change(async () => {
        const row = thread(id);
        if (prompt.trim() === "") throw new Error("Enter a prompt.");
        const got = await expand(row, prompt);
        const added = uploads.take(id, attachments);
        await commit(async (tx) => {
          const { items } = await tx.doc(InboxDoc, Number(id) as ConversationId);
          const item = items.find((item) => Number(item.id) === followUp);
          if (!item || item.mode === "write") throw new Error(followUpSent);
          // What it was sent with stays: the parts of its content after the text, in the order of its attachments.
          const parts = Array.isArray(item.content) ? item.content.slice(1) : [];
          const kept = ((item.entry?.data as Prompt | undefined)?.attachments ?? []).map((shown, index) => ({
            part: parts[index]!,
            shown,
          }));
          if (kept.length + added.length > mostAttached) {
            throw new Error(`A prompt takes at most ${mostAttached} attachments.`);
          }
          const { content, entry } = promptInput(prompt, got, [...kept, ...added]);
          // The whole item and not its fields: a change of the content alone does not say that files are in it (`onWire`).
          const { entry: _, ...rest } = item;
          items[items.indexOf(item)] = { ...rest, content, ...(entry && { entry }) };
        });
      }),

    async removeFollowUp(id, followUp) {
      await change(async () => {
        thread(id);
        // Only what waits in this thread's queue: the id alone would name a prompt of any thread.
        const inbox = await harness.snapshot(InboxDoc, Number(id) as ConversationId, context);
        const queued = inbox?.items.some((item) => Number(item.id) === followUp && item.mode !== "write") === true;
        const submission = queued ? await harness.submission(followUp as SubmissionId, context) : undefined;
        if ((await submission?.abort(context)) !== "aborted") throw new Error(followUpSent);
      });
      // The row no longer waits for its reply.
      await sync(id);
    },

    sendFollowUps: (id) =>
      change(async () => {
        thread(id);
        await commit(async (tx) => {
          const conversation = Number(id) as ConversationId;
          // Without work under way they would wait for the next prompt, as they do now.
          if (!(await tx.doc(LiveDoc, conversation)).run) throw new Error("This thread is not working.");
          for (const item of (await tx.doc(InboxDoc, conversation)).items) {
            if (item.mode === "followUp") item.mode = "steer";
          }
        });
      }),

    async stop(id) {
      thread(id);
      // After the changes that were asked for before it, without holding up the ones after it while the work ends.
      await change(async () => {});
      const conversation = Number(id) as ConversationId;
      const at = now();
      const ran = (await harness.snapshot(LiveDoc, conversation, context))?.run !== undefined;
      await (await conversationOf(id)).abort(context);
      // The reply keeps when it was stopped, after what there is of it. Not when nothing ran, nor when the next work
      // has begun meanwhile, whose reply it would be in.
      if (ran) {
        await change(() =>
          commit(async (tx) => {
            const live = await tx.doc(LiveDoc, conversation);
            if (live.run || live.runFailure?.reason !== "aborted") return;
            await tx.appendEntry(StoppedEntry, conversation, { data: { at } });
          }),
        );
      }
      // The row says stopped before the caller goes on.
      await sync(id);
    },

    // pi-durable's `continue`: a run without a prompt, on the thread as it is: Resume after a stop, and Retry after a
    // failure. A stop left a context that ends in the prompt or in the results of calls, those that the stop cut off
    // saying that they were aborted, with the output they had; what the model had written of an answer that was cut
    // off or failed is not in it. So the model answers from there.
    resume: (id) =>
      change(async () => {
        const next = thread(id).copy();
        if (!isFolder(next.folder)) throw new Error(`This thread's folder is missing: ${next.folder}`);
        const conversation = await conversationOf(id);
        await commit(async (tx) => {
          const live = await tx.doc(LiveDoc, conversation.id);
          if (live.run || !resumable(live.runFailure?.reason)) throw new Error(notResumable);
          // pi-durable places the oldest follow-up with a continue, under which it would be answered in place of the
          // reply that was stopped. Out of the queue while the continue is admitted, they are placed after that reply,
          // one at a time, as after any other. Their text, their places and their ids are as they were.
          const { items } = await tx.doc(InboxDoc, conversation.id);
          const queued = JSON.parse(JSON.stringify(items)) as typeof items;
          // What was handed to the stopped work is a follow-up again, also before the stop's own `sync` has run.
          for (const item of queued) if (item.mode === "steer") item.mode = "followUp";
          items.splice(0, items.length);
          next.pending = [...next.pending, Number(await conversation.admit(tx, { type: "continue" }))];
          items.push(...queued);
          await tx.appendEntry(ResumedEntry, conversation.id, { data: { at: now() } });
          next.state = "working";
          next.failure = null;
          next.activity = now();
          await storeThread(tx, next);
        });
        keepThread(next);
      }),

    decide: (id, permission, decision) =>
      change(async () => {
        const row = thread(id);
        // Only what waits in this thread: the id alone would name an entry of any thread, and one that was answered.
        const waits = row.waiting.find((one) => one.kind === "permission" && one.entry === permission && !one.declined);
        if (!waits) throw new Error(notWaiting);
        const next = row.copy();
        // A declined call stays on the list, marked, until its task ends: the gate reads that first.
        next.waiting =
          decision === "decline"
            ? row.waiting.map((one) =>
                one === waits
                  ? { kind: one.kind, task: one.task, key: one.key, entry: one.entry, declined: true }
                  : one,
              )
            : row.waiting.filter((one) => one !== waits);
        let project: ProjectRow | undefined;
        let delivered = false;
        await commit(async (tx) => {
          const conversation = Number(id) as ConversationId;
          await settle(tx, next);
          if (decision === "always") {
            // The command that was shown, from the entry that showed it.
            const asked = (await tx.entry(PermissionEntry, permission as EntryId))?.data;
            const allows = projects.get(row.project);
            if (asked?.tool !== "bash" || asked.command === undefined) {
              throw new Error("Only a command can be allowed for good.");
            }
            if (!allows || allows.deleted) throw new Error("This thread's project was deleted.");
            const command = asked.command.trim();
            if (!allows.allowed.includes(command)) {
              project = new ProjectRow(
                allows.id,
                allows.name,
                allows.folder,
                false,
                [...allows.allowed, command],
                allows.allowAll,
              );
            }
          }
          // The answer wakes the call, in the commit that records it. A call that has ended takes none: the row then
          // lets go of it, and nothing else is stored.
          delivered = (await tx.signal(waits.task as TaskId, Answer, waits.key, { decision })) === "delivered";
          if (delivered) {
            await tx.appendEntry(DecisionEntry, conversation, { data: { permission, decision } });
            if (project) await storeProject(tx, project);
          }
          await storeThread(tx, next);
        });
        keepThread(next);
        if (!delivered) throw new Error(notWaiting);
        if (project) keepProject(project);
      }),

    answer: (id, question, { option, text }) =>
      change(async () => {
        const row = thread(id);
        // Only what waits in this thread: the id alone would name an entry of any thread, and one that was answered.
        const waits = row.waiting.find((one) => one.kind === "question" && one.entry === question);
        if (!waits) throw new Error(notAsked);
        const next = row.copy();
        next.waiting = row.waiting.filter((one) => one !== waits);
        let delivered = false;
        await commit(async (tx) => {
          const conversation = Number(id) as ConversationId;
          await settle(tx, next);
          checkAnswer((await tx.entry(QuestionEntry, question as EntryId))!.data.options, { option, text });
          // The answer wakes the call, in the commit that records it. A call that has ended takes none: the row then
          // lets go of it, and nothing else is stored.
          delivered = (await tx.signal(waits.task as TaskId, Answered, waits.key, { option, text })) === "delivered";
          if (delivered) await tx.appendEntry(AnswerEntry, conversation, { data: { question, option, text } });
          await storeThread(tx, next);
        });
        keepThread(next);
        if (!delivered) throw new Error(notAsked);
      }),

    async changeAnswer(id, question, answer) {
      const row = thread(id);
      project(row.project);
      if (!isFolder(row.folder)) throw new Error(`This thread's folder is missing: ${row.folder}`);
      const conversation = await conversationOf(id);
      /**
       * The question, whether it was answered, and where its round ends: at the last result of the calls that were made
       * with it, or at the answer to another question of the round that was changed since.
       */
      const look = async () => {
        let asks: QuestionAsk | undefined;
        let answered = false;
        let at: EntryId | undefined;
        let cursor: Cursor | undefined;
        do {
          const query = { minEntryId: question as EntryId, order: "ascending" } as const;
          const page = await conversation.entries(query, 100, cursor, context);
          for (const entry of page.items) {
            if (Number(entry.id) === question && entry.kind === QuestionEntry.kind) asks = entry.data as QuestionAsk;
            if (!asks) throw new Error("There is no such question in this thread.");
            const answers = entry.kind === AnswerEntry.kind ? (entry.data as QuestionAnswer).question : undefined;
            if (answers === question) answered = true;
            else if (answers !== undefined || entry.kind === ToolResultEntry.kind) at = entry.id;
            if (entry.kind === AssistantEntry.kind) return { asks, answered, at };
          }
          cursor = page.next;
        } while (cursor !== undefined);
        if (!asks) throw new Error("There is no such question in this thread.");
        return { asks, answered, at };
      };
      const { asks, answered } = await look();
      if (!answered) throw new Error("This question was not answered.");
      checkAnswer(asks.options, answer);
      // Two threads would work in one folder, one of them on an answer that no longer holds. Once it is stopped, every
      // call that was made with the question has its result.
      if (busy(row.state)) await engine.stop(id);
      const { at } = await look();
      const model = { provider: row.provider, id: row.model };
      const given = { question, option: answer.option, text: answer.text };
      const from = { thread: row, at: at!, asks, answer: given };
      const made = await createIn(row.folder, row.project, model, row.effort, from);
      // The old one may not have got its title yet: the new one then gets its own.
      const first = untitled.get(id);
      if (first) untitled.set(made.id, { prompt: first.prompt, asked: false });
      // Not in the commit that creates the thread, where pi-durable takes nothing in. A host that is killed between the
      // two leaves the thread with its new answer, which waits for a prompt.
      return change(async () => {
        const next = thread(made.id).copy();
        const fork = await conversationOf(made.id);
        await commit(async (tx) => {
          next.pending = [Number(await fork.admit(tx, { type: "continue" }))];
          next.state = "working";
          await storeThread(tx, next);
        });
        keepThread(next);
        return threadOf(next);
      });
    },

    async watch(id, options) {
      thread(id);
      const from = options?.from;
      const conversation = await conversationOf(id);
      let watch = await conversation.watch(context, from === undefined ? undefined : { from: from as EntryId });
      let view = onWire(watch.value) as ThreadView;
      // The newest entries that fit. The client loads the ones before them, as the ones before any window.
      const fit = fitting(view.entries.toReversed());
      if (fit < view.entries.length) {
        await watch.stop();
        watch = await conversation.watch(context, { from: view.entries.at(-fit)!.id });
        view = onWire(watch.value) as ThreadView;
      }
      // Paths that repeat are sent once and then by a number, which the encoder counts for this watch alone.
      const wire = encoder();
      const { folder } = thread(id);
      const unwatch = isFolder(folder) ? watchFolder(folder, home, () => folderChanged(folder)) : () => {};
      return {
        view,
        start(listener) {
          watch.start(async (call) => {
            if (call.kind === "value") {
              await listener({ view: call.value, ops: wire.encode(opsOnWire(call.ops)) });
            }
          });
        },
        stop: async () => {
          unwatch();
          await watch.stop();
        },
      };
    },

    async entries(id, { minEntryId, maxEntryId, order }, limit) {
      thread(id);
      const query = {
        minEntryId: minEntryId as EntryId | undefined,
        maxEntryId: maxEntryId as EntryId | undefined,
        order,
      };
      const page = await (await conversationOf(id)).entries(query, limit, undefined, context);
      const items = page.items.map(onWire) as EntryRecord[];
      const fit = fitting(items);
      // Cut short, it says that there are more, which the client asks for from the last one it got.
      return fit === items.length ? { ...page, items } : { items: items.slice(0, fit), next: page.next ?? {} };
    },

    async upload(id, name, bytes) {
      const { provider, model } = thread(id);
      return uploads.add(id, name, bytes, imageLimits(models.getModel(provider, model)));
    },

    async attachment(id, entryId, image) {
      thread(id);
      const at = entryId as EntryId;
      const page = await (
        await conversationOf(id)
      ).entries({ minEntryId: at, maxEntryId: at, order: "ascending" }, 1, undefined, context);
      const entry = page.items[0];
      const message = entry?.kind === PromptEntry.kind ? entry.model?.[0] : undefined;
      if (message?.role !== "user" || typeof message.content === "string") return undefined;
      return message.content.filter((part) => part.type === "image")[image];
    },

    picture: (id, path) => picture(thread(id).folder, home, path),

    files: (scope, query) => filesOf(folderOf(scope), home, query),

    commands: (scope) => ({
      commands: commandsOf(home),
      skills: skillsOf(folderOf(scope), home).map((skill) => ({ name: skill.name, description: skill.description })),
    }),

    changes: (id) => folderChanges(changesFolder(id), home, () => ownChanges(id)),

    changesFile: (id, path) => folderFile(changesFolder(id), home, path, (file) => ownChanges(id, file)),

    branch: (id) => branchOf(changesFolder(id)),

    review: (id, path, marked, reviewed) =>
      change(async () => {
        thread(id);
        await commit(async (tx) => {
          // Only the result of a write or an edit of this file in this thread: the id alone would name any entry.
          const entry = await entryOf(tx, id, marked);
          const result = entry?.model?.[0] as ToolResultMessage | undefined;
          const details = result?.details as Record<string, unknown> | undefined;
          if (
            entry?.kind !== ToolResultEntry.kind ||
            result?.role !== "toolResult" ||
            (result.toolName !== "write" && result.toolName !== "edit") ||
            result.isError ||
            details?.file !== path
          ) {
            throw new Error("This is not a change of that file in this thread.");
          }
          await tx.appendEntry(ReviewedEntry, Number(id) as ConversationId, {
            data: { path, change: marked, reviewed },
          });
        });
      }),

    tick: (id, reply, box, ticked) =>
      change(async () => {
        thread(id);
        await commit(async (tx) => {
          const conversation = Number(id) as ConversationId;
          // Only a prompt of this thread: the id alone would name any entry.
          const entry = await entryOf(tx, id, reply);
          const message = entry?.model?.[0] as { role?: string } | undefined;
          if ((entry?.kind !== "pi.user" && entry?.kind !== "slk.prompt") || message?.role !== "user") {
            throw new Error("This is not a reply of this thread.");
          }
          // While a run works, the reply that is written is the last prompt's: one with a prompt after it has ended.
          if ((await tx.doc(LiveDoc, conversation)).run) {
            let ended = false;
            for (let cursor: Cursor | undefined, more = true; more && !ended;) {
              const page = await tx.scanEntries(
                { conversationId: conversation, minEntryId: (reply + 1) as EntryId, order: "ascending" },
                100,
                cursor,
              );
              ended = page.items.some((item) => item.kind === "pi.user" || item.kind === "slk.prompt");
              cursor = page.next;
              more = cursor !== undefined;
            }
            if (!ended) throw new Error("A reply that is being written cannot be ticked.");
          }
          await tx.appendEntry(TickedEntry, conversation, { data: { reply, box, ticked } });
        });
      }),

    paths: (id, paths) => filesIn(thread(id).folder, home, paths),

    subscribeFolders(listener) {
      folderListeners.add(listener);
      return () => void folderListeners.delete(listener);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    asked: (id) => thread(id).waiting.findLast((one) => one.kind === "permission" && !one.declined)?.entry,
    doing: (id) => running.get(id)?.values().next().value,
    step: (id) => steps.get(id),

    subscribeDoing(listener) {
      doingListeners.add(listener);
      return () => void doingListeners.delete(listener);
    },

    async close() {
      closed = true;
      closing.abort();
      // The changes that are under way are stored first.
      await last;
      await harness.close(context);
    },
  };
  return engine;
}
