// The composer, as the design's "Composer" has it: the field, under it the row with the model and the button that
// sends, and over it the follow-ups that wait while the agent works. The first paint needs none of it, so this file is
// a script of its own, which web/app.tsx loads after it.
//
// The field is an element the browser edits as plain text (`contenteditable="plaintext-only"`), without an editor
// library: typing, undo, paste and the on-screen keyboard are the browser's. Its text nodes
// are its only state, a line break is a "\n" in one of them, and React renders nothing into it. So references can be
// coloured later by ranges over those text nodes (the CSS Custom Highlight API), from `typed`, with no change here.
import { ArrowDown, ArrowUp, Check, ChevronDown, PenLine, Play, Plus, Square, X } from "lucide-react";
import {
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Effort, ModelChoice, Project, Thread } from "../host/contract.ts";
import { begun, go } from "./address.ts";
import { Connection } from "./connection.tsx";
import { IconButton, placeClass, QuietButton, RoundButton } from "./controls.tsx";
import type { Attached } from "./attach.tsx";
import type { Handle } from "./completion.tsx";
import { useMenus } from "./menus.ts";
import type { Reader } from "./reader.ts";
import { createStore, Lost, type OpenThread, questionsOf, queueOf, type Status, type Sync } from "./sync.ts";

/** The efforts, least first, as the list and the button name them. */
const efforts: Record<Effort, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};
const effortName = (effort: Effort) => efforts[effort];
const order = Object.keys(efforts) as Effort[];

/** The effort of a model that is nearest to the one wanted: that one, else the next one above it, else below it. */
function nearest(model: ModelChoice, wanted: Effort): Effort {
  const has = (effort: Effort) => model.efforts.includes(effort);
  const from = order.indexOf(wanted);
  return order.slice(from).find(has) ?? order.slice(0, from).findLast(has) ?? wanted;
}

// What is kept on the device. A browser may refuse to keep anything, or have no room for it: then it is kept as
// long as the page is.
const unkept = new Map<string, string>();
function kept(key: string): string | null {
  try {
    return unkept.get(key) ?? localStorage.getItem(key);
  } catch {
    return null;
  }
}
/** Keeps a text, or with an empty one nothing. */
function keep(key: string, text: string) {
  unkept.delete(key);
  try {
    if (text === "") localStorage.removeItem(key);
    else localStorage.setItem(key, text);
  } catch {
    if (text !== "") unkept.set(key, text);
  }
}

/** A model and an effort, as they are chosen for a thread that is started, in place of Settings' default. */
type Asks = { provider: string; id: string; effort: Effort };

/** Where the text of a field is kept: one for each thread, and one for the thread that is started in a project. */
const draftOf = (subject: string) => `slk-draft:${subject}`;

/**
 * A prompt of a thread whose answer was lost with the connection: it is back in the thread's draft, and the host may
 * have it. `key` is what it was sent under, and `files` the ids of those it was sent with. Kept with the draft, for a
 * page that is closed meanwhile.
 */
type LostPrompt = { key: string; text: string; files: string[] };
const lostOf = (subject: string) => `slk-lost:${subject}`;
const lostAt = (subject: string) => JSON.parse(kept(lostOf(subject)) ?? "null") as LostPrompt | null;

/**
 * The threads that are started, by their subjects (`project:1`): what one is asked with, whether it gets a worktree of
 * its own, and whether it is being created. Kept apart from the composer, which is gone while a page is shown: a worktree can take longer.
 */
type Start = { asks?: Asks; own?: boolean; creating?: boolean };
const starts = createStore<Readonly<Record<string, Start>>>({});
const setStart = (subject: string, start: Start) => starts.set({ ...starts.get(), [subject]: start });
const creating = (subject: string) => starts.get()[subject]?.creating === true;
/** What went wrong `at` a subject, until the next key. Kept here for the same reason. */
const problems = createStore<{ at: string; text: string } | undefined>(undefined);
/**
 * The composer on the screen, if there is one: what its field belongs to, and its text. A prompt goes on being sent
 * after the composer it was sent from is gone, and what comes back of it is for this one.
 */
let here:
  { subject: string; drafts: ReturnType<typeof createDrafts>; text(): string; show(text: string): void } | undefined;
/** The prompt that is being sent, after which the next one goes: one with files waits for them to be posted. */
let lastSent: Promise<unknown> | undefined;
/** Waits until there is a connection again, or there will be none, as after a sign-out. */
const reconnected = ({ status }: Sync) =>
  new Promise<void>((resolve) => {
    const look = () => {
      if (status.get() === "connecting") return;
      stop();
      resolve();
    };
    const stop = status.subscribe(look);
    look();
  });

