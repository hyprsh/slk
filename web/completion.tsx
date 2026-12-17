// The composer's references: their colour in the field, and the list that completes them, as
// the design's "Inline references" has it. A script of its own, which the composer loads once its text has a `/` or
// an `@`: what it names, and what it may be about to name.
//
// The colour is the CSS Custom Highlight API's: ranges over the field's text nodes, in the highlight `slk-ref`
// (web/styles.css), so the field keeps holding its text alone. A key changes the ranges near it and no
// other: the ranges are live, and move with the text the browser edits around them.
import { Command, CornerDownLeft, createLucideIcon, MessagesSquare, Sparkles } from "lucide-react";
import { type RefObject, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Named, Thread } from "../host/contract.ts";
import { type Name, namesOf } from "./names.ts";
import type { Sync } from "./sync.ts";

export { Words } from "./references.tsx";

/** What the composer tells completion: that its text changed, and a key, which completion may take. */
export type Handle = { typed(open?: boolean): void; pressed(event: KeyboardEvent): boolean };

/** The highlight the references of the field are in, where the browser has the API. */
const ink = typeof Highlight === "function" ? new Highlight() : undefined;
if (ink) CSS.highlights.set("slk-ref", ink);

/** The field's text nodes, each with where its text begins in the field's text. */
function nodesOf(field: HTMLElement) {
  const nodes: [Text, number][] = [];
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push([node, at]);
    at += node.data.length;
  }
  return nodes;
}
/** The place of a character of the field's text in its nodes. An `end` between two nodes is in the first. */
function placeOf(nodes: [Text, number][], offset: number, end = false): [Text, number] {
  let low = 0;
  let high = nodes.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (end ? nodes[middle]![1] < offset : nodes[middle]![1] <= offset) low = middle;
    else high = middle - 1;
  }
  const [node, start] = nodes[low]!;
  return [node, offset - start];
}
/** Where the caret is in the field's text, or -1 when the field has not the keyboard or a text is chosen. */
function caretOf(field: HTMLElement, nodes: [Text, number][]) {
  const selection = getSelection();
  if (
    document.activeElement !== field ||
    !selection?.isCollapsed ||
    !selection.focusNode ||
    !field.contains(selection.focusNode)
  )
    return -1;
  const { focusNode, focusOffset } = selection;
  if (focusNode.nodeType === Node.TEXT_NODE) return nodes.find(([node]) => node === focusNode)![1] + focusOffset;
  // Between the field's children: after the text of those before.
  let at = 0;
  for (const child of [...focusNode.childNodes].slice(0, focusOffset)) at += child.textContent!.length;
  return at;
}

/** The ranges that colour the field's references, by where they begin and end in the text it had. */
let painted = "";
let paintedNode: ChildNode | null = null;
let ranges: { start: number; end: number; range: Range }[] = [];
/**
 * Colours what the field's text names: the ranges of the names that the key did not change stay as they are, and
 * only those it did are made or taken away. A name in the text before the first character that changed is where it
 * was; one after the last is where it was, moved by what was added or taken out.
 */
function paint(field: HTMLElement, names: Name[], text: string) {
  // Nothing changed: the caret moved. Unless the field's text was put in anew, in nodes the ranges are not in.
  if (!ink || (text === painted && field.firstChild === paintedNode)) return;
  let same = 0;
  const shorter = Math.min(painted.length, text.length);
  while (same < shorter && painted.charCodeAt(same) === text.charCodeAt(same)) same++;
  let tail = 0;
  while (
    tail < shorter - same &&
    painted.charCodeAt(painted.length - 1 - tail) === text.charCodeAt(text.length - 1 - tail)
  )
    tail++;
  const moved = text.length - painted.length;
  const kept = new Map<string, Range>();
  for (const { start, end, range } of ranges) {
    const at = end <= same ? start : start >= painted.length - tail ? start + moved : -1;
    if (at < 0) ink.delete(range);
    else kept.set(`${at} ${end - start}`, range);
  }
  const nodes = nodesOf(field);
  ranges = names.map(({ start, end }) => {
    const key = `${start} ${end - start}`;
    let range = kept.get(key);
    kept.delete(key);
    if (!range) ink.add((range = new Range()));
    // A live range moves with the text the browser edits, but not past a character typed at its very start, and not
    // into a node that replaced its own: it is set again where it is not where its name is.
    const [from, fromOffset] = placeOf(nodes, start);
    const [to, toOffset] = placeOf(nodes, end, true);
    if (range.startContainer !== from || range.startOffset !== fromOffset) range.setStart(from, fromOffset);
    if (range.endContainer !== to || range.endOffset !== toOffset) range.setEnd(to, toOffset);
    return { start, end, range };
  });
  for (const range of kept.values()) ink.delete(range);
  painted = text;
  paintedNode = field.firstChild;
}
function unpaint() {
  ink?.clear();
  ranges = [];
  painted = "";
}

