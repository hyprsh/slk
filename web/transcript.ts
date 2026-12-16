// A thread's view as the document that is shown: its prompts and its replies in order, with a marker where earlier
// entries can be loaded and where entries were missed. Without the DOM and without React.
import type {
  Attachment,
  Decision,
  Hidden,
  PermissionAsk,
  PermissionDecision,
  QuestionAnswer,
  QuestionAsk,
  Resumed,
  Reviewed,
  Ticked,
  Stopped,
} from "../host/contract.ts";
import {
  type AnswerPart,
  answerOf,
  type Gap,
  liveOf,
  type RunningCall,
  runningCallsOf,
  type ToolCall,
  type ToolResult,
  type TranscriptItem,
  type TranscriptView,
  toolResultOf,
} from "./sync.ts";

/**
 * A prompt: a heading of the document. `first` when it is the thread's first one, and not only the first one loaded.
 * `text` is what the user typed. A prompt that names something (the entry `slk.prompt`) has
 * `got`, what the model got for it, which tells what of the prompt's names led to something (web/references.tsx).
 */
export type Prompt = {
  kind: "prompt";
  key: string;
  text: string;
  at: number;
  first: boolean;
  got?: string;
  /** What it was sent with. */
  attachments?: Attachment[];
};

/**
 * A permission that a call asked for: what it asked, as the thread's entry `slk.permission`
 * holds it, the id of that entry, which an answer names, and the answer once there is one, from the entry
 * `slk.decision`.
 */
type Permission = { id: number; ask: PermissionAsk; decision: Decision | undefined };

/**
 * A question that a call of `ask_user` asked: what it asked, as the thread's entry `slk.question` holds it, the id of
 * that entry, which an answer names, and the answer once there is one, from the entry `slk.answer`.
 */
type Question = { id: number; ask: QuestionAsk; answer: QuestionAnswer | undefined };

/**
 * A call of a tool and what it came to. `pending` until it runs: while the model still writes it, and while it waits
 * its turn. Then `running`, with the end of its `output` so far and how many lines before that were `dropped`, and at
 * last `done` or `failed`, with its `result`. A call that never got a result failed.
 *
 * A call that asked for a `permission` is `waiting` until the user answers, and `declined` when the answer was no, or
 * when its reply ended before there was an answer. Allowed, it is a call like any other. A call that asked a
 * `question` is `waiting` until it has its result, and `failed` when its reply ended without one.
 */
export type Call = ToolCall & {
  state: "pending" | "waiting" | "running" | "done" | "failed" | "declined";
  result: ToolResult | undefined;
  output: string;
  dropped: number;
  permission: Permission | undefined;
  question: Question | undefined;
};

/**
 * A part of a reply: a text, as Markdown, the calls of tools that the agent made one after the other without a text
 * between them, or a call that asked a question, which is a card of its own. `took` is how long the calls took, in
 * milliseconds, from the end of the answer that made the first one to the last result, once every call has its result.
 */
export type Part =
  | { kind: "text"; text: string }
  | { kind: "activity"; calls: readonly Call[]; took: number | undefined }
  | { kind: "question"; call: Call };

/**
 * A file that a reply's writes and edits changed, for its card: its path as their results name
 * it, the lines they added and removed (`null` when one of them was not counted), and each change in order: the id of
 * its result's entry, its patch, and why it is not shown. `last` is the id of the thread's last change of the file that
 * the client has, at which a mark is made, and `reviewed` whether the file's newest mark says so at that change: a
 * later change, in this reply or another, makes it unreviewed.
 */
export type ReplyFile = {
  path: string;
  added: number | null;
  removed: number | null;
  changes: readonly { id: number; patch: string; hidden: Hidden }[];
  last: number;
  reviewed: boolean;
};

/**
 * A reply: everything the agent did between two prompts, as `parts` in order. `text` is what it wrote, as Markdown.
 * `writing` while the thread works on it; `stopped` and `failed` keep what there was. `at` is when it ended, or was
 * stopped, and `took` how long it ran from its prompt, in milliseconds, once an answer of it or its stop is stored: a
 * reply that was stopped and resumed ran until the stop and again from the resume. `error` is the provider's message
 * of a reply whose last answer failed. `files` are the files its writes and edits changed. `ticks` are its boxes that
 * were ticked or unticked, by their place: as the newest entry of each says, and how many entries each has.
 */