/**
 * Keeps what is typed at the place it is turned to, a moment after the last key: writing the whole text for every key
 * would be work between two of them.
 */
function createDrafts(text: () => string) {
  let key: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    // A text of spaces and line breaks alone is no draft.
    if (key !== undefined) keep(key, /\S/.test(text()) ? text() : "");
  };
  return {
    /** Keeps what was typed where it belongs, now. */
    flush,
    /** Whether the field's text is a draft now: not while it is a follow-up that is edited. */
    turned: () => key !== undefined,
    /** The text changed. */
    touch() {
      clearTimeout(timer);
      timer = setTimeout(flush, 300);
    },
    /**
     * Turns to another place, and returns what is kept there. To none while the field holds a follow-up that is
     * edited, which is no draft.
     */
    turn(next: string | undefined) {
      flush();
      key = next;
      return next === undefined ? "" : (kept(next) ?? "");
    },
  };
}

/** The text of the field. After a line break at its end it holds one more "\n", for the empty last line. */
const textOf = (field: HTMLElement) => field.textContent ?? "";
/** What the field holds: nothing, spaces and line breaks alone, or a text that can be sent. */
function fillOf(field: HTMLElement) {
  const text = textOf(field);
  return text === "" || text === "\n" ? "empty" : /\S/.test(text) ? "text" : "blank";
}

/**
 * Puts a text into the field in place of what it holds, as one text node, with the caret after it if the field has
 * the keyboard. Not through the browser's editing, which makes an element of every line of a text that is inserted:
 * an undo does not bring back what was there.
 */
function put(field: HTMLElement, text: string) {
  field.textContent = text;
  if (document.activeElement === field) getSelection()?.selectAllChildren(field);
  if (document.activeElement === field) getSelection()?.collapseToEnd();
}

/**
 * Inserts a text at the caret through the browser's editing, so that an undo takes it out again. Line by line: a text
 * with a line break in it is inserted as an element for every line, and what is pasted with a line break at its end
 * leaves an element behind, in a field that is to hold text alone.
 */
function insert(text: string) {
  for (const [index, line] of text.replace(/\r\n?/g, "\n").split("\n").entries()) {
    if (index > 0) document.execCommand("insertLineBreak");
    if (line !== "") document.execCommand("insertText", false, line);
  }
}

/** The references' colour and completion (web/completion.tsx), loaded once the field's text has a `/` or an `@`. */
const completions = () => import("./completion.tsx");
/** What a prompt is sent with (web/attach.tsx), loaded with the first file, or for a draft that has some. */
const attachments = () => import("./attach.tsx");
const noFiles: readonly Attached[] = [];
type Script = Awaited<ReturnType<typeof attachments>>;

/** Where the pointer is a finger, the return key adds a line: an on-screen keyboard has no Shift. */
const touch = matchMedia("(pointer: coarse)");

/**
 * Keeps the frame above the on-screen keyboard. iOS does not make the page smaller for it: it lays the keyboard over
 * the page's foot and slides the page up under it. So the frame takes the height that is left (`--view-height`,
 * web/app.tsx), and the page is put back whenever it was slid.
 */
function useKeyboard() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const back = () => {
      if (scrollY > 0 || viewport.offsetTop > 0) scrollTo(0, 0);
    };
    const fit = () => {
      // Not while the page is zoomed, which makes the viewport smaller too, and not the height of no or less than
      // no pixels that iOS reports for a moment after a rotation.
      if (viewport.scale === 1 && viewport.height > 0 && innerHeight - viewport.height > 1) {
        root.style.setProperty("--view-height", `${viewport.height}px`);
        back();
      } else root.style.removeProperty("--view-height");
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", back);
    addEventListener("scroll", back);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", back);
      removeEventListener("scroll", back);
      root.style.removeProperty("--view-height");
    };
  }, []);
}

const noStore = () => () => {};
/** The follow-ups that wait on the host, which the thread's view holds: the same list until one of them changes. */
function useQueue(opened: OpenThread | undefined) {
  return useSyncExternalStore(opened?.subscribe ?? noStore, () => queueOf(opened?.get().view));
}
/** The questions that wait in the thread, oldest first, by the ids of their entries. */
function useQuestions(opened: OpenThread | undefined) {
  return useSyncExternalStore(opened?.subscribe ?? noStore, () => questionsOf(opened?.get().view));
}

