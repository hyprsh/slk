// The phone & Duo mobile views (zero drawers, Apple Duo HIG):
// - `PhoneThreads`: the Threads Hub — `"Inbox ▾"` scope dropdown (Inbox, Projects, Add project, Archive, Settings),
//   top-mounted Search and filter pills (`All`, `Needs you`, `Unread`, `Mark read`), and Apple Mail/Notes-style
//   row gestures (swipe right read/unread, swipe left pin/archive, long-press context menu). Full pushed screen on
//   compact phone / Duo closed / upright Duo, and collapsible leading pane on wide open Duo.
// - `PhoneChanges`: full clean pushed view (`< Thread`) on compact / Duo closed / upright Duo, and trailing split
//   pane beside the thread on wide open Duo (auto-collapsing the Hub pane).
import { cn } from "cn";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronLeft,
  Inbox,
  Mail,
  MailOpen,
  PenLine,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  SquarePen,
  X,
} from "lucide-react";
import { type ReactNode, type TouchEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from "@/ui/dropdown-menu";
import type { Project, Thread } from "../host/contract.ts";
import { inbox, needs } from "../host/inbox.ts";
import { IconButton } from "./controls.tsx";
import { Item, popup } from "./entries.tsx";
import { Issues } from "./issue-list.tsx";
import { listOf } from "./issues.ts";
import { Logo } from "./logo.tsx";
import { Mark } from "./mark.tsx";
import { hide, issueOf, newThread, openPage, openThread, paneIssues, paneSearch, show } from "./navigate.ts";
import { setPanel } from "./side.ts";
import type { Sync } from "./sync.ts";
import { ago, finds, inboxGroups, reason } from "./threads.ts";

/** What the Hub lists: the inbox, a project by its id, or the archive. */
type Scope = "inbox" | "archive" | string;
/** Which threads in the current scope, or a project's issues in their place. */
type Filter = "All" | "Needs you" | "Unread" | "Issues";

/** A round touch icon button (at least 44 px hit area via `.tap`). */
const round = "tap size-[38px] rounded-full [&_svg:not([class*='size-'])]:size-[19px]";
/** Left-edge dead zone so row swipes never conflict with edge-swipe back. */
const EDGE_DEAD_ZONE = 28;
const SWIPE_RIGHT_WIDTH = 84;
const SWIPE_LEFT_WIDTH = 132;

/**
 * Full-screen pushed `Changes` page on compact phone / Duo closed / upright Duo, or trailing split pane on wide
 * open Duo (`panes`). Zero bottom-sheet drawer.
 */
export function PhoneChanges({
  panes,
  project,
  children,
}: {
  panes: boolean;
  project: Project;
  children: (title: "h3") => ReactNode;
}) {
  if (panes) {
    return (
      <aside
        aria-label="Changes"
        className="flex w-[46%] max-w-[480px] min-w-[360px] shrink-0 flex-col border-l border-line bg-bg pt-(--top)"
      >
        <div className="flex h-[44px] shrink-0 items-center justify-between px-4">
          <span className="text-[15.5px] font-[580]">Changes</span>
          <IconButton aria-label="Close changes" className={cn(round, "text-mut")} onClick={() => setPanel(false)}>
            <X />
          </IconButton>
        </div>
        <div className="changes min-h-0 flex-1 overflow-auto overscroll-contain px-4 pb-[calc(env(safe-area-inset-bottom)+24px)]">
          {children("h3")}
        </div>
      </aside>
    );
  }
  return (
    <Dialog open onOpenChange={(open) => open || setPanel(false)}>
      <DialogContent
        showCloseButton={false}
        className="top-0 right-[env(safe-area-inset-right)] left-[env(safe-area-inset-left)] flex h-(--view-height,100dvh) w-auto max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-bg p-0 pt-(--top) text-fg ring-0 sm:max-w-none dark:ring-0"
      >
        <header className="grid h-[50px] shrink-0 grid-cols-[1fr_auto_1fr] items-center px-[10px] rail:h-[44px]">
          <div className="flex items-center">
            <button
              type="button"
              aria-label="Back"
              onClick={() => setPanel(false)}
              className="tap rail:hidden inline-flex h-[38px] items-center gap-[3px] rounded-[10px] pr-2 pl-1 text-[14.5px] font-medium text-fg outline-offset-1 focus-visible:outline-2 focus-visible:outline-focus active:bg-soft"
            >
              <ChevronLeft className="size-[19px] stroke-[1.9] text-mut" />
              Thread
            </button>
          </div>
          <div className="flex min-w-0 flex-col items-center justify-center">
            <small className="max-w-full truncate text-[11.5px] leading-[1.25] text-mut">{project.name}</small>
            <DialogTitle className="truncate text-[14.5px] leading-[1.25] font-[560]">Changes</DialogTitle>
          </div>
          <div />
        </header>
        <div className="changes min-h-0 flex-1 overflow-auto overscroll-contain px-[18px] pt-1 pb-[calc(env(safe-area-inset-bottom)+24px)]">
          {children("h3")}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A thread row in the Hub: supports Mail/Notes swipe right (read/unread), swipe left (pin/archive), and long-press
 * (or right-click) context menu for full thread actions.
 */
function HubRow({
  sync,
  thread,
  project,
  deletedProject,
  current,
  now,
  swiped,
  onSwipe,
  onError,
}: {
  sync: Sync;
  thread: Thread;
  project: string | undefined;
  deletedProject: boolean;
  current: boolean;
  now: number;
  swiped: "left" | "right" | null;
  onSwipe: (dir: "left" | "right" | null) => void;
  onError: (error: Error) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const dragRef = useRef<number | null>(null);
  const rowRef = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number; active: boolean; locked: "h" | "v" | null } | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const suppressUntil = useRef(0);

  const setDragValue = (value: number | null) => {
    dragRef.current = value;
    setDrag(value);
  };

  const clearHold = () => {
    if (hold.current !== undefined) {
      clearTimeout(hold.current);
      hold.current = undefined;
    }
  };

  useEffect(() => clearHold, []);

  const update = (patch: Parameters<Sync["updateThread"]>[1]) => {
    onSwipe(null);
    setMenuOpen(false);
    void sync.updateThread(thread.id, patch).catch(onError);
  };

  const canToggleRead = !current && !thread.archived;
  const line = reason(thread) ?? thread.lastLine;
  const title = thread.title || "New thread";
  const waiting = reason(thread) !== undefined;
  const baseOffset = swiped === "right" ? SWIPE_RIGHT_WIDTH : swiped === "left" ? -SWIPE_LEFT_WIDTH : 0;
  const offset = drag ?? baseOffset;

  function onTouchStart(event: TouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 1) {
      clearHold();
      gesture.current = null;
      return;
    }
    const touch = event.touches[0];
    if (!touch) return;
    // Left-edge dead zone preserves edge-swipe navigation without conflicting with row swipe.
    if (touch.clientX <= EDGE_DEAD_ZONE) return;
    gesture.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY, active: true, locked: null };
    clearHold();
    hold.current = setTimeout(() => {
      suppressUntil.current = Date.now() + 400;
      onSwipe(null);
      setMenuOpen(true);
    }, 420);
  }

  function onTouchMove(event: TouchEvent<HTMLDivElement>) {
    const state = gesture.current;
    if (!state?.active) return;
    const touch = Array.from(event.touches).find((item) => item.identifier === state.id);
    if (!touch) return;
    const dx = touch.clientX - state.x;
    const dy = touch.clientY - state.y;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearHold();
    if (!state.locked) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      state.locked = Math.abs(dx) > Math.abs(dy) * 1.25 ? "h" : "v";
    }
    if (state.locked !== "h") return;
    const raw = baseOffset + dx;
    const maxRight = canToggleRead ? SWIPE_RIGHT_WIDTH + 12 : 0;
    const minLeft = -(SWIPE_LEFT_WIDTH + 12);
    setDragValue(Math.max(minLeft, Math.min(maxRight, raw)));
  }

  function onTouchEnd() {
    clearHold();
    const state = gesture.current;
    const finalDrag = dragRef.current;
    gesture.current = null;
    if (state?.locked === "h" && finalDrag !== null) {
      suppressUntil.current = Date.now() + 400;
      if (finalDrag > 44 && canToggleRead) onSwipe("right");
      else if (finalDrag < -48) onSwipe("left");
      else onSwipe(null);
    }
    setDragValue(null);
  }

  return (
    <div
      className="relative mb-[2px] touch-pan-y select-none overflow-hidden rounded-[12px]"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      onContextMenu={(event) => {
        event.preventDefault();
        onSwipe(null);
        setMenuOpen(true);
      }}
    >
      {/* Revealed swipe actions underneath the row */}
      {(offset !== 0 || swiped !== null) && (
        <div className="absolute inset-0 flex items-stretch justify-between overflow-hidden rounded-[12px]">
          {canToggleRead ? (
            <button
              type="button"
              aria-label={thread.unread ? `Mark ${title} as read` : `Mark ${title} as unread`}
              onClick={() => update({ unread: !thread.unread })}
              className="flex w-[84px] items-center justify-center gap-1.5 bg-news text-[12.5px] font-[560] text-on-fill"
            >
              {thread.unread ? <MailOpen className="size-4" /> : <Mail className="size-4" />}
              {thread.unread ? "Read" : "Unread"}
            </button>
          ) : (
            <span />
          )}
          <div className="ml-auto flex">
            {!thread.archived && (
              <button
                type="button"
                aria-label={thread.pinned ? `Unpin ${title}` : `Pin ${title}`}
                onClick={() => update({ pinned: !thread.pinned })}
                className="flex w-[66px] flex-col items-center justify-center gap-0.5 bg-wait text-[11px] font-[550] text-on-fill"
              >
                {thread.pinned ? <PinOff className="size-[15px]" /> : <Pin className="size-[15px]" />}
                {thread.pinned ? "Unpin" : "Pin"}
              </button>
            )}
            <button
              type="button"
              disabled={thread.archived && deletedProject}
              aria-label={thread.archived ? `Restore ${title}` : `Archive ${title}`}
              onClick={() => update({ archived: !thread.archived })}
              className="flex w-[66px] flex-col items-center justify-center gap-0.5 bg-archive-fill text-[11px] font-[550] text-on-fill disabled:opacity-45"
            >
              {thread.archived ? <ArchiveRestore className="size-[15px]" /> : <Archive className="size-[15px]" />}
              {thread.archived ? "Restore" : "Archive"}
            </button>
          </div>
        </div>
      )}

      <button
        ref={rowRef}
        type="button"
        data-row=""
        aria-current={current ? "page" : undefined}
        style={{
          transform: offset !== 0 ? `translateX(${offset}px)` : undefined,
          transition: drag === null ? "transform 180ms cubic-bezier(0.25, 0.8, 0.25, 1)" : undefined,
        }}
        onClick={() => {
          if (Date.now() < suppressUntil.current) return;
          if (swiped !== null) {
            onSwipe(null);
            return;
          }
          openThread(thread.id);
        }}
        className={cn(
          "relative z-[2] flex w-full flex-col gap-0.5 rounded-[12px] px-[11px] py-[10px] text-left outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-focus active:bg-soft aria-[current=page]:bg-(--select)",
          offset !== 0 && "bg-card shadow-[0_0_12px_#00000014]",
          menuOpen && "bg-card shadow-[0_8px_28px_#00000024]",
        )}
      >
        <span className="flex items-baseline gap-2">
          <strong className="min-w-0 flex-1 truncate text-[calc(16.5px*var(--type-scale))] leading-[1.3] font-semibold tracking-[-0.012em]">
            {title}
          </strong>
          {thread.pinned && !thread.archived && <Pin className="size-3 shrink-0 text-hint" />}
          <time className="shrink-0 text-[12.5px] text-hint tabular-nums">{ago(thread.activity, now)}</time>
        </span>
        <span className="block max-w-full truncate text-[calc(14.5px*var(--type-scale))] leading-[1.36] text-mut">
          {project}
          {project && line && " · "}
          {waiting ? <em className="font-medium text-(--caution) not-italic">{line}</em> : line}
        </span>
      </button>

      {menuOpen && (
        <DropdownMenu
          open
          onOpenChange={(next) => {
            if (!next) setMenuOpen(false);
          }}
        >
          <DropdownMenuTrigger
            nativeButton={false}
            render={<span aria-hidden="true" className="pointer-events-none absolute inset-x-3 bottom-1 h-px" />}
          />
          <DropdownMenuContent
            align="start"
            sideOffset={6}
            className={cn(popup, "min-w-[216px]")}
            finalFocus={() => rowRef.current ?? false}
          >
            {canToggleRead && (
              <Item className="min-h-[44px] text-[14.5px]" onClick={() => update({ unread: !thread.unread })}>
                {thread.unread ? <MailOpen /> : <Mail />}
                {thread.unread ? "Mark as read" : "Mark as unread"}
              </Item>
            )}
            {!thread.archived && (
              <Item className="min-h-[44px] text-[14.5px]" onClick={() => update({ pinned: !thread.pinned })}>
                {thread.pinned ? <PinOff /> : <Pin />}
                {thread.pinned ? "Unpin thread" : "Pin thread"}
              </Item>
            )}
            <Item
              className="min-h-[44px] text-[14.5px]"
              onClick={() => {
                setMenuOpen(false);
                show({ kind: "rename", thread });
              }}
            >
              <PenLine />
              Rename thread
            </Item>
            <DropdownMenuSeparator className="mx-[11px] my-[5px] bg-line" />
            {thread.archived ? (
              <Item
                disabled={deletedProject}
                className="min-h-[44px] text-[14.5px]"
                onClick={() => update({ archived: false })}
              >
                <ArchiveRestore />
                {deletedProject ? "Project deleted" : "Move to inbox"}
              </Item>
            ) : (
              <Item
                className="min-h-[44px] text-[14.5px] text-red [&>svg]:text-red"
                onClick={() => update({ archived: true })}
              >
                <Archive />
                Archive thread
              </Item>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/**
 * The Threads Hub: `"Inbox ▾"` scope dropdown (Inbox, Projects, Add project, Archive, Settings), top-mounted Search
 * and filter pills (`All`, `Needs you`, `Unread`, `Mark read`), and grouped rows with swipe & long-press actions.
 * Used both as the full pushed Hub on compact phone / Duo closed / upright Duo, and as the collapsible leading pane
 * on wide open Duo (`pane={true}`).
 */
export function PhoneThreads({
  sync,
  current,
  frame,
  issues,
  pane = false,
}: {
  sync: Sync;
  current: string | undefined;
  frame: Project | undefined;
  /** The project whose issues are listed first, by its id, if not the inbox is. */
  issues?: string;
  pane?: boolean;
}) {
  const threads = useSyncExternalStore(sync.threads.subscribe, sync.threads.get);
  const allProjects = useSyncExternalStore(sync.projects.subscribe, sync.projects.get);
  const projects = allProjects.filter((project) => !project.deleted);
  const [first] = useState(() => issues ?? (pane ? issueOf() : undefined));
  const [scope, setScope] = useState<Scope>(first ?? "inbox");
  const [chosen, setFilter] = useState<Filter>(first ? "Issues" : "All");
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState("");
  const [swiped, setSwiped] = useState<{ id: string; dir: "left" | "right" } | null>(null);
  const [failed] = useState(() => (error: Error) => setProblem(error.message));

  const activeScope: Scope =
    scope === "inbox" || scope === "archive" || projects.some((project) => project.id === scope) ? scope : "inbox";
  const selectedProject = projects.find((project) => project.id === activeScope);
  const isArchive = activeScope === "archive";
  // The issues are a project's, which may be gone.
  const filter = chosen === "Issues" && !selectedProject ? "All" : chosen;
  const target = selectedProject ?? frame;
  const scopeLabel = isArchive ? "Archive" : (selectedProject?.name ?? "Inbox");

  // Focus search when opened via Search threads shortcut/menu.
  const field = useRef<HTMLInputElement>(null);
  const searching = useSyncExternalStore(paneSearch.subscribe, paneSearch.get) && pane;
  useEffect(() => {
    if (!searching) return;
    setFilter((filter) => (filter === "Issues" ? "All" : filter));
    field.current?.focus();
    paneSearch.set(false);
  }, [searching]);
  const wanted = useSyncExternalStore(paneIssues.subscribe, paneIssues.get);
  useEffect(() => {
    if (!pane || wanted === undefined) return;
    setScope(wanted);
    setFilter("Issues");
    setQuery("");
    paneIssues.set(undefined);
    // They may be listed already, for as long as the pane has been there.
    void listOf(sync, wanted).load();
  }, [pane, wanted, sync]);

  const now = useMemo(() => (threads.length >= 0 ? Date.now() : 0), [threads]);
  const names = useMemo(() => new Map(allProjects.map((project) => [project.id, project.name])), [allProjects]);
  const deletedProjects = useMemo(
    () => new Set(allProjects.filter((project) => project.deleted).map((project) => project.id)),
    [allProjects],
  );
  const inboxCounts = inbox(threads);
  const inboxTotal = inboxCounts.needsYou + inboxCounts.unread;
  const archiveCount = threads.filter((thread) => thread.archived).length;

  const trimmed = query.trim();
  const listing = selectedProject !== undefined && filter === "Issues" ? selectedProject : undefined;
  const sections = useMemo(() => {
    const passesFilter = (thread: Thread) => {
      if (filter === "All") return true;
      const [first] = needs(thread);
      return filter === "Unread" ? first === "unread" : first !== undefined && first !== "unread";
    };
    if (trimmed) {
      return [
        {
          name: "Results" as string | undefined,
          rows: threads.filter((thread) => finds(thread, names.get(thread.project) ?? "", trimmed)),
        },
      ];
    }
    if (activeScope === "inbox") {
      if (filter === "All") return inboxGroups(threads).filter((group) => group.rows.length > 0);
      const rows = inboxGroups(threads)
        .flatMap((group) => group.rows)
        .filter(passesFilter);
      return [{ name: filter, rows }];
    }
    if (isArchive) {
      return [{ name: undefined as string | undefined, rows: threads.filter((thread) => thread.archived) }];
    }
    const projectRows = threads.filter(
      (thread) => thread.project === activeScope && !thread.archived && passesFilter(thread),
    );
    return [{ name: undefined as string | undefined, rows: projectRows }];
  }, [threads, names, trimmed, activeScope, isArchive, filter]);

  const visibleRows = sections.flatMap((section) => section.rows);
  const hasUnread = visibleRows.some((thread) => thread.unread);

  async function markAllRead() {
    setProblem("");
    try {
      for (const thread of visibleRows) {
        if (thread.unread) await sync.updateThread(thread.id, { unread: false });
      }
    } catch (error) {
      failed(error as Error);
    }
  }

  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col pt-[calc(var(--top)+4px)]",
        !pane && "pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]",
      )}
    >
      {!pane && <DialogTitle className="sr-only top-0 left-0 m-0">Threads</DialogTitle>}
      {/* Top bar: Apple Duo HIG places leading-pane controls cleanly at the top */}
      <div className="flex min-h-[48px] shrink-0 items-center gap-1.5 px-3 pt-1 pb-2">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                aria-label={`Scope: ${scopeLabel}`}
                className="tap inline-flex h-[44px] items-center gap-[7px] rounded-[11px] pr-2.5 pl-1.5 text-[17px] leading-[1.3] font-[600] tracking-[-0.02em] text-fg outline-offset-1 focus-visible:outline-2 focus-visible:outline-focus active:bg-soft data-popup-open:bg-soft"
              >
                <Logo className="size-5 shrink-0" />
                <span className="max-w-[160px] truncate text-[17px] leading-[1.3] font-[600]">{scopeLabel}</span>
                <ChevronDown className="size-[15px] shrink-0 stroke-[2] text-mut" />
              </button>
            }
          />
          <DropdownMenuContent align="start" sideOffset={6} className={cn(popup, "min-w-[232px]")}>
            <Item
              className="min-h-[44px] text-[14.5px]"
              onClick={() => {
                setScope("inbox");
                setFilter("All");
              }}
            >
              <Inbox />
              <span>Inbox</span>
              {inboxTotal > 0 && <span className="ml-auto text-[12px] text-hint tabular-nums">{inboxTotal}</span>}
              {activeScope === "inbox" && <Check className={inboxTotal > 0 ? "size-[15px]" : "ml-auto size-[15px]"} />}
            </Item>
            <DropdownMenuSeparator className="mx-[11px] my-[5px] bg-line" />
            {projects.map((project) => {
              const count = threads.filter((thread) => thread.project === project.id && !thread.archived).length;
              return (
                <Item
                  key={project.id}
                  className="min-h-[44px] text-[14.5px]"
                  onClick={() => {
                    setScope(project.id);
                    setFilter("All");
                  }}
                >
                  <Mark name={project.name} className={project.folderMissing ? "text-red" : "text-mut"} />
                  <span className="truncate">{project.name}</span>
                  {count > 0 && <span className="ml-auto text-[12px] text-hint tabular-nums">{count}</span>}
                  {activeScope === project.id && (
                    <Check className={count > 0 ? "size-[15px]" : "ml-auto size-[15px]"} />
                  )}
                </Item>
              );
            })}
            <Item className="min-h-[44px] text-[14.5px]" onClick={() => openPage("/projects/new")}>
              <Plus />
              <span>Add project</span>
            </Item>
            <DropdownMenuSeparator className="mx-[11px] my-[5px] bg-line" />
            <Item
              className="min-h-[44px] text-[14.5px]"
              onClick={() => {
                setScope("archive");
                setFilter("All");
              }}
            >
              <Archive />
              <span>Archive</span>
              {archiveCount > 0 && <span className="ml-auto text-[12px] text-hint tabular-nums">{archiveCount}</span>}
              {isArchive && <Check className={archiveCount > 0 ? "size-[15px]" : "ml-auto size-[15px]"} />}
            </Item>
            <Item className="min-h-[44px] text-[14.5px]" onClick={() => openPage("/settings")}>
              <Settings />
              <span>Settings</span>
            </Item>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="ml-auto flex items-center gap-2">
          {!pane && !isArchive && target && (
            <IconButton aria-label="New thread" className={cn(round, "text-fg")} onClick={() => newThread(target.id)}>
              <SquarePen />
            </IconButton>
          )}
          <IconButton aria-label="Settings" className={cn(round, "text-mut")} onClick={() => openPage("/settings")}>
            <Settings />
          </IconButton>
          {!pane && (
            <IconButton aria-label="Close" className={cn(round, "rail:sr-only text-mut")} onClick={hide}>
              <X />
            </IconButton>
          )}
        </div>
      </div>

      {/* Top search input */}
      <label className="mx-[14px] mb-2 flex h-[44px] shrink-0 items-center gap-2 rounded-[11px] bg-soft px-[11px] text-mut">
        <Search className="size-[15px] shrink-0" />
        <input
          ref={field}
          aria-label={listing ? "Search issues" : "Search threads"}
          placeholder={listing ? "Search issues" : "Search threads"}
          value={query}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          className="relative z-[1] min-w-0 flex-1 bg-transparent text-[14.5px] text-fg outline-0 placeholder:text-mut pointer-coarse:text-[16px]"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setQuery("")}
            className="relative z-[2] inline-flex size-5 items-center justify-center rounded-full text-hint active:text-fg"
          >
            <X className="size-3.5" />
          </button>
        )}
      </label>

      {/* Filter pills + Mark read (hidden while searching or in Archive) */}
      {!trimmed && !isArchive && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-[14px] pb-2 [scrollbar-width:none]">
          {(selectedProject
            ? (["All", "Needs you", "Unread", "Issues"] as const)
            : (["All", "Needs you", "Unread"] as const)
          ).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={filter === option}
              onClick={() => setFilter(option)}
              className={cn(
                "inline-flex h-[28px] shrink-0 items-center gap-[5px] rounded-full border px-[10px] text-[12.5px] font-medium whitespace-nowrap transition-colors",
                filter === option ? "border-fg bg-fg text-on" : "border-line bg-transparent text-mut active:bg-soft",
              )}
            >
              {option === "Needs you" && <span className="size-[6.5px] rounded-full bg-wait" />}
              {option === "Unread" && <span className="size-[6.5px] rounded-full bg-news" />}
              {option}
            </button>
          ))}
          {!pane && hasUnread && !listing && (
            <button
              type="button"
              onClick={() => void markAllRead()}
              className="ml-auto shrink-0 px-1 py-1 text-[12px] font-medium whitespace-nowrap text-mut active:text-fg"
            >
              Mark read
            </button>
          )}
        </div>
      )}

      {problem && (
        <p role="alert" className="mx-[14px] mb-1.5 text-[12.5px] text-red">
          {problem}
        </p>
      )}

      {/* Clean thread list all the way to the foot (no floating bottom bars obscuring rows) */}
      <nav
        aria-label={listing ? "Issues" : "Threads"}
        onScroll={() => swiped && setSwiped(null)}
        className="min-h-0 flex-1 overflow-auto overscroll-contain px-2 pt-0.5 pb-[calc(env(safe-area-inset-bottom)+18px)]"
      >
        {listing && <Issues sync={sync} project={listing} query={trimmed} />}
        {(listing ? [] : sections).map(({ name, rows }) => (
          <section key={name ?? "list"} aria-label={name ?? scopeLabel}>
            {name && (
              <div className="flex items-center gap-[7px] px-[10px] pt-[12px] pb-[5px] text-[12px] leading-[1.5] font-[540] text-mut">
                {name === "Needs you" || name === "Unread" ? (
                  <>
                    <span className={cn("size-[6.5px] rounded-full", name === "Needs you" ? "bg-wait" : "bg-news")} />
                    {name}
                    <span className="font-normal text-hint tabular-nums">{rows.length}</span>
                  </>
                ) : (
                  name
                )}
              </div>
            )}
            {rows.map((thread) => (
              <div key={thread.id} className="[contain-intrinsic-size:auto_62px] [content-visibility:auto]">
                <HubRow
                  sync={sync}
                  thread={thread}
                  project={selectedProject && !trimmed ? undefined : names.get(thread.project)}
                  deletedProject={deletedProjects.has(thread.project)}
                  current={thread.id === current}
                  now={now}
                  swiped={swiped?.id === thread.id ? swiped.dir : null}
                  onSwipe={(dir) => setSwiped(dir ? { id: thread.id, dir } : null)}
                  onError={failed}
                />
              </div>
            ))}
          </section>
        ))}
        {!listing && visibleRows.length === 0 && (
          <p className="pt-6 text-center text-[13px] text-mut">
            {trimmed
              ? "No matching threads"
              : isArchive
                ? "No archived threads"
                : filter === "Needs you"
                  ? "Nothing needs you"
                  : filter === "Unread"
                    ? "All caught up"
                    : "No threads yet"}
          </p>
        )}
      </nav>
    </div>
  );
}
