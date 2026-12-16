// A permission in a thread, as the design's "Permissions" has it: the card that asks before the agent runs a command or
// touches a file outside the project's folder, its second step for "Always allow…", and the one line it collapses to
// once it is decided, which opens what was asked. What is asked and how it was decided are the thread's own entries
// (web/transcript.ts); the card only shows them, and sends the answer.
//
// What the card shows of a command is the command, whole, as the host will run it. The line under it is what the
// model said the command does: a claim, drawn as plain text, which the user reads beside the command and not in its
// place.
import { ArrowRight, ChevronRight, FileText, FolderOpen, Shield, ShieldCheck, ShieldX, Terminal } from "lucide-react";
import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Decision, PermissionAsk } from "../host/contract.ts";
import { diffOf } from "./activity.ts";
import { Diff, Place } from "./activity.tsx";
import { TextButton } from "./controls.tsx";
import type { Sync } from "./sync.ts";
import type { Call } from "./transcript.ts";

/**
 * What the cards of a thread need of it: its folder and its project's name, which they show, and what sends the
 * answer to a permission and to a question (web/question.tsx); for the card of a reply's changes (web/changes.tsx), the
 * thread and the connection. The thread's document provides it (web/thread.tsx).
 */
export type Deciding = {
  thread: string;
  sync: Sync;
  folder: string;
  project: string;
  decide(permission: number, decision: Decision): Promise<unknown>;
  answer(question: number, answer: { option: number } | { text: string }): Promise<unknown>;
};
export const Decide = createContext<Deciding>({
  thread: "",
  sync: undefined as never,
  folder: "",
  project: "",
  decide: async () => {},
  answer: async () => {},
});

/**
 * A button of the card, in the design's sizes for it: the one that goes on is filled, and "Always allow…" is quieter
 * than the rest.
 */
function CardButton({
  primary = false,
  quiet = false,
  ...props
}: Omit<Parameters<typeof TextButton>[0], "className"> & { quiet?: boolean }) {
  return (
    <TextButton
      primary={primary}
      className={`gap-[6px] px-[14px] py-[7px] font-[510] @phone:px-[12px] @phone:py-[7.5px] @phone:text-[12.5px] @max-[365px]:px-[10px]! @max-[365px]:py-[7px]! @max-[365px]:text-[11.5px]! @max-[365px]:[&_svg]:hidden [&_svg:not([class*='size-'])]:size-[14px] ${
        primary
          ? "rounded-full hover:opacity-[.86]"
          : quiet
            ? "-ml-[5px] rounded-[8px] px-[7px] font-[485] hover:text-fg @phone:px-[7px] @max-[365px]:px-1!"
            : "rounded-full bg-soft text-fg hover:bg-hover hover:text-fg"
      }`}
      {...props}
    />
  );
}

/** What a permission is about, in the words of its card: the question, and what allowing it does. */
function wording({ tool, description }: PermissionAsk): { title: string; does: string } {
  if (tool === "bash") return { title: "Run this command?", does: description?.trim() || "The agent gave no reason." };
  const outside = "outside the project's folder";
  if (tool === "read") {
    return {
      title: "Read a file outside the project?",
      does: `Reads this file, ${outside}, and gives it to the model.`,
    };
  }
  if (tool === "write") {
    return {
      title: "Write a file outside the project?",
      does: `Creates this file, ${outside}, or replaces what is in it.`,
    };
  }
  return { title: "Edit a file outside the project?", does: `Changes this file, ${outside}.` };
}

/** How a decided permission is said: the word in the outline's colour, and what follows it. */
const outcomes: Record<Decision | "stopped", [word: string, rest: string]> = {
  once: ["Approved", "This time only"],
  always: ["Approved", "Always in this project"],
  decline: ["Declined", "Not run"],
  stopped: ["Declined", "Stopped before it was answered"],
};

/**
 * Characters that a command or a path can hold and that a reader cannot see as what they are: control characters (but
 * the line break and the tab), spaces that are not the space, and the ones that are invisible or turn the direction
 * of the text. Drawn as their code point, so that
 * what the user reads is what runs.
 */
