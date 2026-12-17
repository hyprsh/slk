// What the agent does with its tools, in a reply: one muted line for a run of calls, as the design's "Focus thread"
// has it. While the run is under way the line names the current call beside a spinner; after it, it counts what
// happened. It opens a list of the calls, and a call opens what it did: a command its output, which grows while the
// command runs, an edit its diff, in the look of the design's "Diffs". The words are web/activity.ts's.
import { cn } from "cn";
import { ChevronRight, FileCode2, FileText, Globe, Image, Terminal } from "lucide-react";
import {
  createContext,
  type MouseEvent,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { describe, kindOf } from "../host/calls.ts";
import type { ReadDetails } from "../host/contract.ts";
import {
  changed,
  type DiffLine,
  diffOf,
  lineCount,
  summarize,
  waitingForPermission,
  working as workingOn,
  written,
} from "./activity.ts";
import { colour, loadedGrammars, readFence } from "./highlight.ts";
import { Logo } from "./logo.tsx";
import { type Call, sameCalls, took as tookText } from "./transcript.ts";

/** The twin pills of the logo animated with a staggered horizontal cadence, used while the agent works. */
export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      stroke="currentColor"
      strokeWidth="13"
      strokeLinecap="round"
      aria-hidden="true"
      className={cn("spin block shrink-0", className)}
    >
      <line x1="9.5" y1="10.5" x2="26.5" y2="10.5" />
      <line x1="9.5" y1="25.5" x2="26.5" y2="25.5" />
    </svg>
  );
}

/**
 * Notes where an element is in the view, and returns what puts it back there once what the reader opened or closed
 * under it has changed the page: the thread's document provides it (web/thread.tsx). Without it, what was pressed
 * would move away under the pointer wherever the view keeps another place: its end, or a heading further down.
 */
export const Place = createContext<(element: Element) => () => void>(() => () => {});

/** Whether something is open, and what a press of its button does: it opens or closes, and the button stays where it is. */
function useOpen(initially: boolean) {
  const pin = useContext(Place);
  const [open, setOpen] = useState(initially);
  const settle = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    settle.current?.();
    settle.current = undefined;
  }, [open]);
  const toggle = (event: MouseEvent<HTMLElement>) => {
    settle.current = pin(event.currentTarget);
    setOpen(!open);
  };
  return [open, toggle, setOpen] as const;
}

/** At most this many lines of a diff are drawn. An edit is seldom longer, and a file that is written may be. */
const diffLines = 400;
/** A line that is longer than this is drawn without the colours of its language: it is no line of code. */
const colouredLine = 2000;

/**
 * The lines of an edit or of a file that was written, as the design's "Diffs" draws them, in the colours of the file's
 * language: at most `most` of them. A line that `mark` draws, which a permission's card has draw its invisible
 * characters, is drawn so and without colours.
 */
export function Diff({
  file,
  lines,
  most = diffLines,
  mark,
}: {
  file: string;
  lines: readonly DiffLine[];
  most?: number;
  mark?: (text: string) => ReactNode;
}) {
  const { grammar } = readFence(file.split("/").at(-1));
  const ready = useSyncExternalStore(
    loadedGrammars.subscribe,
    () => grammar !== undefined && loadedGrammars.has(grammar),
  );
  useEffect(() => {
    if (grammar !== undefined) loadedGrammars.load(grammar);
  }, [grammar]);
  return (
    // A box that scrolls can be reached by the keyboard, as in the design.
    <div className="diff" role="region" aria-label={`Changes of ${file}`} tabIndex={0}>
      <div>
        {lines.slice(0, most).map((line, index) =>
          line.before === undefined && line.after === undefined ? (
            // A line is its place in the diff.
            <div key={index} className="skip" />
          ) : (
            <div key={index} className={line.sign === "+" ? "new" : line.sign === "-" ? "old" : undefined}>
              <span>{line.before}</span>
              <span>{line.after}</span>
              <span>{line.sign}</span>
              <code>
                {mark?.(line.text) ??
                  (ready && grammar !== undefined && line.text.length <= colouredLine
                    ? colour(line.text, grammar).map((token, at) =>
                        token.className ? (
                          <span key={at} className={`tok-${token.className}`}>
                            {token.value}
                          </span>
                        ) : (
                          token.value
                        ),
                      )
                    : line.text)}
              </code>
            </div>
          ),
        )}
        {lines.length > most && <div className="more">… {(lines.length - most).toLocaleString()} more lines</div>}
      </div>
    </div>
  );
}

