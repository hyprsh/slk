// The logo's Hub popover on desktop (aligned with #73's unified Threads Hub): an anchored floating popover under the
// logo with an "Inbox ▾" scope dropdown (Inbox, Projects with marks & counts, Add project, Archive, Settings), inline
// Search threads input, filter chips (All, Needs you, Unread + Mark read), grouped rows with hover/context actions,
// and keyboard shortcut footer. On phone/Duo the logo opens the full pushed PhoneThreads Hub (web/phone.tsx).
import { cn } from "cn";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  Ellipsis,
  Inbox,
  Mail,
  MailOpen,
  PenLine,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Settings2,
  SquarePen,
  X,
} from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Dialog, DialogContent } from "@/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from "@/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import type { Project, Thread } from "../host/contract.ts";
import { inbox, needs } from "../host/inbox.ts";
import { IconButton, QuietButton } from "./controls.tsx";
import { type Handover, Item, popup, Zero, zeroButton } from "./entries.tsx";
import { Key } from "./finder.tsx";
import { logoClass } from "./header.tsx";
import { Issues } from "./issue-list.tsx";
import { Logo } from "./logo.tsx";
import { Mark } from "./mark.tsx";
import {
  hide,
  jumpToNext,
  newThread,
  openPage,
  openThread,
  show,
  surface,
  useOpenings,
  useSurface,
  withCommand,
} from "./navigate.ts";
import { PhoneThreads } from "./phone.tsx";
import { layout } from "./side.ts";
import type { Sync } from "./sync.ts";
import { ago, finds, type Group, inboxGroups, reason } from "./threads.ts";

/** What the Hub lists: the inbox, a project by its id, or the archive. */
type Scope = "inbox" | "archive" | string;
/** Which threads of the current scope: all, needs you, or unread. Or a project's issues in their place. */
type Filter = "All" | "Needs you" | "Unread" | "Issues";

const actionButtonClass =
  "absolute top-[8px] right-[8px] inline-flex size-[26px] shrink-0 items-center justify-center rounded-[7px] border-0 text-mut opacity-0 outline-none transition-[background-color,color] duration-[140ms] select-none group-hover/row:opacity-100 group-focus-within/row:opacity-100 hover:bg-soft hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus focus-visible:outline-solid aria-expanded:bg-soft data-popup-open:opacity-100 dark:hover:bg-soft pointer-coarse:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