const chip =
  "group-focus-within/tools:text-[12.5px] ml-auto min-w-0 shrink gap-2 px-[10px] py-[6px] text-[12px] leading-[18px] font-[450] text-mut aria-expanded:text-fg @phone:gap-1 @phone:py-[6px] @phone:pr-[6px] @phone:pl-2 @phone:text-[12.5px]";

/**
 * The button that names the model and the effort, and lists both (web/menu.tsx). Until the menus are loaded it is the
 * button alone, as the header's are.
 */
function Asked({
  models,
  model,
  effort,
  choose,
}: {
  models: readonly ModelChoice[];
  model: ModelChoice | undefined;
  effort: Effort | undefined;
  choose: (picked: { model?: ModelChoice; effort?: Effort }) => void;
}) {
  const { menus, button, ...handover } = useMenus();
  const says = {
    className: chip,
    "aria-label": "Choose model",
    "aria-description": model && effort ? `${model.name}, ${effortName(effort)} effort` : undefined,
  };
  const names = (
    <>
      <span className="truncate">{model ? model.name : models.length > 0 ? "Choose a model" : "No models"}</span>
      {model && effort && (
        <span className="flex items-center gap-2 whitespace-nowrap before:size-[2.5px] before:rounded-full before:bg-hint @phone:gap-1">
          {effortName(effort)}
        </span>
      )}
      <ChevronDown className="size-[13px]" />
    </>
  );
  if (menus) {
    return (
      <menus.Models
        models={models}
        model={model}
        effort={effort}
        effortName={effortName}
        choose={choose}
        {...says}
        {...handover}
      >
        {names}
      </menus.Models>
    );
  }
  return (
    <QuietButton aria-haspopup="menu" {...says} {...button}>
      {names}
    </QuietButton>
  );
}

/** A line at the head of the field's box: what is edited, or what went wrong. */
const line = "mx-[5px] mb-2 flex items-center gap-2 text-[12px] leading-[1.5]";
const rowButton = "size-[27px] [&_svg:not([class*='size-'])]:size-[14px]";

/**
 * The composer of a thread, or of the thread that is started in `project` when there is none. `opened` is the
 * thread's copy, whose view holds the queue, and `reader` what the thread's document tells of the reader's place.
 * `choice` chooses the project of the thread that is started.
 */