export type Reply = {
  kind: "reply";
  key: string;
  text: string;
  parts: readonly Part[];
  files: readonly ReplyFile[];
  ticks: Ticks;
  state: "writing" | "done" | "stopped" | "failed";
  at: number | undefined;
  took: number | undefined;
  error?: string;
};

/** Where the entries before the oldest one the client has can be loaded, and where entries are missing. */
type Earlier = { kind: "earlier"; key: string };
type Missed = { kind: "gap"; key: string; gap: Gap };

type Item = Prompt | Reply | Earlier | Missed;
export type Document = { items: readonly Item[]; prompts: readonly Prompt[] };

/**
 * One answer of the model: its texts and its tool calls in order, when it ended, whether it was cut off, and whether
 * it is the first after a resume, where a line of calls begins anew: the time the reply sat stopped is no call's.
 */
type Answer = { parts: readonly AnswerPart[]; ended: number | undefined; cut: boolean; resumed: boolean };
/**
 * A reply while it is put together: its answers, the result of each of their calls, and whether it is among the
 * items yet. A result belongs to a call of the newest answer that made one with its id: a provider may give a later
 * call the id of an earlier one. So do a permission and a question: the newest that was asked for a call. How long it ran is `ran`
 * until its last stop, and from `since`, when its prompt was sent or it was resumed; `stopped` while nothing ran since
 * its last stop, and `resumed` until the first answer after a resume.
 */
type Draft = {
  reply: Reply;
  answers: Answer[];
  results: Map<ToolCall, ToolResult>;
  permissions: Map<ToolCall, Permission>;
  questions: Map<ToolCall, Question>;
  files: Map<string, Omit<ReplyFile, "path" | "last" | "reviewed"> & { changes: ReplyFile["changes"][number][] }>;
  shown: boolean;
  ran: number;
  since: number;
  stopped: boolean;
  resumed: boolean;
};

/** The texts of a prompt, joined. */
function textOf(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") return content;
  let text = "";
  for (const part of content) if (part.type === "text") text += part.text ?? "";
  return text;
}

/**
 * The call as it is shown, by the call as the model wrote it: the same one until something of it changes. A call
 * without a result is kept twice, as it is while the thread works and as it is once nothing is under way: the last
 * reply of a thread that works is put together both ways.
 */
const shown = new WeakMap<ToolCall, Call>();
const unanswered = new WeakMap<ToolCall, Call>();
function callOf(
  call: ToolCall,
  result: ToolResult | undefined,
  permission: Permission | undefined,
  question: Question | undefined,
  running: RunningCall | undefined,
  live: boolean,
): Call {
  // Not allowed: the answer was no, or there is none. Such a call did not run, whatever its result says of its end.
  const refused = permission !== undefined && (permission.decision ?? "decline") === "decline";
  let state: Call["state"];
  if (result) state = !result.failed ? "done" : refused ? "declined" : "failed";
  else if (permission?.decision === "decline") state = "declined";
  else if (question) state = live ? "waiting" : "failed";
  else if (running?.running) state = "running";
  // Without a result, and nothing is under way that could bring one: stopped, or lost with the host.
  else if (refused) state = live ? "waiting" : "declined";
  else state = live ? "pending" : "failed";
  const output = running?.output ?? "";
  const dropped = running?.dropped ?? 0;
  const kept = result || live ? shown : unanswered;
  const known = kept.get(call);
  if (
    known &&
    known.state === state &&
    known.result === result &&
    known.permission === permission &&
    known.question === question &&
    known.output === output &&
    known.dropped === dropped
  )
    return known;
  const next = { ...call, state, result, output, dropped, permission, question };
  kept.set(call, next);
  return next;
}

/**
 * The permission that an entry asks for, as the same object for the same entry and the same answer: `decided` is the
 * entry that answers it, if there is one.
 */