/** Why a call that has no result failed, and why one that waited for a permission did not run. */
const unanswered = "This call got no result: it was stopped, or the host was.";
const neverAllowed = "This call was not run: its reply ended before it was allowed.";

/**
 * A command and its output: what there is so far while it runs, then what the model got, which is the end of a long
 * output, and what the engine says of how it ended. The box scrolls, and stays at its end while the command runs,
 * unless the reader has scrolled it.
 */
function Output({ call }: { call: Call }) {
  const box = useRef<HTMLPreElement>(null);
  // A command that has ended when its output is opened is read from its beginning.
  const atEnd = useRef(!call.result);
  const { result } = call;
  const output = result?.text ?? call.output;
  useLayoutEffect(() => {
    if (atEnd.current) box.current!.scrollTop = box.current!.scrollHeight;
  }, [output, result]);
  const notes = result?.notes ?? [];
  const dropped = notes.find((note) => note.code === "truncated")?.message;
  const command = String(call.args.command ?? "");
  return (
    // A box that scrolls can be reached by the keyboard.
    <pre
      ref={box}
      className="output terminal"
      role="region"
      aria-label="Output of the command"
      tabIndex={0}
      onScroll={({ currentTarget: pre }) => {
        atEnd.current = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 2;
      }}
    >
      {command}
      {"\n"}
      {call.dropped > 0 && (
        <span className="note">
          … {call.dropped.toLocaleString()} earlier lines dropped{"\n"}
        </span>
      )}
      {dropped !== undefined && (
        <span className="note">
          … {dropped}
          {"\n"}
        </span>
      )}
      {output}
      {output !== "" && !output.endsWith("\n") && "\n"}
      {notes.map(
        (note, index) =>
          note.code !== "truncated" && (
            // A note is its place among the notes.
            <span key={index} className={note.severity === "error" ? "error" : "note"}>
              {note.message}
              {"\n"}
            </span>
          ),
      )}
      {call.state === "failed" && !result && <span className="error">{unanswered}</span>}
      {call.state === "declined" && !result && <span className="note">{neverAllowed}</span>}
    </pre>
  );
}

/** Why a call failed or did not run, as the engine says it. */
const Failure = ({ call }: { call: Call }) => (
  <div className={call.state === "declined" ? "output" : "output error"}>
    {call.result?.notes.map((note) => note.message).join("\n") ||
      (call.state === "declined" ? neverAllowed : unanswered)}
  </div>
);