export default function Composer({
  sync,
  status,
  project,
  thread,
  opened,
  reader,
  choice,
}: {
  sync: Sync;
  status: Status;
  project: Project;
  thread: Thread | undefined;
  opened: OpenThread | undefined;
  reader: Reader;
  choice: ReactNode;
}) {
  useKeyboard();
  const models = useSyncExternalStore(sync.models.subscribe, sync.models.get);
  const away = useSyncExternalStore(reader.away.subscribe, reader.away.get);
  const seen = useSyncExternalStore(reader.question.subscribe, reader.question.get);
  const queue = useQueue(opened);
  const questions = useQuestions(opened);
  const field = useRef<HTMLDivElement>(null);
  const [drafts] = useState(() => createDrafts(() => (field.current ? textOf(field.current) : "")));
  const [fill, setFill] = useState<ReturnType<typeof fillOf>>("empty");
  /** What the field belongs to: a thread, or the thread that is started in a project. */
  const subject = thread ? `thread:${thread.id}` : `project:${project.id}`;
  /** The follow-up whose text the field holds, to change it. */
  const [editing, setEditing] = useState<number>();
  const problem = useSyncExternalStore(problems.subscribe, problems.get);
  const note = problem?.at === subject ? problem.text : undefined;
  /**
   * The thread that is started here. While it is created the field holds its prompt and takes no key, as while a
   * follow-up is saved: what was typed then would be lost with what the host answers.
   */
  const {
    asks: chosen,
    own = false,
    creating: starting = false,
  }: Start = useSyncExternalStore(starts.subscribe, starts.get)[subject] ?? {};
  const saving = useRef(false);
  /** The thread whose draft may hold a prompt that the host has, until the host has said so: nothing of it is sent. */
  const unsure = useRef<string>(undefined);
  /** Counts the times the field turned to a follow-up or away from one: what a save that returns late is of. */
  const turns = useRef(0);
  const { menus } = useMenus();
  const settings = useSyncExternalStore(sync.settings.subscribe, sync.settings.get);
  /** The question that the text in the field was begun for, while one waited. */
  const answering = useRef<number>(undefined);
  const [references, setReferences] = useState<Awaited<ReturnType<typeof completions>>>();
  const completion = useRef<Handle>(undefined);
  const [attach, setAttach] = useState<Script>();
  /** The same, once it was asked for, and the files that are being added, which a prompt waits for. */
  const script = useRef<Promise<Script>>(undefined);
  const adds = useRef<Promise<unknown>>(undefined);
  const load = () => (script.current ??= attachments().then((loaded) => (setAttach(loaded), loaded)));
  const picker = useRef<HTMLInputElement>(null);
  /** Where the files the field is sent with are: its draft's, or the follow-up's that is edited. */
  const place = editing === undefined ? subject : `edit:${editing}`;
  const files = useSyncExternalStore(attach?.subscribe ?? noStore, () => attach?.filesOf(place) ?? noFiles);
  /** Attaches files, a picker's, pasted or dropped, to what the field is sent with. */
  function adding(list: File[]) {
    // Not while a follow-up is saved or a thread is started, which have taken their files.
    if (list.length > 0 && !saving.current && !creating(subject))
      adds.current = load().then((loaded) => loaded.add(place, list));
  }
  /** Colours what the field's text names, and completes it: once there is a `/` or an `@`, which loads the script. */
  function named() {
    if (completion.current) completion.current.typed();
    else if (/^\s*\/|@/.test(textOf(field.current!))) completions().then(setReferences, () => {});
  }
  // A thread that waits for the user still works on its reply: it can be stopped, and a prompt is a follow-up.
  const working = thread?.state === "working" || thread?.state === "waiting";
  const offline = status !== "connected";

  /** Puts a text into the field, while there is one. */
  function show(text: string) {
    if (!field.current) return;
    put(field.current, text);
    setFill(fillOf(field.current));
    named();
  }
  /** Says what went wrong at a subject. */
  const failed = (at: string) => (error: unknown) =>
    problems.set({ at, text: error instanceof Error ? error.message : String(error) });

  useLayoutEffect(() => {
    here = { subject, drafts, text: () => textOf(field.current!), show };
    return () => {
      here = undefined;
    };
  });
  // The field holds the draft of what it belongs to. Before the paint, so that no other text is seen in it.
  useLayoutEffect(() => {
    put(field.current!, drafts.turn(draftOf(subject)));
    setFill(fillOf(field.current!));
    named();
    setEditing(undefined);
    turns.current += 1;
    answering.current = undefined;
    // Why a thread could not be started is said where it was to be, whenever its user is back there.
    if (problems.get()?.at.startsWith("thread:") && problems.get()?.at !== subject) problems.set(undefined);
    if (kept(`slk-attached:${subject}`)) load().catch(() => {});
    // Where a thread is started, the keyboard is in the field, as in the design, unless it is somewhere already. Not
    // on a touch device, where that would bring up the on-screen keyboard.
    if (subject.startsWith("project:") && !touch.matches && document.activeElement === document.body) {
      field.current!.focus();
    }
    return () => {
      drafts.flush();
    };
  }, [subject, drafts]);
  // A prompt that the thread is to begin with, as one for an issue: in front of what was typed here before, in place of
  // another that was left as it is, and not a second time.
  const prompt = useSyncExternalStore(begun.subscribe, begun.get);
  const begin = useEffectEvent(() => {
    if (prompt === undefined || subject !== `project:${prompt.project}` || starting) return;
    begun.set(undefined);
    const typed = textOf(field.current!).trim();
    if (!touch.matches) field.current!.focus();
    if (typed.startsWith(prompt.prompt)) return;
    show(typed === "" || prompt.others.includes(typed) ? prompt.prompt : `${prompt.prompt}\n\n${typed}`);
    drafts.touch();
  });
  useEffect(() => begin(), [prompt, subject, starting]);
  // The field takes no key while a thread is started or a follow-up is saved, and what was typed last is kept when
  // the page goes away.
  useEffect(() => {
    const element = field.current!;
    const held = (event: Event) => {
      if ((here && creating(here.subject)) || saving.current) event.preventDefault();
    };
    element.addEventListener("beforeinput", held);
    addEventListener("pagehide", drafts.flush);
    return () => {
      element.removeEventListener("beforeinput", held);
      removeEventListener("pagehide", drafts.flush);
    };
  }, [drafts]);

  // The model and the effort: a thread's own, and for a new thread the ones chosen for it, else Settings' default.
  const find = (asks: { provider: string; id: string } | undefined) =>
    asks && models.find((model) => model.provider === asks.provider && model.id === asks.id);
  const model = thread ? find(thread.model) : (find(chosen) ?? find(settings?.defaultModel ?? undefined) ?? models[0]);
  const wanted = thread ? thread.effort : (chosen?.effort ?? settings?.effort ?? "medium");
  // The effort that the model is asked with: the nearest one it has.
  const effort = model && nearest(model, wanted);
  function choose(picked: { model?: ModelChoice; effort?: Effort }) {
    const next = picked.model ?? model;
    if (!next) return;
    const asks = { provider: next.provider, id: next.id, effort: nearest(next, picked.effort ?? wanted) };
    // For the thread that is started here: a thread's own choice is its row's.
    if (!thread) setStart(subject, { asks, own, creating: starting });
    if (problems.get()?.at === subject) problems.set(undefined);
    if (thread) {
      const { effort, ...model } = asks;
      sync.updateThread(thread.id, { model, effort }).catch(failed(subject));
    }
  }
  const advice =
    models.length === 0
      ? "No model is connected."
      : thread && !model
        ? `This thread's model, ${thread.model.id}, is no longer there. Choose another one.`
        : undefined;

  /** Leaves the follow-up that is edited: the field holds the draft again. */
  function leave() {
    void attach?.take(place);
    setEditing(undefined);
    turns.current += 1;
    show(drafts.turn(draftOf(subject)));
  }
  function edit(id: number, text: string) {
    drafts.turn(undefined);
    turns.current += 1;
    setEditing(id);
    if (problems.get()?.at === subject) problems.set(undefined);
    field.current!.focus();
    show(text);
  }
  // The follow-up that is edited was answered or removed meanwhile, here or on another device.
  const gone = editing !== undefined && !queue.some((item) => item.id === editing);
  useEffect(() => {
    if (!gone) return;
    setEditing(undefined);
    turns.current += 1;
    put(field.current!, drafts.turn(draftOf(subject)));
    setFill(fillOf(field.current!));
    named();
    problems.set({ at: subject, text: "The follow-up you were editing is no longer queued." });
  }, [gone, subject, drafts]);

  /**
   * Gives back a text that could not be sent from the field of `at`, before what was typed there meanwhile: into the
   * field, or into the draft that is kept for `at` while the field holds something else, another thread's text or a
   * follow-up that is edited.
   */
  function giveBack(at: string, text: string) {
    const before = (since: string) => (/\S/.test(since) ? `${text}\n${since}` : text);
    if (here?.subject !== at || !here.drafts.turned()) return keep(draftOf(at), before(kept(draftOf(at)) ?? ""));
    here.show(before(here.text()));
    here.drafts.touch();
  }
  /**
   * Takes a prompt that the host has after all out of the draft of `at`, where `giveBack` put it, and leaves the lines
   * before and after it. One that was changed there stays: it is another prompt now.
   */
  function takeBack(at: string, lost: LostPrompt) {
    const shown = here?.subject === at && here.drafts.turned() ? here : undefined;
    const draft = `\n${shown ? shown.text() : (kept(draftOf(at)) ?? "")}\n`;
    const start = draft.indexOf(`\n${lost.text}\n`);
    if (start < 0) return;
    const [before, after] = [draft.slice(1, start), draft.slice(start + lost.text.length + 2, -1)];
    const rest = before && after ? `${before}\n${after}` : before || after;
    shown?.show(rest);
    keep(draftOf(at), rest);
    if (problems.get()?.at === at) problems.set(undefined);
    if (lost.files.length > 0) void load().then((loaded) => loaded.remove(at, lost.files));
  }
  /** Asks whether the host has the prompt of this thread whose answer was lost, if there is one. */
  const askForLost = useEffectEvent(() => {
    const lost = thread && lostAt(subject);
    if (!lost) return;
    unsure.current = subject;
    sync
      .sent(thread.id, lost.key)
      .then(
        (sent) => {
          if (!sent) return;
          if (lostAt(subject)?.key === lost.key) keep(lostOf(subject), "");
          takeBack(subject, lost);
        },
        // The connection was lost again: it is asked once there is the next one.
        () => {},
      )
      .finally(() => {
        if (unsure.current === subject) unsure.current = undefined;
      });
  });
  useEffect(() => {
    if (!offline) askForLost();
  }, [offline, subject]);
  /**
   * Answers the question `question` of a thread with a text, and gives it back if the host refuses it: the question
   * was answered meanwhile, on this device or on another, or the reply was stopped. The view goes to the thread's end,
   * where the reply goes on.
   */
  async function reply(to: string, question: number, text: string) {
    reader.toEnd();
    try {
      await sync.answer(to, question, { text });
    } catch (error) {
      failed(`thread:${to}`)(error);
      giveBack(`thread:${to}`, text);
    }
  }
  /**
   * Sends a text to a thread with the files of the draft `from`, once those being added are there, and gives both back
   * if the host refuses them.
   */
  async function send(to: string, text: string, from = `thread:${to}`) {
    const before = lastSent;
    const sending = Promise.withResolvers<void>();
    lastSent = sending.promise;
    let sent = noFiles;
    let key: string = crypto.randomUUID();
    try {
      await adds.current;
      const loaded = await script.current;
      sent = (await loaded?.take(from)) ?? noFiles;
      await before;
      // The same prompt again, with the same files, goes under the same key: the host does not take it twice.
      const lost = lostAt(`thread:${to}`);
      if (lost?.text === text && lost.files.join() === sent.map((file) => file.id).join()) key = lost.key;
      await sync.send(to, text, sent.length > 0 ? await loaded!.upload(to, sent) : undefined, key);
      keep(lostOf(`thread:${to}`), "");
    } catch (error) {
      if (error instanceof Lost) {
        const files = sent.map((file) => file.id);
        keep(lostOf(`thread:${to}`), JSON.stringify({ key, text, files } satisfies LostPrompt));
      }
      failed(`thread:${to}`)(error);
      giveBack(`thread:${to}`, text);
      if (sent.length > 0) await (await script.current)!.add(`thread:${to}`, sent, true);
    }
    sending.resolve();
  }
  /**
   * Starts a thread with the field's text: creates it with the model and the effort that are chosen, shows it if its
   * start is still what is shown, and sends. The text stays in the field, and in the draft, until there is the thread:
   * a worktree can take seconds, or not be made at all. When it cannot be sent, the thread is there, with the text in
   * its field. An answer that was lost with the connection is asked for again under the same key.
   */
  async function start(text: string) {
    if (!model || !effort) return;
    drafts.flush();
    if (problems.get()?.at === subject) problems.set(undefined);
    setStart(subject, { asks: chosen, own, creating: true });
    const input = {
      project: project.id,
      model: { provider: model.provider, id: model.id },
      effort,
      worktree: own ? text : undefined,
      key: crypto.randomUUID(),
    };
    let created: Thread | undefined;
    while (!created) {
      try {
        created = await sync.createThread(input);
      } catch (error) {
        if (!(error instanceof Lost)) {
          setStart(subject, { asks: chosen, own });
          // Who signed out meanwhile is not told: the prompt is in the field for whoever signs in.
          return sync.status.get() === "closed" ? undefined : failed(subject)(error);
        }
        await reconnected(sync);
      }
    }
    // The next thread starts with Settings' default again, in the project's folder.
    setStart(subject, {});
    const home = `thread:${created.id}`;
    keep(draftOf(home), text);
    keep(draftOf(subject), "");
    // The host's lists may have turned the frame to the new thread already. Where another prompt waits for the field
    // (`begin`), that is what its user is here for.
    if (here?.subject === subject && begun.get()?.project === project.id) here.show("");
    else if (here?.subject === subject || here?.subject === home) {
      reader.toEnd();
      go(`/thread/${created.id}`);
    }
    void send(created.id, text, subject);
    keep(draftOf(home), "");
  }
  async function save(id: number, text: string) {
    const turn = turns.current;
    saving.current = true;
    try {
      await adds.current;
      const loaded = await script.current;
      const added = loaded?.filesOf(`edit:${id}`) ?? noFiles;
      await sync.editFollowUp(
        thread!.id,
        id,
        text,
        added.length > 0 ? await loaded!.upload(thread!.id, added) : undefined,
      );
      // Unless the field has turned to something else since.
      if (turns.current === turn) leave();
    } catch (error) {
      failed(subject)(error);
    }
    saving.current = false;
  }
  /** What Enter and the button do with a text: nothing while it cannot be sent, so that it stays in the field. */
  function submit() {
    const text = textOf(field.current!).trimEnd();
    if (text.trim() === "" || offline || starting || saving.current || unsure.current === subject) return;
    if (editing !== undefined) return void save(editing, text);
    // While a question waits, what is sent answers it, and is no follow-up: the question that waited first when the
    // text was begun. The host refuses the text when that one was answered meanwhile, and does not take it for another.
    const question = asking ? (answering.current ?? questions[0]) : answering.current;
    if (question === undefined && !model) return;
    if (!thread) return void start(text);
    // The field is empty at once, and its draft is gone with it.
    drafts.flush();
    show("");
    keep(draftOf(subject), "");
    answering.current = undefined;
    if (question !== undefined) void reply(thread.id, question, text);
    else {
      reader.toEnd();
      void send(thread.id, text);
    }
  }
  function typed(event: FormEvent) {
    // What is pasted, completed or written by an input method gets past the lock (`held`): it is taken out again.
    if (starting) return show(kept(draftOf(subject)) ?? "");
    // React is asked for nothing while nothing changes that it draws: a key is the browser's work alone.
    const next = fillOf(field.current!);
    if (next !== fill) setFill(next);
    // The question that a text begun now answers, until the field is empty again.
    if (next === "empty") answering.current = undefined;
    else answering.current ??= asking ? questions[0] : undefined;
    if (problem?.at === subject) problems.set(undefined);
    drafts.touch();
    // What an input method writes is looked at once it is committed, at the end of its composition.
    if (!(event.nativeEvent as InputEvent).isComposing) named();
  }
  function pasted(event: ClipboardEvent) {
    event.preventDefault();
    // Files, as a picture copied or a file of the Finder, are attached; a text is typed.
    const pasted = [...event.clipboardData.files];
    if (pasted.length > 0) adding(pasted);
    else insert(event.clipboardData.getData("text/plain"));
  }
  function pressed(event: KeyboardEvent) {
    // A key of an input method is its own: Enter takes its candidate, and Escape leaves it (229 is Safari's).
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // The list of completions takes the keys that choose in it while it is open.
    if (completion.current?.pressed(event.nativeEvent)) return;
    if (event.key === "Escape" && editing !== undefined) return leave();
    if (event.key !== "Enter" || event.shiftKey || touch.matches) return;
    event.preventDefault();
    submit();
  }

  /** Whether what is sent answers a question: while one waits in the thread, and no follow-up is edited. */
  const asking = thread !== undefined && questions.length > 0 && editing === undefined;
  /** What the button does: it stops the work while there is nothing to send. */
  const does =
    editing !== undefined
      ? "save"
      : working && fill !== "text"
        ? "stop"
        : asking
          ? "answer"
          : working
            ? "queue"
            : "send";
  const label = {
    save: "Save follow-up",
    stop: "Stop",
    answer: "Answer the question",
    queue: "Queue follow-up",
    send: "Send",
  }[does];
  const cannot =
    offline || (does !== "stop" && (fill !== "text" || starting)) || ((does === "send" || does === "queue") && !model);
  const waiting = queue.filter((item) => !item.sent).length;
  const number = editing === undefined ? 0 : queue.findIndex((item) => item.id === editing) + 1;
  // A follow-up that names something has its references drawn.
  const naming = queue.some((item) => item.got !== undefined);
  useEffect(() => {
    if (naming) completions().then(setReferences, () => {});
  }, [naming]);

  return (
    <div
      // Full composer width on desktop, compact phone margins in narrow frames.
      className={`mx-auto w-[min(712px,100%-2*clamp(24px,6cqw,78px))] pt-[10px] @phone:w-[calc(100%-24px)] @phone:pt-[6px] @phone:pb-[calc(env(safe-area-inset-bottom)+10px)]! ${
        thread ? "pb-[clamp(18px,3.5vh,44px)] [@media(max-height:730px)]:pb-[15px]" : ""
      }`}
    >
      {queue.length > 0 && (
        <div className="queue-tray">
          <div className="head">
            <span id="queue">Queued · {queue.length}</span>
            {working && waiting > 0 && editing === undefined && (
              <QuietButton onClick={() => sync.sendFollowUps(thread.id).catch(failed(subject))} className="send-all">
                <Play />
                Send all
              </QuietButton>
            )}
          </div>
          <ol aria-labelledby="queue">
            {queue.map((item, index) => (
              <li key={item.id} data-editing={item.id === editing}>
                <span className="num">{index + 1}</span>
                <span className="min-w-0 flex-1 truncate">
                  {item.got !== undefined && references ? (
                    <references.Words text={item.text} got={item.got} queued />
                  ) : (
                    item.text
                  )}
                </span>
                {/* Handed to the work under way, which takes it in at its next step: the design has no such state. */}
                {item.sent && working && <span className="sending">Sending</span>}
                <IconButton
                  aria-label={`Edit follow-up ${index + 1}`}
                  onClick={() => edit(item.id, item.text)}
                  className={rowButton}
                >
                  <PenLine />
                </IconButton>
                <IconButton
                  aria-label={`Remove follow-up ${index + 1}`}
                  onClick={() => {
                    if (item.id === editing) leave();
                    sync.removeFollowUp(thread!.id, item.id).catch(failed(subject));
                  }}
                  className={rowButton}
                >
                  <X />
                </IconButton>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div
        // Files dropped anywhere on the box are attached.
        onDragOver={(event) => event.dataTransfer.types.includes("Files") && event.preventDefault()}
        onDrop={(event) => {
          if (event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          adding([...event.dataTransfer.files]);
        }}
        className="composer-box"
      >
        {number > 0 && (
          <div className={`${line} border-b border-line pb-2 font-[480] text-fg`}>
            Editing follow-up {number}
            <QuietButton
              onClick={leave}
              className="ml-auto rounded-full bg-soft px-[10px] py-[2px] text-[12px] font-[500] hover:bg-hover"
            >
              Cancel
            </QuietButton>
          </div>
        )}
        {attach && files.length > 0 && <attach.Files at={place} files={files} model={model} />}
        {references && (
          <references.Completion
            field={field}
            handle={completion}
            sync={sync}
            thread={thread}
            project={project.id}
            asking={asking}
          />
        )}
        {note !== undefined ? (
          <p role="alert" className={`${line} text-red`}>
            {note}
          </p>
        ) : (
          advice && <p className={`${line} text-mut`}>{advice}</p>
        )}
        <div
          ref={field}
          contentEditable="plaintext-only"
          role="textbox"
          aria-multiline="true"
          aria-label="Message"
          aria-placeholder={
            !thread || thread.title === ""
              ? "What would you like to build?"
              : asking
                ? "Answer the question…"
                : working
                  ? "Queue a follow-up…"
                  : "Ask a follow-up…"
          }
          data-empty={fill === "empty"}
          enterKeyHint={touch.matches ? "enter" : "send"}
          onInput={typed}
          onCompositionEnd={named}
          onPaste={pasted}
          onKeyDown={pressed}
          onBlur={drafts.flush}
          className="composer-field"
        />
        <div className="group/tools mt-[6px] flex items-center gap-1 @phone:mt-[6px]! @phone:gap-[6px] [@media(max-height:730px)]:mt-[3px]">
          {/* The system's picker: on a phone it offers the photos and the camera too, without choosing for the user. */}
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              adding([...event.target.files!]);
              event.target.value = "";
            }}
          />
          <IconButton
            aria-label="Attach"
            onClick={() => picker.current!.click()}
            className="text-fg @phone:size-8 @phone:rounded-full [&_svg:not([class*='size-'])]:size-5 @phone:[&_svg:not([class*='size-'])]:size-[18px]"
          >
            <Plus />
          </IconButton>
          {asking ? (
            // The design's pill for the questions that wait, which goes to the oldest. On desktop it is there while
            // that card is drawn and not in the view, as the design's is, and on the phone always.
            <QuietButton
              aria-label={`Jump to question${questions.length === 1 ? "" : `s, ${questions.length} waiting`}`}
              onClick={reader.toQuestion}
              data-place={seen}
              className="ask-pill"
            >
              <span />
              <span className="wide">
                {questions.length} {questions.length === 1 ? "question" : "questions"}
              </span>
              <span className="narrow">{questions.length === 1 ? "Question" : `${questions.length} questions`}</span>
              <ArrowDown />
            </QuietButton>
          ) : (
            away && (
              <QuietButton
                aria-label="Jump to latest"
                onClick={reader.toEnd}
                className="size-[29px] justify-center rounded-full bg-soft text-mut hover:bg-hover hover:text-fg [&_svg:not([class*='size-'])]:size-[14px]"
              >
                <ArrowDown />
              </QuietButton>
            )
          )}
          <Connection status={status} className="min-w-0 truncate px-[6px] text-[12px] empty:hidden" />
          <Asked models={models} model={model} effort={effort} choose={choose} />
          <RoundButton
            aria-label={label}
            title={does === "send" ? "Send · Enter" : label}
            disabled={cannot}
            // The keyboard stays in the field, and on a touch device the on-screen keyboard stays up: by the mouse's event,
            // because WebKit on iOS does not keep the on-screen one for the pointer's (#86).
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => (does === "stop" ? sync.stopThread(thread!.id).catch(failed(subject)) : submit())}
            className="@phone:[&_svg:not([class*='size-'])]:size-[18px]"
          >
            {does === "save" ? <Check /> : does === "stop" ? <Square className="size-3 fill-current" /> : <ArrowUp />}
          </RoundButton>
        </div>
      </div>
      {!thread && (
        <div className="mt-[10px] flex flex-col items-center">
          {menus ? (
            <menus.Where
              sync={sync}
              project={project}
              field={field}
              own={own}
              choose={(own) => setStart(subject, { asks: chosen, own })}
              creating={starting}
              choice={choice}
            />
          ) : (
            // As it is there (web/where.tsx), so that nothing moves but to the side.
            <>
              {choice}
              <p className={placeClass}>{project.folder}</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
