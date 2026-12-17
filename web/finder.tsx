// The design's "Navigation": the thread switcher (⌘J) and the palette (⌘K), each a dialog with a field and a list
// under it, for the keyboard first. The field keeps the keyboard and names the chosen entry
// (`aria-activedescendant`); the arrows choose, Enter runs, Escape closes. Part of the menus' script.
import { cn } from "cn";
import {
  CircleDot,
  CornerDownLeft,
  FileDiff,
  Moon,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  SquarePen,
  Sun,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog";
import type { Project, Thread } from "../host/contract.ts";
import { appearance } from "./appearance.ts";
import { Logo } from "./logo.tsx";
import { Mark } from "./mark.tsx";
import {
  composerField,
  hide,
  jumpToNext,
  newThread,
  openPage,
  openThread,
  show,
  useOpenings,
  withCommand,
} from "./navigate.ts";
import { setPanel } from "./side.ts";
import type { Sync } from "./sync.ts";
import { ago, finds, inboxGroups, reason } from "./threads.ts";

/**
 * An entry of a list: what it does, where the keyboard goes once it has (the composer's field, nowhere because what it
 * does opens something else, or back where it was), and how it is drawn, chosen or not.
 */
type Option = {
  key: string;
  label: string;
  run: () => void;
  then: "composer" | "none" | "back";
  draw: (chosen: boolean) => ReactNode;
};
/**
 * Draws an entry once for each of its two looks: an entry that did not change between two keys is the same element,
 * which React does not render again, so a key renders the entries that changed alone.
 */
const drawnOnce = (draw: (chosen: boolean) => ReactNode) => {
  const drawn = new Map<boolean, ReactNode>();
  return (chosen: boolean) => {
    if (!drawn.has(chosen)) drawn.set(chosen, draw(chosen));
    return drawn.get(chosen);
  };
};

/** A part of a list, under its label. */
type Section = { label?: ReactNode; name: string; options: Option[] };

/** A key as the design draws one. */
export function Key({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-[4px] border border-edge bg-card px-1 py-px font-sans text-[11px] leading-[1.35] font-[450] tracking-[0.01em] text-mut">
      {children}
    </kbd>
  );
}

const sectionLabel = "flex items-center gap-[7px] text-[12px] leading-[1.5] font-medium text-mut";

/** The list and its field: `sections` gives what the field's text finds. */
function List({
  placeholder,
  field,
  list,
  sections,
  ruled = false,
  foot,
  done,
}: {
  placeholder: string;
  field: string;
  list: string;
  sections: (query: string) => Section[];
  /** Whether a line is drawn between the parts. */
  ruled?: boolean;
  foot: ReactNode;
  done: (then: Option["then"]) => void;
}) {
  const [query, setQuery] = useState("");
  // The chosen entry by its key: the list can change under it, as another device changes the threads.
  const [chosen, setChosen] = useState<string>();
  // Every entry is drawn, and what the text does not find is hidden: a key changes the entries it finds or loses alone.
  const every = useMemo(() => sections(""), [sections]);
  const found = useMemo(() => sections(query), [sections, query]);
  const options = found.flatMap((section) => section.options);
  const shown = new Set(options);
  const index = options.findIndex((option) => option.key === chosen);
  const at = index >= 0 ? index : options.length > 0 ? 0 : -1;
  const domId = (option: Option) => `${id}-${option.key}`;
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  // The entry the arrows chose is in the view. Only then: finding where it is lays out the whole list.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    body.current?.querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);
  function run(option: Option) {
    done(option.then);
    option.run();
  }
  return (
    <>
      <div className="flex h-[59px] shrink-0 items-center gap-3 border-b border-edge px-[17px] text-mut">
        <Search className="size-[19px]" />
        <input
          role="combobox"
          aria-label={field}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={`${id}list`}
          aria-activedescendant={at >= 0 ? domId(options[at]!) : undefined}
          placeholder={placeholder}
          value={query}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setChosen(undefined);
            // What is found is shown from its start, where the first entry is chosen.
            body.current!.scrollTop = 0;
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (move !== undefined && options.length > 0) {
              event.preventDefault();
              moved.current = true;
              setChosen(options[(at + move + options.length) % options.length]!.key);
            } else if (event.key === "Enter" && at >= 0) {
              event.preventDefault();
              run(options[at]!);
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-[16px] leading-[1.5] text-fg outline-0 placeholder:text-mut"
        />
        <button type="button" aria-label="Close" onClick={() => done("back")} className="rounded-[7px]">
          <Key>Esc</Key>
        </button>
      </div>
      <div
        ref={body}
        id={`${id}list`}
        role="listbox"
        aria-label={list}
        className="min-h-0 flex-1 overflow-auto overscroll-contain p-2"
      >
        {every.map((section, part) => (
          <div
            key={section.name}
            role="group"
            aria-label={section.name}
            hidden={!section.options.some((option) => shown.has(option))}
            className={cn(
              ruled &&
                "[&:not([hidden])~&:not([hidden])]:mt-[5px] [&:not([hidden])~&:not([hidden])]:border-t [&:not([hidden])~&:not([hidden])]:border-line [&:not([hidden])~&:not([hidden])]:pt-[5px]",
            )}
          >
            {found[part]!.label}
            {section.options.map((option) => (
              <div
                key={option.key}
                id={domId(option)}
                role="option"
                hidden={!shown.has(option)}
                aria-selected={option === options[at]}
                aria-label={option.label}
                onClick={() => run(option)}
                // Drawn only near the view: a list of hundreds opens and filters at once.
                className="cursor-pointer rounded-[9px] [contain-intrinsic-size:auto_42px] [content-visibility:auto] aria-selected:bg-(--select)"
              >
                {option.draw(option === options[at])}
              </div>
            ))}
          </div>
        ))}
        {options.length === 0 && <p className="py-[30px] text-center text-[13px] text-mut">Nothing found</p>}
      </div>
      <div className="flex min-h-[41px] shrink-0 items-center gap-[18px] border-t border-line bg-(--rail) px-[17px] py-[7px] text-[12px] text-mut max-[580px]:gap-[10px] max-[580px]:px-[9px] [&>span]:flex [&>span]:items-center [&>span]:gap-1">
        <span>
          <Key>↑</Key>
          <Key>↓</Key> Navigate
        </span>
        {foot}
      </div>
    </>
  );
}

/** One of the two dialogs: its title, for who cannot see it, and its list. */
function Finder({ open, title, ...list }: { open: boolean; title: string } & Omit<Parameters<typeof List>[0], "done">) {
  // Where the keyboard goes once the dialog is closed: see `Option`. Back, unless what was chosen says otherwise.
  const then = useRef<Option["then"]>("back");
  const openings = useOpenings(open);
  useEffect(() => {
    then.current = "back";
  }, [openings]);
  return (
    <Dialog open={open} onOpenChange={(open) => open || hide()}>
      <DialogContent
        showCloseButton={false}
        finalFocus={() => (then.current === "composer" ? (composerField() ?? true) : then.current === "back")}
        className="flex max-h-[min(585px,80dvh)] w-[min(94vw,536px)] max-w-none flex-col gap-0 overflow-hidden rounded-[17px] border border-edge bg-[color-mix(in_srgb,var(--card)_97%,transparent)] p-0 text-[14px] text-fg shadow-(--popup-shadow) ring-0 backdrop-blur-[22px] backdrop-saturate-[140%] data-open:animate-slide sm:max-w-none dark:ring-0"
      >
        <DialogTitle className="absolute size-px overflow-hidden [clip-path:inset(50%)]">{title}</DialogTitle>
        <List
          key={openings}
          {...list}
          done={(next) => {
            then.current = next;
            if (next === "back") hide();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** A dot of the inbox's colours, or of the rest. */
const dot = { "Needs you": "bg-wait", Unread: "bg-news", Recent: "bg-note" } as const;

/** The thread switcher (⌘J): the inbox's groups, without the thread that is open and the archive. */
export function Switcher({ sync, open, thread }: { sync: Sync; open: boolean; thread: Thread | undefined }) {
  const threads = useSyncExternalStore(sync.threads.subscribe, sync.threads.get);
  const projects = useSyncExternalStore(sync.projects.subscribe, sync.projects.get);
  const current = thread?.id;
  const sections = useMemo(() => {
    const names = new Map(projects.map((project) => [project.id, project.name]));
    const now = Date.now();
    // Each thread's entry is made once, and found or not by what is typed.
    const groups = inboxGroups(
      threads.filter((row) => !row.archived),
      current,
    ).map((group) => ({
      name: group.name,
      rows: group.rows.map((row) => {
        const project = names.get(row.project) ?? "";
        const title = row.title || "New thread";
        const option: Option = {
          key: row.id,
          label: `Open ${title}`,
          then: "composer",
          run: () => openThread(row.id),
          draw: drawnOnce((chosen) => (
            <div className="grid grid-cols-[19px_minmax(0,1fr)_auto] items-center gap-[13px] px-[11px] py-[10px] leading-[1.4] max-[580px]:gap-[9px] max-[435px]:px-2">
              <Mark name={project} className="mt-px text-mut" />
              <div className="min-w-0">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate text-[14px] font-[535]">{title}</span>
                  <span className="max-w-[34%] shrink-0 truncate text-[11.5px] text-mut">{project}</span>
                </div>
                <div className="mt-[3px] truncate text-[12.5px] text-mut">
                  {reason(row) ? (
                    <em className="font-[480] text-(--caution) not-italic">{reason(row)}</em>
                  ) : (
                    row.lastLine
                  )}
                </div>
              </div>
              {chosen ? (
                <CornerDownLeft className="mt-[2px] h-[15px] w-[17px]" />
              ) : (
                <time className="mt-[2px] h-[15px] text-[11.5px] text-note">{ago(row.activity, now)}</time>
              )}
            </div>
          )),
        };
        return { row, project, option };
      }),
    }));
    return (query: string): Section[] =>
      groups.map((group) => {
        const found = group.rows.filter(({ row, project }) => finds(row, project, query));
        return {
          name: group.name,
          label: (
            <div className={cn(sectionLabel, "px-[10px] pt-2 pb-[5px]")}>
              <span className={cn("size-[6px] rounded-full", dot[group.name])} />
              {group.name}
              <span className="text-[11px] font-[440] text-note">{found.length}</span>
            </div>
          ),
          options: found.map(({ option }) => option),
        };
      });
  }, [threads, projects, current]);
  return (
    <Finder
      open={open}
      title="Switch threads"
      placeholder="Switch threads…"
      field="Find a thread"
      list="Threads"
      sections={sections}
      ruled
      foot={
        <>
          <span>
            <Key>↵</Key> Open
          </span>
          <span className="ml-auto max-[435px]:hidden">
            <button
              type="button"
              className="flex items-center gap-1 rounded-[7px]"
              onClick={() => jumpToNext(sync.threads.get(), current)}
            >
              <Key>⌥ J</Key> Next
            </button>
          </span>
        </>
      }
    />
  );
}

/** An entry of the palette: an icon, its name, and at the end a key or a project. */
function Command({ icon, name, end, chosen }: { icon: ReactNode; name: string; end?: string; chosen: boolean }) {
  return (
    <div className="flex w-full items-center gap-[13px] px-[14px] py-[11px] text-[13.5px] leading-[1.5] whitespace-nowrap [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-mut">
      {icon}
      <span className="truncate">{name}</span>
      <span className="ml-auto max-w-[36%] shrink-0 truncate text-[12px] text-mut">{end}</span>
      {chosen && <CornerDownLeft />}
    </div>
  );
}

/**
 * The palette (⌘K): the commands that exist now, then the threads that are not archived, both found by what is typed.
 * Keyboard shortcuts and Thread history are `v0.4`.
 */
export function Palette({
  sync,
  open,
  project,
  thread,
}: {
  sync: Sync;
  open: boolean;
  /** Where a new thread is started: none while there is no project. */
  project: Project | undefined;
  thread: Thread | undefined;
}) {
  const threads = useSyncExternalStore(sync.threads.subscribe, sync.threads.get);
  const projects = useSyncExternalStore(sync.projects.subscribe, sync.projects.get);
  const dark = useSyncExternalStore(appearance.subscribe, appearance.get) === "dark";
  const sections = useMemo(() => {
    const names = new Map(projects.map((project) => [project.id, project.name]));
    const commands: (Omit<Option, "draw"> & { icon: ReactNode; end?: string })[] = [];
    if (thread) {
      const pinned = thread.pinned;
      commands.push({
        key: "changes",
        label: "Review changes",
        icon: <FileDiff />,
        then: "none",
        run: () => setPanel(true),
      });
      commands.push({
        key: "pin",
        label: pinned ? "Unpin thread" : "Pin thread",
        icon: pinned ? <PinOff /> : <Pin />,
        then: "back",
        run: () => void sync.updateThread(thread.id, { pinned: !pinned }).catch(console.error),
      });
    }
    if (project)
      commands.push({
        key: "new",
        label: "New thread",
        icon: <SquarePen />,
        end: withCommand("⇧ O"),
        then: "composer",
        run: () => newThread(project.id),
      });
    if (project)
      commands.push({
        key: "issues",
        label: "Issues",
        icon: <CircleDot />,
        end: project.name,
        then: "none",
        run: () => show({ kind: "menu", search: false, issues: project.id }),
      });
    commands.push(
      { key: "project", label: "New project", icon: <Plus />, then: "none", run: () => openPage("/projects/new") },
      {
        key: "menu",
        label: "Projects and threads",
        icon: <Logo className="size-4 text-mut" />,
        end: withCommand("⇧ B"),
        then: "none",
        run: () => show({ kind: "menu", search: false }),
      },
      {
        key: "appearance",
        label: dark ? "Light appearance" : "Dark appearance",
        icon: dark ? <Sun /> : <Moon />,
        then: "back",
        run: appearance.toggle,
      },
      { key: "settings", label: "Settings", icon: <Settings />, then: "none", run: () => openPage("/settings") },
    );
    const drawn = commands.map(({ icon, end, ...command }): Option => ({
      ...command,
      draw: drawnOnce((chosen) => <Command icon={icon} name={command.label} end={end} chosen={chosen} />),
    }));
    // Each thread's entry is made once, and found or not by what is typed.
    const rows = threads
      .filter((row) => !row.archived)
      .map((row) => {
        const project = names.get(row.project) ?? "";
        const title = row.title || "New thread";
        const option: Option = {
          key: row.id,
          label: title,
          then: "composer",
          run: () => openThread(row.id),
          draw: drawnOnce((chosen) => (
            <Command icon={<Mark name={project} className="text-mut" />} name={title} end={project} chosen={chosen} />
          )),
        };
        return { row, project, option };
      });
    return (query: string): Section[] => {
      const words = query.toLocaleLowerCase().trim();
      const label = (name: string) => <div className={cn(sectionLabel, "px-[14px] pt-[10px] pb-[6px]")}>{name}</div>;
      return [
        {
          name: "Commands",
          label: label("Commands"),
          options: drawn.filter((command) => command.label.toLocaleLowerCase().includes(words)),
        },
        {
          name: "Threads",
          label: label("Threads"),
          options: rows.filter(({ row, project }) => finds(row, project, query)).map(({ option }) => option),
        },
      ];
    };
  }, [sync, threads, projects, project, thread, dark]);
  return (
    <Finder
      open={open}
      title="Commands"
      placeholder="Find a thread or run a command…"
      field="Search commands and threads"
      list="Commands and threads"
      sections={sections}
      foot={
        <span>
          <Key>↵</Key> Select
        </span>
      }
    />
  );
}