const undecided = new WeakMap<object, Permission>();
const decided = new WeakMap<object, Permission>();
function permissionOf(asks: { id: number; data?: unknown }, answer: { data?: unknown } | undefined): Permission {
  const kept = answer ? decided : undecided;
  let permission = kept.get(answer ?? asks);
  if (!permission) {
    permission = {
      id: asks.id,
      ask: asks.data as PermissionAsk,
      decision: (answer?.data as PermissionDecision | undefined)?.decision,
    };
    kept.set(answer ?? asks, permission);
  }
  return permission;
}

/** The question that an entry asks, as the same object for the same entry and the same answer, as above. */
const unasked = new WeakMap<object, Question>();
const answered = new WeakMap<object, Question>();
function questionOf(asks: { id: number; data?: unknown }, answer: { data?: unknown } | undefined): Question {
  const kept = answer ? answered : unasked;
  let question = kept.get(answer ?? asks);
  if (!question) {
    question = {
      id: asks.id,
      ask: asks.data as QuestionAsk,
      answer: answer?.data as QuestionAnswer | undefined,
    };
    kept.set(answer ?? asks, question);
  }
  return question;
}

/**
 * The parts of a reply, from its answers: the texts, each in its place, and between them the calls, where calls that
 * follow each other without a text between them are one part. `live` while the thread works on the reply, with the
 * calls of the round that is under way in `running`, which are calls of the last answer.
 *
 * A call that asked for a permission begins a part of its own, unless the calls before it asked too: its card stands
 * where the thread came to wait, after the line of what ran before it and over the line of what runs from there on.
 * A call that asked a question is a part of its own, its card, where it stands among the calls.
 */
function partsOf(
  answers: readonly Answer[],
  results: ReadonlyMap<ToolCall, ToolResult>,
  permissions: ReadonlyMap<ToolCall, Permission>,
  questions: ReadonlyMap<ToolCall, Question>,
  running: readonly RunningCall[],
  live: boolean,
): Part[] {
  const parts: Part[] = [];
  /** The calls of the part that is being put together, and when the first of them was made. */
  let calls: Call[] | undefined;
  let began: number | undefined;
  const close = () => {
    if (!calls) return;
    // Calls of one answer run at the same time, so the last result is not always the last call's.
    const ended = began !== undefined && calls.every((call) => call.result);
    const last = ended ? Math.max(...calls.map((call) => call.result!.at)) : 0;
    parts.push({ kind: "activity", calls, took: ended ? Math.max(0, last - began!) : undefined });
    calls = undefined;
  };
  for (const answer of answers) {
    if (answer.resumed) close();
    for (const part of answer.parts) {
      if (typeof part === "string") {
        const text = part.trim();
        if (text === "") continue;
        close();
        const before = parts.at(-1);
        // Two texts without a call between them: of one answer, or of one that was stopped and the one that went on.
        if (before?.kind === "text") parts[parts.length - 1] = { kind: "text", text: `${before.text}\n\n${text}` };
        else parts.push({ kind: "text", text });
      } else {
        const permission = permissions.get(part);
        const question = questions.get(part);
        const now = answer === answers.at(-1) ? running.find((slot) => slot.call === part.id) : undefined;
        const call = callOf(part, results.get(part), permission, question, now, live);
        if (question) {
          close();
          parts.push({ kind: "question", call });
          continue;
        }
        if (permission && calls?.some((call) => !call.permission)) close();
        if (!calls) began = answer.ended;
        calls ??= [];
        calls.push(call);
      }
    }
  }
  close();
  return parts;
}

/**
 * What a write or an edit that did not fail changed, as its result says it. Nothing for another
 * tool, and for a result stored before the host named the file.
 */
function changeOf(entry: { kind: string; model?: readonly unknown[] }) {
  if (entry.kind !== "pi.tool-result") return;
  const message = entry.model![0] as { toolName?: string; isError: boolean; details?: Record<string, unknown> };
  const details = message.details;
  if ((message.toolName !== "write" && message.toolName !== "edit") || message.isError) return;
  if (typeof details?.file !== "string") return;
  return {
    file: details.file,
    added: details.added as number | null,
    removed: details.removed as number | null,
    patch: (details.patch as string | undefined) ?? "",
    hidden: (details.hidden as Hidden | undefined) ?? "",
  };
}