const unseen: readonly (readonly [number, number])[] = [
  [0x00, 0x08],
  [0x0b, 0x1f],
  [0x7f, 0xa0],
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x1680, 0x1680],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  // Spaces that look like a space and are not one to a shell, the invisible ones, and the turns of direction.
  [0x2000, 0x200f],
  [0x2028, 0x202f],
  [0x205f, 0x206f],
  [0x2800, 0x2800],
  [0x3000, 0x3000],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
];
const isUnseen = (point: number) => unseen.some(([from, to]) => point >= from && point <= to);

/** `text` with every character of `unseen` shown as a marker that names it. */
export function Shown({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let plain = "";
  let at = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    if (isUnseen(point)) {
      if (plain) parts.push(plain);
      plain = "";
      const name = `U+${point.toString(16).toUpperCase().padStart(4, "0")}`;
      parts.push(
        <span key={at} className="unseen" title={`An invisible character, ${name}`}>
          ⟨{name}⟩
        </span>,
      );
    } else plain += character;
    at += character.length;
  }
  if (plain) parts.push(plain);
  return <>{parts}</>;
}

/** The scripts of the cards that a thread loads when it first shows one, by what loads each, once loaded. */
const loaded = new Map<unknown, unknown>();

/**
 * The script that `load` loads, once it is there, and nothing without `load`. It is loaded when it is first asked for:
 * a thread that shows nothing that needs it does not load it. A load that failed, as without a connection, is tried
 * again when `again` changes.
 */
function useLater<Script>(load: (() => Promise<Script>) | undefined, again: unknown) {
  const [script, setScript] = useState(() => (load ? (loaded.get(load) as Script | undefined) : undefined));
  useEffect(() => {
    if (script || !load) return;
    load().then(
      (module) => {
        loaded.set(load, module);
        setScript(module);
      },
      () => {},
    );
  }, [script, load, again]);
  return script;
}

/** What `show` draws with the script that `load` loads. Until it is there, `or`, else nothing. */
export function Later<Script>({
  load,
  show,
  or = null,
}: {
  load: () => Promise<Script>;
  show: (script: Script) => ReactNode;
  or?: ReactNode;
}) {
  const script = useLater(load, show);
  return script ? show(script) : or;
}
/** What a write or an edit would change (web/change.tsx). */
const changes = () => import("./change.tsx");

/** A text of the model's with its invisible characters marked, as `Shown` draws it, or nothing when it has none. */
const marked = (text: string) =>
  [...text].some((character) => isUnseen(character.codePointAt(0)!)) ? <Shown text={text} /> : undefined;

/** Lines from which the box of a command scrolls, and a line under it says how long the command is. */
const longCommand = 12;

/** The command or the file that a permission is about, in the design's box for a command. */
function Subject({ ask }: { ask: PermissionAsk }) {
  const text = ask.tool === "bash" ? (ask.command ?? "") : (ask.path ?? "");
  const lines = text.split("\n").length;
  return (
    <>
      {/* A box that scrolls can be reached by the keyboard. */}
      <div className="subject" role="group" aria-label={ask.tool === "bash" ? "Command" : "File"} tabIndex={0}>
        {ask.tool === "bash" ? <Terminal /> : <FileText />}
        <code>
          <Shown text={text} />
        </code>
      </div>
      {lines > longCommand && <p className="long">{lines} lines: scroll the box to read all of the command.</p>}
    </>
  );
}

const Folder = ({ folder }: { folder: string }) => (
  <span className="scope" title={folder}>
    <FolderOpen />
    <span className="truncate">{folder}</span>
  </span>
);

/**
 * The card of a call that asked for a permission. While the call waits: the question, with "Allow once", "Decline"
 * and, for a command, "Always allow…", which asks once more before it remembers the command. After that: one line
 * that says how it was decided, and opens what was asked.
 */