/** A thread's actions menu: pin, read or unread, rename, archive or restore. */
function Actions({
  sync,
  thread,
  title,
  current,
  contextOpen,
  onContextClose,
  failed,
}: {
  sync: Sync;
  thread: Thread;
  title: string;
  /** The thread of the frame, which is read while it is shown. */
  current: boolean;
  contextOpen: boolean;
  onContextClose: () => void;
  failed: (error: Error) => void;
}) {
  // The menu is mounted lazily on first click or right-click so opening/searching hundreds of rows stays instant.
  // Once mounted, it stays controlled (`open` + `onOpenChange`) for both `…` clicks and right-clicks.
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const shown = open || contextOpen;
  if (!mounted && !contextOpen) {
    return (
      <button
        type="button"
        aria-label={`Actions for ${title}`}
        aria-haspopup="menu"
        className={actionButtonClass}
        onClick={(event) => {
          setFocused(document.activeElement === event.currentTarget);
          setMounted(true);
          setOpen(true);
        }}
      >
        <Ellipsis />
      </button>
    );
  }
  const change = (patch: Parameters<Sync["updateThread"]>[1]) => () =>
    void sync.updateThread(thread.id, patch).catch(failed);
  const gone = sync.projects.get().find((project) => project.id === thread.project)?.deleted === true;
  const button = (props: ComponentProps<typeof IconButton> = {}) => (
    <IconButton
      {...props}
      aria-label={`Actions for ${title}`}
      aria-haspopup="menu"
      autoFocus={focused}
      className="absolute top-[8px] right-[8px] size-[26px] opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100 [&_svg:not([class*='size-'])]:size-4"
    >
      <Ellipsis />
    </IconButton>
  );
  return (
    <DropdownMenu
      open={shown}
      onOpenChange={(next) => {
        setMounted(true);
        setOpen(next);
        if (!next) {
          setFocused(false);
          if (contextOpen) onContextClose();
        }
      }}
    >
      <DropdownMenuTrigger render={button()} />
      <DropdownMenuContent align="end" sideOffset={5} className={cn(popup, "min-w-[214px]")}>
        {!thread.archived && (
          <Item onClick={change({ pinned: !thread.pinned })}>
            {thread.pinned ? <PinOff /> : <Pin />}
            {thread.pinned ? "Unpin thread" : "Pin thread"}
          </Item>
        )}
        {/* The thread on screen is read while it is shown: it would be read again at once. */}
        {!current && (
          <Item onClick={change({ unread: !thread.unread })}>
            {thread.unread ? <MailOpen /> : <Mail />}
            {thread.unread ? "Mark as read" : "Mark as unread"}
          </Item>
        )}
        <Item onClick={() => show({ kind: "rename", thread })}>
          <PenLine />
          Rename thread
        </Item>
        <DropdownMenuSeparator className="mx-2 my-[5px] bg-line" />
        {thread.archived ? (
          // A thread of a deleted project stays in the archive.
          <Item disabled={gone} onClick={change({ archived: false })}>
            <ArchiveRestore />
            {gone ? "Its project was deleted" : "Move to inbox"}
          </Item>
        ) : (
          <Item className="text-red [&>svg]:text-red" onClick={change({ archived: true })}>
            <Archive />
            Archive thread
          </Item>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A thread row in the desktop Hub: title, activity time, project + last line or --caution reason, plus hover `…`
 * and right-click context actions. In a section with `data-short`, the design's Recent, it has no second line: by a
 * style, which the first key of a search takes away without a change to any row.
 */
const Row = memo(function Row({
  sync,
  thread,
  project,
  current,
  dots,
  now,
  failed,
}: {
  sync: Sync;
  thread: Thread;
  /** The project's name, or nothing in a project's own list. */
  project: string | undefined;
  current: boolean;
  dots: boolean;
  now: number;
  failed: (error: Error) => void;
}) {
  const [contextOpen, setContextOpen] = useState(false);
  const [need] = needs(thread);
  const title = thread.title || "New thread";
  const why = reason(thread);
  const line = why ?? thread.lastLine;
  return (
    <div
      onContextMenu={(event) => {
        event.preventDefault();
        setContextOpen(true);
      }}
      className={`group/row relative rounded-[10px] ${
        current ? "bg-soft" : "hover:bg-hover focus-within:bg-hover has-data-popup-open:bg-hover"
      }`}
    >
      <button
        type="button"
        data-row=""
        aria-current={current ? "page" : undefined}
        onClick={() => openThread(thread.id)}
        className={`flex w-full flex-col gap-[2px] rounded-[10px] pr-[12px] text-left outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-focus py-[9.5px] in-data-short:py-[9px] ${dots ? "pl-[24px]" : "pl-[11px]"}`}
      >
        <span className="relative flex min-w-0 items-center gap-[7px]">
          {dots && need && (
            <span
              title={need === "unread" ? "Unread" : "Needs you"}
              className={`absolute top-[calc(50%-3px)] -left-[12px] size-[6px] rounded-full ${
                need === "unread" ? "bg-news" : "bg-wait"
              }`}
            />
          )}
          <strong
            className={`truncate text-[13.5px] tracking-[-0.01em] ${
              need !== undefined || current ? "font-[570]" : "font-[470]"
            }`}
          >
            {title}
          </strong>
          {thread.pinned && <Pin aria-label="Pinned" className="-ml-[2px] size-[11px] shrink-0 text-mut" />}
          <time className="ml-auto text-[11.5px] whitespace-nowrap text-note tabular-nums group-hover/row:opacity-0 group-focus-within/row:opacity-0 group-has-data-popup-open/row:opacity-0 pointer-coarse:pr-[27px] pointer-coarse:opacity-100!">
            {ago(thread.activity, now)}
          </time>
        </span>
        {(project || line) && (
          <span className="block in-data-short:hidden min-w-0 truncate text-[12.5px] leading-[1.45] font-[405] tracking-[-0.008em] text-mut">
            {project !== undefined && (
              <>
                <span className="font-[425]">{project}</span>
                {line && <span className="mx-[5px]">·</span>}
              </>
            )}
            {why ? <em className="font-[480] text-(--caution) not-italic">{line}</em> : line}
          </span>
        )}
      </button>
      <Actions
        sync={sync}
        thread={thread}
        title={title}
        current={current}
        contextOpen={contextOpen}
        onContextClose={() => setContextOpen(false)}
        failed={failed}
      />
    </div>
  );
});

/** The unified desktop Threads Hub inside the anchored logo popover. */
function Threads({
  sync,
  projects,
  allProjects,
  scope,
  choose,
  filter,
  setFilter,
  searching,
  current,
  frame,
}: {
  sync: Sync;
  projects: readonly Project[];
  allProjects: readonly Project[];
  scope: Scope;
  choose: (scope: Scope) => void;
  filter: Filter;
  setFilter: (filter: Filter) => void;
  searching: boolean;
  current: string | undefined;
  frame: Project | undefined;
}) {
  const threads = useSyncExternalStore(sync.threads.subscribe, sync.threads.get);
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState("");
  // Keep stable callback and reference time while open so unchanged rows skip re-render.
  const [failed] = useState(() => (error: Error) => setProblem(error.message));
  const [now] = useState(Date.now);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  const project = projects.find((item) => item.id === scope);
  const archive = scope === "archive";
  const target = project ?? frame;
  const name = archive ? "Archive" : (project?.name ?? "Inbox");
  const names = new Map(allProjects.map((item) => [item.id, item.name]));

  const inboxCount = (() => {
    const counts = inbox(threads);
    return counts.needsYou + counts.unread;
  })();
  const archiveCount = threads.filter((thread) => thread.archived).length;
  const projectCounts = new Map<string, number>();
  for (const thread of threads) {
    if (!thread.archived) projectCounts.set(thread.project, (projectCounts.get(thread.project) ?? 0) + 1);
  }

  const groups: Group[] | undefined = scope === "inbox" ? inboxGroups(threads) : undefined;
  const inScope = (thread: Thread) =>
    archive ? thread.archived : project ? thread.project === project.id && !thread.archived : true;
  const inInbox = groups && new Set(groups.flatMap((group) => group.rows));
  const passes = (thread: Thread) => {
    const [first] = needs(thread);
    return filter === "All" || (filter === "Unread" ? first === "unread" : first !== undefined && first !== "unread");
  };
  const issues = project !== undefined && filter === "Issues" ? project : undefined;
  const listed = threads.filter((thread) => (inInbox ? inInbox.has(thread) : inScope(thread)) && passes(thread));
  const trimmed = query.trim();
  const found = new Set(
    trimmed ? listed.filter((thread) => finds(thread, names.get(thread.project) ?? "", trimmed)) : listed,
  );
  const rows = listed.filter((thread) => found.has(thread));
  // Also while searching: without the groups the first key would put every row into the page anew.
  const grouped = groups !== undefined && filter === "All";
  const sections: (Group | { name: undefined; rows: Thread[] })[] = grouped
    ? groups
    : [{ name: undefined, rows: listed }];

  function moved(event: KeyboardEvent<HTMLElement>) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>(":not([hidden]) > * > [data-row]")];
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    all[Math.min(Math.max(at + step, 0), all.length - 1)]!.focus();
  }

  const headButton = "size-[30px] rounded-[8px] [&_svg:not([class*='size-'])]:size-4";
  const hasUnread = rows.some((thread) => thread.unread);
  return (
    <div className="flex max-h-[min(640px,var(--available-height)-2px)] min-h-[min(410px,var(--available-height)-2px)] min-w-0 flex-col font-sans text-[13.5px] leading-[1.4] tracking-[-0.012em]">
      {/* Top bar: "Inbox ▾" scope dropdown + project settings / new thread / settings */}
      <div className="flex shrink-0 items-center gap-[3px] px-3 pt-[11px] pb-[8px] pl-[14px]">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <QuietButton
                aria-label={`Scope: ${name}`}
                title={project?.folder ?? `Scope: ${name}`}
                className="-ml-1 min-w-0 shrink gap-[7px] rounded-[10px] py-[5px] pr-[9px] pl-[6px] text-[15.5px] font-[590] tracking-[-0.02em]"
              >
                <Logo className="size-[19px] shrink-0" />
                <span className="truncate">{name}</span>
                <ChevronDown className="size-[14px] shrink-0 text-mut" />
              </QuietButton>
            }
          />
          <DropdownMenuContent align="start" sideOffset={6} aria-label="Scope" className={cn(popup, "min-w-[236px]")}>
            <Item onClick={() => choose("inbox")}>
              <Inbox />
              <span>Inbox</span>
              {inboxCount > 0 && <span className="ml-auto text-[12px] text-hint tabular-nums">{inboxCount}</span>}
              {scope === "inbox" && <Check className={inboxCount > 0 ? "text-fg!" : "ml-auto text-fg!"} />}
            </Item>
            <DropdownMenuSeparator className="mx-2 my-[5px] bg-line" />
            {projects.map((item) => {
              const count = projectCounts.get(item.id) ?? 0;
              return (
                <Item key={item.id} onClick={() => choose(item.id)}>
                  <Mark name={item.name} className={item.folderMissing ? "text-red" : "text-mut"} />
                  <span className="truncate">{item.name}</span>
                  {item.folderMissing && <span className="shrink-0 text-[11.5px] text-red">missing</span>}
                  {count > 0 && <span className="ml-auto text-[12px] text-hint tabular-nums">{count}</span>}
                  {scope === item.id && <Check className={count > 0 ? "text-fg!" : "ml-auto text-fg!"} />}
                </Item>
              );
            })}
            <Item onClick={() => openPage("/projects/new")}>
              <Plus />
              Add project
            </Item>
            <DropdownMenuSeparator className="mx-2 my-[5px] bg-line" />
            <Item onClick={() => choose("archive")}>
              <Archive />
              <span>Archive</span>
              {archiveCount > 0 && <span className="ml-auto text-[12px] text-hint tabular-nums">{archiveCount}</span>}
              {scope === "archive" && <Check className={archiveCount > 0 ? "text-fg!" : "ml-auto text-fg!"} />}
            </Item>
            <Item onClick={() => openPage("/settings")}>
              <Settings />
              Settings
            </Item>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="ml-auto flex items-center gap-[2px]">
          {project && (
            <IconButton
              aria-label={`Edit ${project.name}`}
              title={`Edit ${project.name}`}
              className={headButton}
              onClick={() => openPage(`/project/${project.id}/settings`)}
            >
              <Settings2 />
            </IconButton>
          )}
          {!archive && target && (
            <IconButton
              aria-label={project ? `New thread in ${project.name}` : "New thread"}
              title={project ? `New thread in ${project.name}` : `New thread · ${withCommand("⇧O")}`}
              className={cn(headButton, "text-fg")}
              onClick={() => newThread(target.id)}
            >
              <SquarePen />
            </IconButton>
          )}
          <IconButton
            aria-label="Settings"
            title="Settings"
            className={headButton}
            onClick={() => openPage("/settings")}
          >
            <Settings />
          </IconButton>
        </div>
      </div>

      {/* Always-visible inline search */}
      <div className="px-[14px] pb-[9px]">
        <label className="flex h-[35px] items-center gap-2 rounded-[10px] bg-soft px-[11px] text-mut">
          <Search className="size-[14.5px] shrink-0" />
          <input
            ref={searchRef}
            aria-label={issues ? "Search issues" : "Search threads"}
            placeholder={issues ? "Search issues…" : `Search ${name}…`}
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // First Escape clears a typed query; second Escape closes the Hub popover.
              if (event.key === "Escape" && query !== "") {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-0 placeholder:text-mut pointer-coarse:text-[16px]"
          />
          {query !== "" && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
              className="flex size-5 items-center justify-center rounded-full text-mut hover:bg-hover hover:text-fg"
            >
              <X className="size-3.5" />
            </button>
          )}
        </label>
      </div>

      {/* Filter chips + Mark read */}
      {!archive && (
        <div role="group" aria-label="Filter threads" className="flex items-center gap-[6px] px-[14px] pb-[10px]">
          {(["All", "Needs you", "Unread", "Issues"] as const).map((option) => {
            // The issues are a project's.
            if (option === "Issues" && !project) return null;
            const active = filter === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(option)}
                className={cn(
                  "inline-flex h-[27px] items-center gap-[5px] rounded-full border px-[10px] text-[12px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus",
                  active
                    ? "border-fg bg-fg text-on"
                    : "border-line bg-transparent text-mut hover:bg-hover hover:text-fg",
                )}
              >
                {option === "Needs you" && <span className="size-[6px] rounded-full bg-wait" />}
                {option === "Unread" && <span className="size-[6px] rounded-full bg-news" />}
                {option}
              </button>
            );
          })}
          {hasUnread && !issues && (
            <button
              type="button"
              onClick={async () => {
                try {
                  for (const thread of rows) if (thread.unread) await sync.updateThread(thread.id, { unread: false });
                } catch (error) {
                  failed(error as Error);
                }
              }}
              className="ml-auto rounded-[6px] px-[6px] py-[4px] text-[12px] font-[490] whitespace-nowrap text-mut transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
            >
              Mark read
            </button>
          )}
        </div>
      )}

      {problem && (
        <p role="alert" className="-mt-1 mb-2 px-[18px] text-[12.5px] text-red">
          {problem}
        </p>
      )}

      <nav
        aria-label={issues ? "Issues" : "Threads"}
        onKeyDown={moved}
        className="min-h-0 flex-[0_1_auto] overflow-auto overscroll-contain px-2 pb-[10px]"
      >
        {issues && <Issues sync={sync} project={issues} query={trimmed} />}
        {sections.map(
          (section) =>
            !issues &&
            (!grouped || section.rows.length > 0) && (
              <section
                key={section.name ?? ""}
                hidden={!section.rows.some((thread) => found.has(thread))}
                aria-label={section.name}
                data-short={section.name === "Recent" && trimmed === "" ? "" : undefined}
                className={cn(
                  grouped &&
                    "[&+&]:before:mx-[10px] [&+&]:before:mt-[8px] [&+&]:before:mb-[10px] [&+&]:before:block [&+&]:before:h-px [&+&]:before:bg-line [&+&]:before:content-['']",
                )}
              >
                {section.name && (
                  <div className="flex items-center gap-[6px] px-[10px] pt-[2px] pb-[5px] text-[11.5px] leading-[1.5] font-[540] text-mut">
                    {section.name !== "Recent" && (
                      <span
                        className={cn("size-[6px] rounded-full", section.name === "Needs you" ? "bg-wait" : "bg-news")}
                      />
                    )}
                    {section.name}
                    {section.name !== "Recent" && (
                      <span className="text-[11px] font-[440] text-hint tabular-nums">
                        {section.rows.filter((thread) => found.has(thread)).length}
                      </span>
                    )}
                  </div>
                )}
                {section.rows.map((thread) => (
                  <div
                    key={thread.id}
                    hidden={!found.has(thread)}
                    className="mb-[2px] [contain-intrinsic-size:auto_58px] [content-visibility:auto] last:mb-0"
                  >
                    <Row
                      sync={sync}
                      thread={thread}
                      project={project ? undefined : (names.get(thread.project) ?? "")}
                      current={thread.id === current}
                      dots={!grouped}
                      now={now}
                      failed={failed}
                    />
                  </div>
                ))}
              </section>
            ),
        )}
        {rows.length === 0 &&
          !issues &&
          (trimmed ? (
            <Zero icon={<Search />} text="No matching threads" />
          ) : (
            <Zero
              icon={<Inbox />}
              text={
                filter === "Unread"
                  ? "All caught up"
                  : filter === "Needs you"
                    ? "Nothing needs your input"
                    : archive
                      ? "No archived threads"
                      : "No threads yet"
              }
            >
              {filter !== "All" ? (
                <QuietButton className={zeroButton} onClick={() => setFilter("All")}>
                  Show all threads
                </QuietButton>
              ) : archive ? (
                <QuietButton className={zeroButton} onClick={() => choose("inbox")}>
                  <Inbox />
                  Inbox
                </QuietButton>
              ) : (
                target && (
                  <QuietButton className={zeroButton} onClick={() => newThread(target.id)}>
                    <Plus />
                    Start a thread
                  </QuietButton>
                )
              )}
            </Zero>
          ))}
      </nav>

      {grouped && (
        <div className="mt-auto flex shrink-0 items-center justify-between gap-1 border-t border-line bg-[color-mix(in_srgb,var(--rail)_70%,var(--card))] px-[14px] py-[9px] text-[12px] text-mut">
          <QuietButton
            className="gap-[7px] px-[6px] py-[4px] text-[12px] leading-[1.5] text-mut"
            disabled={groups[0]!.rows.every((thread) => thread.id === current)}
            onClick={() => jumpToNext(threads, current)}
          >
            Next thread <Key>⌥ J</Key>
          </QuietButton>
          <QuietButton
            className="gap-[7px] px-[6px] py-[4px] text-[12px] leading-[1.5] text-mut"
            onClick={() => show({ kind: "switcher" })}
          >
            All threads <Key>{withCommand("J")}</Key>
          </QuietButton>
        </div>
      )}
    </div>
  );
}