/** Whether two lists of a reply's files show the same. */
export const sameFiles = (a: readonly ReplyFile[], b: readonly ReplyFile[]) =>
  a.length === b.length &&
  a.every((file, index) => {
    const other = b[index]!;
    return (
      file.path === other.path &&
      file.last === other.last &&
      file.reviewed === other.reviewed &&
      file.changes.length === other.changes.length &&
      file.changes.every((change, at) => change.id === other.changes[at]!.id)
    );
  });

/** A reply's boxes that were ticked or unticked. */
export type Ticks = Readonly<Record<number, { ticked: boolean; count: number }>>;
/** Whether two replies' ticks are the same. */
export const sameTicks = (a: Ticks, b: Ticks) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([box, { ticked, count }]) => b[+box]?.ticked === ticked && b[+box]?.count === count);

/** What the agent wrote in a reply, as one piece of Markdown: what a reader copies. */
const proseOf = (parts: readonly Part[]) =>
  parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n");

/** Whether two lists of parts show the same: the same texts, and the same calls in the same state. */
export const sameParts = (a: readonly Part[], b: readonly Part[]) =>
  a.length === b.length &&
  a.every((part, index) => {
    const other = b[index]!;
    if (part.kind === "text") return other.kind === "text" && other.text === part.text;
    if (part.kind === "question") return other.kind === "question" && other.call === part.call;
    return other.kind === "activity" && other.took === part.took && sameCalls(part.calls, other.calls);
  });
export const sameCalls = (a: readonly Call[], b: readonly Call[]) =>
  a.length === b.length && a.every((call, index) => call === b[index]);

/**
 * What the entries tell, by the list of them: a view whose entries did not change has the list it had. `last` is the
 * prompt at the end with the reply to it so far: what the thread is doing now belongs under it.
 */
const read = new WeakMap<readonly TranscriptItem[], { document: Document; last: Draft | undefined }>();