export const PermissionCard = memo(function PermissionCard({ call }: { call: Call }) {
  const { folder, project, decide } = useContext(Decide);
  const pin = useContext(Place);
  const permission = call.permission!;
  const { ask } = permission;
  const { title, does } = wording(ask);
  const [always, setAlways] = useState(false);
  const [open, setOpen] = useState(false);
  /** The answer that is on its way to the host, and why the host refused the last one. */
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const card = useRef<HTMLElement>(null);
  const id = useId();
  const pending = call.state === "waiting";
  // What a write or an edit would change, as the host worked it out when it asked, and what allowing it does. Until
  // its script is there the card says so, and does not allow what it does not show.
  const script = useLater(ask.change ? changes : undefined, call);
  const change =
    ask.change &&
    (script ? (
      <script.Change ask={ask} Diff={Diff} diffOf={diffOf} mark={marked} />
    ) : (
      <p>Loading what it would change…</p>
    ));

  // The keyboard stays with the card through its steps and its end, when it was in it: at the button in the place of
  // the one that was pressed, and never at the one that allows. A card that nobody was in takes the keyboard from
  // nowhere, as a new one never does.
  const held = useRef(false);
  const settle = useRef<() => void>(undefined);
  /** Before a change of the card that the reader made in it: notes whether the keyboard is in it, and where the card is. */
  function keep() {
    held.current = card.current?.contains(document.activeElement) === true;
    settle.current = card.current ? pin(card.current) : undefined;
  }
  useLayoutEffect(() => {
    settle.current?.();
    settle.current = undefined;
    if (!held.current) return;
    held.current = false;
    card.current?.querySelector<HTMLElement>("button")?.focus();
  }, [always, pending, open]);

  async function answer(decision: Decision) {
    setSending(true);
    setProblem("");
    keep();
    try {
      await decide(permission.id, decision);
    } catch (error) {
      held.current = false;
      setProblem((error as Error).message);
    } finally {
      setSending(false);
    }
  }

  if (!pending) {
    const approved = call.state !== "declined";
    const [word, rest] = outcomes[permission.decision ?? "stopped"];
    return (
      <section ref={card} className="record" data-permission={approved ? "approved" : "declined"}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => {
            keep();
            setOpen(!open);
          }}
        >
          {approved ? <ShieldCheck /> : <ShieldX />}
          <span className="words">
            <span>{title}</span>
            <span>
              <b>{word}</b> · {rest}
            </span>
          </span>
          <ChevronRight />
        </button>
        {open && (
          <div id={id} className="asked">
            <Subject ask={ask} />
            {change}
            <Folder folder={folder} />
          </div>
        )}
      </section>
    );
  }
  return (
    <section ref={card} className="permission" data-permission="pending" aria-label="Permission required">
      <div className="tag">
        <Shield />
        Permission required
        <Folder folder={folder} />
      </div>
      <h3>{always ? "Remember this exact command?" : title}</h3>
      <Subject ask={ask} />
      {always ? (
        <p>
          Allow this exact command in <strong>{project}</strong> without asking again. Other commands and projects still
          require approval.
        </p>
      ) : ask.change ? (
        change
      ) : (
        <p>{does}</p>
      )}
      {problem && (
        <p role="alert" className="problem">
          {problem}
        </p>
      )}
      {always ? (
        <div className="buttons">
          <CardButton
            disabled={sending}
            onClick={() => {
              keep();
              setAlways(false);
            }}
          >
            Back
          </CardButton>
          <CardButton primary disabled={sending} onClick={() => answer("always")}>
            Always allow in this project
          </CardButton>
        </div>
      ) : (
        <div className="buttons">
          {ask.tool === "bash" && (
            <CardButton
              quiet
              disabled={sending}
              onClick={() => {
                keep();
                setAlways(true);
              }}
            >
              Always allow…
            </CardButton>
          )}
          <span className="ml-auto" />
          <CardButton disabled={sending} onClick={() => answer("decline")}>
            Decline
          </CardButton>
          <CardButton primary disabled={sending || (ask.change && !script)} onClick={() => answer("once")}>
            Allow once <ArrowRight />
          </CardButton>
        </div>
      )}
    </section>
  );
});