/** What is being typed at the caret: the first word after `/`, or a word after `@`, from `from` to `to`. */
type Typing = { kind: "/" | "@"; query: string; from: number; to: number };
function typingAt(text: string, caret: number): Typing | undefined {
  if (caret < 0) return undefined;
  const head = text.slice(0, caret);
  const command = /^\s*\/([\w.-]*)$/.exec(head);
  const tail = /\S*/y;
  tail.lastIndex = caret;
  const to = caret + tail.exec(text)![0].length;
  if (command) return { kind: "/", query: command[1]!, from: caret - command[1]!.length - 1, to };
  const named = /(?:^|\s)@(?:"([^"\n]*)|([^\s"]*))$/.exec(head.slice(head.lastIndexOf("\n") + 1));
  if (!named) return undefined;
  const query = named[1] ?? named[2]!;
  const quoted = named[1] !== undefined;
  // A quoted path with spaces ends at its closing quote; one that is not closed, at the caret, also where the next
  // quote is another reference's.
  const end = /[^"\n]*"/y;
  end.lastIndex = caret;
  const closing = end.exec(text)?.[0];
  return {
    kind: "@",
    query,
    from: caret - query.length - (quoted ? 2 : 1),
    to: quoted ? caret + (closing && !/\s@/.test(closing) ? closing.length : 0) : to,
  };
}

/** A choice of the list: what it shows, and what it puts into the field. */
type Choice = { kind: "command" | "skill" | "file" | "image" | "thread"; name: string; line: string; put: string };

const images = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|heic)$/i;
const code =
  /\.(html?|css|[cm]?[jt]sx?|json5?|py|rb|go|rs|swift|kt|java|c|cc|cpp|h|hpp|cs|php|sh|zsh|sql|vue|svelte|toml|ya?ml)$/i;
// Lucide's `file-code-corner`, `file-text` and `image`, as the design's list has them. Drawn from their paths here, and
// not imported: the thread's document imports them too, and the build would put the three in a script of their own,
// which the thread then needs beside the first paint: about 900 bytes more of it, for 600 of drawings.
const FileCodeCorner = createLucideIcon("file-code-corner", [
  [
    "path",
    { d: "M4 12.15V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2h-3.35" },
  ],
  ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
  ["path", { d: "m5 16-3 3 3 3" }],
  ["path", { d: "m9 22 3-3-3-3" }],
]);
const FileText = createLucideIcon("file-text", [
  [
    "path",
    {
      d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z",
    },
  ],
  ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
  ["path", { d: "M10 9H8" }],
  ["path", { d: "M16 13H8" }],
  ["path", { d: "M16 17H8" }],
]);
const Image = createLucideIcon("image", [
  ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2" }],
  ["circle", { cx: "9", cy: "9", r: "2" }],
  ["path", { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" }],
]);
const icons = {
  command: Command,
  skill: Sparkles,
  file: FileText,
  image: Image,
  thread: MessagesSquare,
  code: FileCodeCorner,
};
const kinds = { command: "Command", skill: "Skill", file: "File", image: "Image", thread: "Thread" };
/** Whether a name has the query in it, without regard to case. */
const has = (name: string, query: string) => name.toLowerCase().includes(query.toLowerCase());

/** The user's commands and the skills, by the place they are listed for, as the host last listed them. */
type Lists = { commands: Named[]; skills: Named[] };
const listed = new Map<string, Lists>();
/** Asks the host for the commands and the skills of a thread's folder, or of a project's. */
function list(sync: Sync, thread: string | undefined, project: string, set: (lists: Lists) => void) {
  sync.commands(thread ? { thread } : { project }).then(
    (lists) => {
      listed.set(thread ? `thread:${thread}` : `project:${project}`, lists);
      set(lists);
    },
    () => {},
  );
}

/**
 * Colours the field's references and completes them: `/` as the first word lists the commands and the skills, `@`
 * the files of the thread's folder and the other threads. The list opens upward, away from the line that is typed.
 * Arrows choose, Enter or Tab puts the choice into the field as its raw syntax, Escape closes; a press of the
 * pointer or a tap chooses too. While a question waits nothing is coloured or completed: what is sent then is an
 * answer, which names nothing.
 */
export function Completion({
  field,
  handle,
  sync,
  thread,
  project,
  asking,
}: {
  field: RefObject<HTMLDivElement | null>;
  handle: RefObject<Handle | undefined>;
  sync: Sync;
  thread: Thread | undefined;
  project: string;
  asking: boolean;
}) {
  const id = thread?.id;
  const at = id ? { thread: id } : { project };
  const [known, setKnown] = useState(() => listed.get(id ? `thread:${id}` : `project:${project}`));
  const [typing, setTyping] = useState<Typing>();
  const [chosen, setChosen] = useState(0);
  /**
   * The files of the last query that was answered, and of which place: until those of the next query are there, the
   * ones of the place that have what is typed in their path.
   */
  const [files, setFiles] = useState<{ at: string; files: string[] }>();
  /** The number of the newest query of files: the answer of an earlier one comes too late. */
  const asked = useRef(0);
  /** The `/` or `@` whose list Escape closed, until another one is typed. */
  const closed = useRef(-1);
  const composing = useRef(false);

  const commands = new Set([...(known?.commands ?? []), ...(known?.skills ?? [])].map((one) => one.name));
  // The commands of the place the field is of, which it colours, and again when a `/` opens their list.
  useEffect(() => list(sync, id, project, setKnown), [sync, id, project]);

  const subject = id ? `thread:${id}` : `project:${project}`;
  function look(open = true) {
    // An input method's text is looked at once it is committed.
    if (composing.current) return;
    const element = field.current!;
    const text = element.textContent!;
    // A first word is coloured when it is a command or a skill: else the host takes it as text.
    const names = asking ? [] : namesOf(text).filter((name) => name.kind !== "command" || commands.has(name.name));
    paint(element, names, text);
    const next = asking ? undefined : typingAt(text, caretOf(element, nodesOf(element)));
    if (next?.from !== closed.current) closed.current = -1;
    const shown = next && next.from !== closed.current && (open || typing) ? next : undefined;
    if (shown?.kind !== typing?.kind || shown?.query !== typing?.query || shown?.from !== typing?.from) {
      if (shown?.kind === "/" && typing?.kind !== "/") list(sync, id, project, setKnown);
      if (shown?.kind === "@" && shown.query !== typing?.query) {
        const query = ++asked.current;
        sync.files(at, shown.query).then(
          (found) => asked.current === query && setFiles({ at: subject, files: found.files }),
          () => {},
        );
      }
      setTyping(shown);
      setChosen(0);
    } else if (shown && shown.to !== typing?.to) setTyping(shown);
  }

  // The choices, as the list shows them.
  let choices: Choice[] = [];
  if (typing?.kind === "/") {
    // A command wins over a skill of its name, as on the host.
    const names = new Set(known?.commands.map((one) => one.name));
    choices = [
      ...(known?.commands ?? []).map((one) => ({ kind: "command" as const, ...one })),
      ...(known?.skills ?? []).filter((one) => !names.has(one.name)).map((one) => ({ kind: "skill" as const, ...one })),
    ]
      .filter((one) => has(one.name, typing.query))
      .sort((a, b) => Number(!a.name.startsWith(typing.query)) - Number(!b.name.startsWith(typing.query)))
      .map((one) => ({ kind: one.kind, name: `/${one.name}`, line: one.description, put: `/${one.name}` }));
  } else if (typing) {
    const projects = sync.projects.get();
    choices = [
      // A path the syntax cannot hold is not offered; one that would read as a thread, lose its `@` or be read from
      // the home folder is put from the thread's folder (host/gate.ts `toolPath`).
      ...(files?.at === subject ? files.files : [])
        .filter((path) => has(path, typing.query) && !/["\n]/.test(path))
        .map((path) => {
          const named = /^(thread:|@|~(\/|$))/.test(path) ? `./${path}` : path;
          return {
            kind: images.test(path) ? ("image" as const) : ("file" as const),
            name: path,
            line: "",
            put: /\s/.test(named) ? `@"${named}"` : `@${named}`,
          };
        }),
      ...sync.threads
        .get()
        .filter((one) => !one.archived && one.id !== thread?.id && one.title !== "" && has(one.title, typing.query))
        .slice(0, 20)
        .map((one) => ({
          kind: "thread" as const,
          name: one.title,
          line: projects.find((project) => project.id === one.project)?.name ?? "",
          put: `@thread:${one.id}`,
        })),
    ];
  }
  const open = typing !== undefined && choices.length > 0;
  const choice = open ? choices[Math.min(chosen, choices.length - 1)] : undefined;

  function put(choice: Choice) {
    const element = field.current!;
    const text = element.textContent!;
    const nodes = nodesOf(element);
    const [from, fromOffset] = placeOf(nodes, typing!.from);
    const [to, toOffset] = placeOf(nodes, typing!.to, true);
    getSelection()!.setBaseAndExtent(from, fromOffset, to, toOffset);
    // Through the browser's editing, so that an undo takes it out again, with a space after it: the one that
    // follows, past which the caret goes, else a new one.
    const spaced = /\s/.test(text[typing!.to] ?? "");
    document.execCommand("insertText", false, spaced ? choice.put : `${choice.put} `);
    if (spaced) getSelection()!.modify("move", "forward", "character");
  }

  useImperativeHandle(handle, () => ({
    typed: look,
    pressed(event: KeyboardEvent) {
      if (!open) return false;
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) setChosen((Math.min(chosen, choices.length - 1) + step + choices.length) % choices.length);
      // Where the pointer is a finger, the return key adds a line: a choice is tapped.
      else if ((event.key === "Enter" && !matchMedia("(pointer: coarse)").matches) || event.key === "Tab") {
        if (event.shiftKey) return false;
        put(choice!);
      } else if (event.key === "Escape") {
        closed.current = typing.from;
        setTyping(undefined);
      } else return false;
      event.preventDefault();
      return true;
    },
  }));

  // The field: an input method's text is not looked at until it is committed, the caret moves the list's word or
  // closes it, and the list closes when the field loses the keyboard.
  useEffect(() => {
    const element = field.current!;
    element.setAttribute("aria-autocomplete", "list");
    const started = () => {
      composing.current = true;
      setTyping(undefined);
    };
    // The composer looks at the text again then (web/composer.tsx).
    const ended = () => {
      composing.current = false;
    };
    const moved = () => {
      if (document.activeElement === element) look(false);
    };
    const left = () => setTyping(undefined);
    element.addEventListener("compositionstart", started);
    element.addEventListener("compositionend", ended);
    element.addEventListener("blur", left);
    document.addEventListener("selectionchange", moved);
    return () => {
      element.removeEventListener("compositionstart", started);
      element.removeEventListener("compositionend", ended);
      element.removeEventListener("blur", left);
      document.removeEventListener("selectionchange", moved);
    };
  });
  // Everything is coloured again when what is coloured changes: the commands, or a question that waits.
  // And when the script is there: the `/` or `@` that loaded it opens its list.
  useEffect(() => {
    unpaint();
    handle.current?.typed();
  }, [known, asking, handle]);
  useEffect(() => unpaint, []);
  // The field says which choice is chosen, and the list keeps it in view.
  useEffect(() => {
    const element = field.current!;
    if (open) {
      element.setAttribute("aria-controls", "completion");
      element.setAttribute("aria-activedescendant", `choice-${choices.indexOf(choice!)}`);
      document.getElementById(`choice-${choices.indexOf(choice!)}`)?.scrollIntoView({ block: "nearest" });
    } else {
      element.removeAttribute("aria-controls");
      element.removeAttribute("aria-activedescendant");
    }
  });

  if (!open) return null;
  const groups =
    typing.kind === "/"
      ? [["Commands and skills", choices] as const]
      : ([
          ["Project files", choices.filter((one) => one.kind !== "thread")],
          ["Threads", choices.filter((one) => one.kind === "thread")],
        ] as const);
  const both = groups.length === 2 && groups.every(([, some]) => some.length > 0);
  return (
    <div
      id="completion"
      role="listbox"
      aria-label={typing.kind === "/" ? "Commands and skills" : "Files and threads"}
      // Away from the line that is typed: over the field's box, as the design's list and the phone's.
      className={`absolute bottom-[calc(100%+9px)] -left-px z-2 max-h-[32vh] w-[min(364px,100%)] animate-slide overflow-auto overscroll-contain rounded-[16px] border border-edge bg-[color-mix(in_srgb,var(--card)_96%,transparent)] p-[6px] shadow-(--popup-shadow) backdrop-blur-[22px] backdrop-saturate-[140%] @phone:-right-px @phone:bottom-[calc(100%+5px)] @phone:max-h-[260px] @phone:w-auto @phone:rounded-[16px] @phone:p-[6px] ${
        both
          ? "@min-[660px]:grid @min-[660px]:max-h-[42vh] @min-[660px]:w-[min(587px,100%)] @min-[660px]:grid-cols-[2fr_3fr] @min-[660px]:px-0 @min-[660px]:py-[8px]"
          : ""
      }`}
      // The field keeps the keyboard, by the mouse's event: for the pointer's alone, WebKit on iOS takes it from the field,
      // which closes the list before it is tapped (#86).
      onMouseDown={(event) => event.preventDefault()}
    >
      {groups.map(
        ([label, some], group) =>
          some.length > 0 && (
            <div
              key={label}
              role="group"
              aria-label={label}
              className={
                both
                  ? `min-w-0 @min-[660px]:px-[10px] ${group > 0 ? "@min-[660px]:border-l @min-[660px]:border-line" : ""}`
                  : ""
              }
            >
              <div className="px-[13px] py-[7px] text-[12px] leading-[1.5] font-[480] tracking-[-0.005em] text-mut @phone:hidden">
                {label}
              </div>
              {some.map((one) => {
                const Icon = icons[one.kind === "file" && code.test(one.name) ? "code" : one.kind];
                const index = choices.indexOf(one);
                return (
                  <div
                    key={one.put}
                    id={`choice-${index}`}
                    role="option"
                    aria-selected={one === choice}
                    onClick={() => put(one)}
                    onPointerMove={() => index !== chosen && setChosen(index)}
                    className={`flex cursor-pointer items-center gap-[10px] rounded-[10px] px-[11px] py-[8.5px] text-[13.5px] leading-[20px] aria-selected:bg-soft @phone:gap-[11px] @phone:px-[11px] @phone:py-[10px] @phone:text-[14.5px] [&_svg]:size-[15px] [&_svg]:shrink-0 [&_svg]:text-mut @phone:[&_svg]:size-4 @phone:[&_svg]:text-(--ref-ink) ${both ? "@min-[660px]:gap-[9px] @min-[660px]:px-[11px] @min-[660px]:py-[8.5px]" : ""}`}
                  >
                    <Icon />
                    <span className="truncate whitespace-nowrap">{one.name}</span>
                    <small className="min-w-0 flex-1 truncate text-[12px] text-mut @phone:hidden">{one.line}</small>
                    <small className="ml-auto hidden shrink-0 text-[12px] text-mut @phone:block">
                      {kinds[one.kind]}
                    </small>
                    {one === choice && <CornerDownLeft className="ml-auto @phone:hidden" />}
                  </div>
                );
              })}
            </div>
          ),
      )}
    </div>
  );
}