/** A call's row: what it is, a word on what it came to, and under it, when the row is opened, what it did. */
const Row = memo(function Row({ call }: { call: Call }) {
  const kind = kindOf(call);
  const command = kind === "test" || kind === "command";
  // A command that runs shows its output without being asked, and keeps it open when it has ended.
  const runs = command && call.state === "running";
  const [open, toggle, setOpen] = useOpen(runs);
  const [ran, setRan] = useState(runs);
  if (runs && !ran) {
    setRan(true);
    setOpen(true);
  }
  const id = useId();
  const failed = call.state === "failed";
  const declined = call.state === "declined";
  const path = String(call.args.path ?? "");
  // What a change was: the patch that an edit left in its result, or the content that a write was given.
  const patch =
    call.name === "edit" && !failed ? (call.result?.details as { patch?: string } | undefined)?.patch : undefined;
  const content = call.name === "write" && !failed && !declined ? String(call.args.content ?? "") : undefined;
  // What the model says a command is for: its own words, beside what the command is.
  const why = command && typeof call.args.description === "string" ? call.args.description.trim() : "";
  let detail = "";
  if (call.state === "waiting") detail = "Waiting";
  else if (declined) detail = "Declined";
  else if (command) {
    const exit =
      failed && /code (\d+)/.exec(call.result?.notes.find((note) => note.code === "exit_code")?.message ?? "");
    if (exit) detail = `Exit ${exit[1]}`;
    else if (failed) detail = "Failed";
    else if (call.result?.took !== undefined) detail = tookText(call.result.took);
  } else if (failed) detail = "Failed";
  else if (patch !== undefined) detail = changed({ patch });
  else if (content !== undefined) detail = changed({ content });
  else if (kind === "read" && call.result) {
    // A picture has its text, and so has what a device kept of a host before #49.
    const count = (call.result.details as ReadDetails | undefined)?.lines ?? lineCount(call.result.text);
    detail = `${count.toLocaleString()} ${count === 1 ? "line" : "lines"}`;
  }
  const Icon =
    kind === "image"
      ? Image
      : kind === "change"
        ? FileCode2
        : command
          ? Terminal
          : kind === "search" || kind === "page"
            ? Globe
            : FileText;
  const row = (
    <>
      {call.state === "running" ? <Spinner /> : <Icon />}
      <span className="truncate">{describe(call)}</span>
      {why !== "" && <span className="why truncate">{why}</span>}
      <span className={failed ? "detail failed" : "detail"}>{detail}</span>
    </>
  );
  // What the web gave: the provider's answer, with its sources.
  const answer = (kind === "search" || kind === "page") && call.state === "done" ? call.result?.text : undefined;
  // What a row opens: a command its output, a change its lines, the web what it gave, and any call why it failed or
  // did not run.
  const opens = command || patch !== undefined || content !== undefined || answer !== undefined || failed || declined;
  return (
    <div data-call={call.state}>
      {opens ? (
        <button
          type="button"
          title={path || undefined}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={toggle}
        >
          {row}
          <ChevronRight />
        </button>
      ) : (
        <div className="row" title={path || undefined}>
          {row}
        </div>
      )}
      {opens && open && (
        <div id={id}>
          {command ? (
            <Output call={call} />
          ) : patch !== undefined ? (
            <Diff file={path} lines={diffOf(patch)} />
          ) : content !== undefined ? (
            <Diff file={path} lines={written(content)} />
          ) : answer !== undefined ? (
            <div className="output">{answer}</div>
          ) : (
            <Failure call={call} />
          )}
        </div>
      )}
    </div>
  );
});

/**
 * The line of a run of calls. `working` while the thread still works on it: the line then names the call that is
 * under way, and otherwise counts the calls and says how long they took, when that was a second or more.
 */
export const Activity = memo(
  function Activity({ calls, took, working }: { calls: readonly Call[]; took: number | undefined; working: boolean }) {
    const [open, toggle] = useOpen(false);
    const id = useId();
    const label = working ? workingOn(calls) : summarize(calls);
    // Nothing animates while the thread waits for its user.
    const spinning = working && label !== waitingForPermission;
    return (
      <div className="activity" data-activity={working ? "working" : "done"}>
        <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
          {spinning ? <Spinner className="logo" /> : <Logo className="logo" />}
          <span className="truncate">
            {label}
            {!working && took !== undefined && took >= 1000 && ` · ${tookText(took)}`}
          </span>
          <ChevronRight />
        </button>
        {open && (
          <div id={id} className="calls">
            {calls.map((call, index) => (
              // A call is its place in the run: the model's id for it is not there while it is still written.
              <Row key={index} call={call} />
            ))}
          </div>
        )}
      </div>
    );
  },
  (a, b) => a.working === b.working && a.took === b.took && sameCalls(a.calls, b.calls),
);