function readItems(entries: readonly TranscriptItem[]) {
  const known = read.get(entries);
  if (known) return known;
  const items: Item[] = [];
  const prompts: Prompt[] = [];
  /**
   * The reply to the last prompt. After a place where entries are not loaded there is none until the next prompt:
   * answers whose prompt is not there are not shown. They would be the end of a reply without its beginning, and
   * loading the beginning would change what is being read above the place it is read at.
   */
  let draft: Draft | undefined;
  const drafts: Draft[] = [];
  /** Of each file, the id of its last change, and its newest reviewed mark. */
  const lastChange = new Map<string, number>();
  const marks = new Map<string, Reviewed>();
  /** Of each reply, by its prompt's entry, its boxes that were ticked or unticked. */
  const ticks = new Map<number, Record<number, { ticked: boolean; count: number }>>();
  /** Entries seen so far by id, for O(1) permission/question resolution. */
  const byId = new Map<number, Extract<TranscriptItem, { kind: "entry" }>["entry"]>();
  /** Whether every entry of the thread up to here is known. */
  let whole = true;
  for (const item of entries) {
    if (item.kind !== "entry") {
      whole = false;
      draft = undefined;
      items.push(
        item.kind === "earlier"
          ? { kind: "earlier", key: "earlier" }
          : { kind: "gap", key: `gap${item.after}`, gap: item },
      );
      continue;
    }
    const { entry } = item;
    byId.set(entry.id, entry);
    const message = entry.model?.[0];
    const change = changeOf(entry);
    if (change) lastChange.set(change.file, Number(entry.id));
    else if (entry.kind === "slk.reviewed") marks.set((entry.data as Reviewed).path, entry.data as Reviewed);
    else if (entry.kind === "slk.ticked") {
      const { reply, box, ticked } = entry.data as Ticked;
      if (!ticks.has(reply)) ticks.set(reply, {});
      const boxes = ticks.get(reply)!;
      boxes[box] = { ticked, count: (boxes[box]?.count ?? 0) + 1 };
    }
    if ((entry.kind === "pi.user" || entry.kind === "slk.prompt") && message?.role === "user") {
      const prompt: Prompt = {
        kind: "prompt",
        key: `p${entry.id}`,
        text: textOf(message.content),
        at: message.timestamp,
        first: whole && prompts.length === 0,
      };
      if (entry.kind === "slk.prompt") {
        prompt.got = prompt.text;
        prompt.text = (entry.data as { text: string }).text;
        prompt.attachments = (entry.data as { attachments?: Attachment[] }).attachments;
      }
      items.push(prompt);
      prompts.push(prompt);
      // The key is the prompt's, so that the reply that is being written and the one that is stored are the same.
      const reply: Reply = {
        kind: "reply",
        key: `r${prompt.key}`,
        text: "",
        parts: [],
        files: [],
        ticks: {},
        state: "done",
        at: undefined,
        took: undefined,
      };
      draft = {
        reply,
        answers: [],
        results: new Map(),
        permissions: new Map(),
        questions: new Map(),
        files: new Map(),
        shown: false,
        ran: 0,
        since: prompt.at,
        stopped: false,
        resumed: false,
      };
      drafts.push(draft);
    } else if (draft && entry.kind === "pi.assistant" && message?.role === "assistant") {
      if (!draft.shown) items.push(draft.reply);
      draft.shown = true;
      const cut = message.stopReason === "error" || message.stopReason === "aborted";
      // An answer that was cut off is replaced by the next one: the model does not get it, and writes its answer anew,
      // when it is asked again after a failure and when the reply is resumed after a stop.
      if (draft.answers.at(-1)?.cut) draft.answers.pop();
      const ended = message.timestamp + (message.durationMs ?? 0);
      draft.answers.push({ parts: answerOf(message), ended, cut, resumed: draft.resumed });
      draft.resumed = false;
      const { reply } = draft;
      reply.state = message.stopReason === "error" ? "failed" : message.stopReason === "aborted" ? "stopped" : "done";
      reply.error = message.errorMessage;
      reply.at = ended;
      // Of an answer that was stopped, only its stop tells how long the reply ran.
      reply.took = message.stopReason === "aborted" ? undefined : draft.ran + Math.max(0, ended - draft.since);
    } else if (draft && entry.kind === "slk.stopped") {
      // Where the user stopped the reply, also when nothing of it was stored. Once: a second stop stopped nothing.
      if (!draft.stopped) {
        const { at } = entry.data as Stopped;
        if (!draft.shown) items.push(draft.reply);
        draft.shown = true;
        draft.ran += Math.max(0, at - draft.since);
        draft.stopped = true;
        draft.reply.state = "stopped";
        draft.reply.at = at;
        draft.reply.took = draft.ran;
      }
    } else if (draft && entry.kind === "slk.resumed") {
      // A stop whose entry is missing (a host killed right after the stop) ran at least until its last answer.
      if (!draft.stopped) draft.ran += Math.max(0, (draft.reply.at ?? draft.since) - draft.since);
      draft.since = (entry.data as Resumed).at;
      draft.stopped = false;
      draft.resumed = true;
    } else if (draft) {
      /** Of the newest answer that made a call with this id, the first such call that has no result yet. */
      const callOf = (id: string) =>
        draft!.answers
          .findLast((answer) => answer.parts.some((part) => typeof part !== "string" && part.id === id))
          ?.parts.find(
            (part): part is ToolCall => typeof part !== "string" && part.id === id && !draft!.results.has(part),
          );
      const result = toolResultOf(item);
      if (result) {
        const call = callOf(result.call);
        if (call) draft.results.set(call, result);
        if (call && change) {
          let file = draft.files.get(change.file);
          if (!file) draft.files.set(change.file, (file = { added: 0, removed: 0, changes: [] }));
          file.added = file.added === null || change.added === null ? null : file.added + change.added;
          file.removed = file.removed === null || change.removed === null ? null : file.removed + change.removed;
          file.changes.push({ id: Number(entry.id), patch: change.patch, hidden: change.hidden });
        }
      } else if (entry.kind === "slk.permission") {
        const call = callOf((entry.data as PermissionAsk).call);
        if (call) draft.permissions.set(call, permissionOf(entry, undefined));
      } else if (entry.kind === "slk.decision") {
        // The answer to a permission of this reply: the call it was asked for is the one that holds it.
        const answered = (entry.data as PermissionDecision).permission;
        const asked = byId.get(answered);
        if (asked) {
          for (const [call, permission] of draft.permissions) {
            if (permission.id === answered) draft.permissions.set(call, permissionOf(asked, entry));
          }
        }
      } else if (entry.kind === "slk.question") {
        const call = callOf((entry.data as QuestionAsk).call);
        if (call) draft.questions.set(call, questionOf(entry, undefined));
      } else if (entry.kind === "slk.answer") {
        // The answer to a question of this reply: the call that asked it is the one that holds it.
        const askedId = (entry.data as QuestionAnswer).question;
        const asks = byId.get(askedId);
        if (asks) {
          for (const [call, question] of draft.questions) {
            if (question.id === askedId) draft.questions.set(call, questionOf(asks, entry));
          }
        }
      }
    }
    // Everything else is not part of the document: what only the model sees.
  }
  for (const { reply, answers, results, permissions, questions, files } of drafts) {
    reply.ticks = ticks.get(Number(reply.key.slice(2))) ?? reply.ticks;
    reply.parts = partsOf(answers, results, permissions, questions, [], false);
    reply.text = proseOf(reply.parts);
    reply.files = [...files].map(([path, file]) => {
      const last = lastChange.get(path)!;
      const mark = marks.get(path);
      return { path, ...file, last, reviewed: mark?.reviewed === true && mark.change === last };
    });
  }
  const result = { document: { items, prompts }, last: draft };
  read.set(entries, result);
  return result;
}