/**
 * The logo's button, whose look is `children`, and the Hub it opens: anchored floating popover on desktop (zero
 * column shift) or full pushed Threads Hub on compact phone / Duo closed / upright Duo.
 */
export function Workspace({
  sync,
  current,
  frame,
  label,
  children,
  defaultOpen,
  autoFocus,
}: Handover & {
  sync: Sync;
  current: string | undefined;
  frame: Project | undefined;
  label: string;
  children: ReactNode;
}) {
  const open = useSurface();
  const shown = open?.kind === "menu";
  const openings = useOpenings(shown);
  const { phone: sheet, panes } = useSyncExternalStore(layout.subscribe, layout.get);
  const allProjects = useSyncExternalStore(sync.projects.subscribe, sync.projects.get);
  const projects = allProjects.filter((project) => !project.deleted);
  // Unfolding into wide two-pane mode hands the compact Hub modal off to the leading pane cleanly.
  useEffect(() => {
    if (panes && surface.get()?.kind === "menu") hide();
  }, [panes]);
  // Scope and filter stay chosen while the page is open.
  const [scope, setScope] = useState<Scope>("inbox");
  const [chosen, setFilter] = useState<Filter>("All");
  const known = scope === "inbox" || scope === "archive" || projects.some((project) => project.id === scope);
  // The issues are a project's, which may be gone.
  const filter = chosen === "Issues" && (!known || scope === "inbox" || scope === "archive") ? "All" : chosen;
  const choose = (next: Scope) => {
    setScope(next);
    setFilter("All");
  };
  useEffect(() => {
    if (defaultOpen) show({ kind: "menu", search: false });
  }, [defaultOpen]);
  // Opened at a project's issues, from the `…` menu, the palette or an issue's page; or to search threads.
  const issues = open?.kind === "menu" ? open.issues : undefined;
  const searching = open?.kind === "menu" && open.search;
  useLayoutEffect(() => {
    if (issues !== undefined) {
      setScope(issues);
      setFilter("Issues");
    } else if (searching) setFilter((filter) => (filter === "Issues" ? "All" : filter));
  }, [issues, searching, openings]);
  const popupRef = useRef<HTMLDivElement>(null);
  const body = shown && (
    <Threads
      key={`${openings} ${known ? scope : "inbox"}`}
      sync={sync}
      projects={projects}
      allProjects={allProjects}
      scope={known ? scope : "inbox"}
      choose={choose}
      filter={filter}
      setFilter={setFilter}
      searching={searching}
      current={current}
      frame={frame}
    />
  );
  // Keyboard goes to search when opened for search, else to the open thread row or first row.
  const first = (type: string) =>
    (searching ? popupRef.current?.querySelector<HTMLElement>("input") : null) ??
    (/mouse|touch|pen/.test(type)
      ? popupRef.current
      : (popupRef.current?.querySelector<HTMLElement>('[data-row][aria-current="page"]') ??
        popupRef.current?.querySelector<HTMLElement>("[data-row]") ??
        // Of issues that are not listed yet there is no row.
        popupRef.current?.querySelector<HTMLElement>("input"))) ??
    true;
  return (
    <>
      <Popover open={shown && !sheet} onOpenChange={(next) => (next ? show({ kind: "menu", search: false }) : hide())}>
        <PopoverTrigger
          render={
            <QuietButton
              autoFocus={autoFocus}
              aria-label={label}
              title={`Projects and threads · ${withCommand("⇧ B")}`}
              aria-expanded={shown}
              className={cn(
                logoClass,
                "aria-expanded:bg-soft [&>[data-chevron]]:transition-transform aria-expanded:[&>[data-chevron]]:rotate-180",
              )}
            >
              {children}
            </QuietButton>
          }
        />
        <PopoverContent
          ref={popupRef}
          align="start"
          sideOffset={7}
          aria-label="Projects and threads"
          initialFocus={first}
          className="block max-h-(--available-height) w-[min(396px,100vw-26px)] gap-0 overflow-hidden rounded-[17px] border border-edge bg-[color-mix(in_srgb,var(--card)_96%,transparent)] p-0 text-fg shadow-(--popup-shadow) ring-0 backdrop-blur-[22px] backdrop-saturate-[140%] data-open:animate-slide dark:ring-0"
        >
          {!sheet && body}
        </PopoverContent>
      </Popover>
      <Dialog open={shown && sheet && !panes} onOpenChange={(next) => next || hide()}>
        <DialogContent
          ref={popupRef}
          showCloseButton={false}
          initialFocus={first}
          className="top-0 left-0 block h-(--view-height,100dvh) w-full max-w-none translate-x-0 translate-y-0 overflow-hidden rounded-none border-0 bg-bg p-0 text-fg ring-0 sm:max-w-none dark:ring-0"
        >
          {shown && sheet && !panes && (
            <PhoneThreads key={openings} sync={sync} current={current} frame={frame} issues={issues} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