/** The prompts of a view: the same list until an entry is added. */
export const promptsOf = (view: TranscriptView) => readItems(view.items).document.prompts;

/**
 * The document of a view: what its entries tell, and under its last prompt what the thread is doing now: the reply
 * that is being written, or that the last one failed or was stopped.
 */
export function documentOf(view: TranscriptView): Document {
  const { document, last } = readItems(view.items);
  const live = liveOf(view);
  if (!last || !live) return document;
  let state: Reply["state"];
  let { answers } = last;
  if (live.run) {
    state = "writing";
    const written = live.generation?.message ? answerOf(live.generation.message) : [];
    if (written.some((part) => part !== "")) {
      // The new answer stands in place of one that was cut off.
      if (answers.at(-1)?.cut) answers = answers.slice(0, -1);
      answers = [...answers, { parts: written, ended: undefined, cut: false, resumed: last.resumed }];
    }
  } else if (live.runFailure && live.runFailure.reason !== "nothing_to_answer" && live.runFailure.reason !== "reset") {
    // Why the thread's last reply ended, which its last answer does not always tell: one that the host was stopped
    // under is stored like one that the user stopped.
    state = live.runFailure.reason === "aborted" ? "stopped" : "failed";
    // Unless it was stopped again after a resume, and that stop is not stored yet.
    if (last.reply.state === state && (state !== "stopped" || last.stopped)) return document;
  } else return document;
  const parts = partsOf(
    answers,
    last.results,
    last.permissions,
    last.questions,
    runningCallsOf(view),
    state === "writing",
  );
  // How long a stopped reply ran is known once its stop is stored, a moment after the work has ended.
  const took = state === "stopped" && !last.stopped ? undefined : last.reply.took;
  const reply: Reply = { ...last.reply, text: proseOf(parts), parts, state, took };
  // The reply is the last item when an answer of it or its stop is stored, and comes after the prompt when neither is.
  return {
    items: [...(last.shown ? document.items.slice(0, -1) : document.items), reply],
    prompts: document.prompts,
  };
}

/** How long something took, as the design writes it: "850 ms", "1.2s", "24s", "3m 5s", "1h 2m". */
export function took(ms: number): string {
  const clamped = Math.max(0, ms);
  if (clamped < 999.5) return `${Math.round(clamped)} ms`;
  if (clamped < 10_000) return `${+(clamped / 1000).toFixed(1)}s`;
  const seconds = Math.floor(clamped / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}
