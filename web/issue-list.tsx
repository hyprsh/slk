// The open issues of a project in the list of its threads, desktop's (web/workspace.tsx) and the phone's
// (web/phone.tsx): grouped by what can be done with them, each with how the thread on it is doing or what blocks it.
// Part of the menus' script.
import { cn } from "cn";
import { ArrowRight, CircleDot, Search, SquarePen } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { Issue, Project, Thread } from "../host/contract.ts";
import { needs } from "../host/inbox.ts";
import { address } from "./address.ts";
import { IconButton, QuietButton } from "./controls.tsx";
import { Zero, zeroButton } from "./entries.tsx";
import { blockers, findsIssue, issueGroups, issuePath, standing, startOn, useIssues } from "./issues.ts";
import { openPage, openThread } from "./navigate.ts";
import type { Sync } from "./sync.ts";
import { ago, reason } from "./threads.ts";

/** How a thread is doing, with the inbox's dot when it needs its user or has a reply that was not read. */
export function Standing({ thread }: { thread: Thread }) {
  const [need] = needs(thread);
  return (
    <>
      {need && (
        <span
          className={cn(
            "mr-[5px] inline-block size-[6px] rounded-full align-[1.5px]",
            need === "unread" ? "bg-news" : "bg-wait",
          )}
        />
      )}
      {reason(thread) ? (
        <em className="font-[480] text-(--caution) not-italic">{standing(thread)}</em>
      ) : (
        <span className="font-[480] text-fg">{standing(thread)}</span>
      )}
    </>
  );
}

/** An issue as a row like a thread's: its title, when it changed, and its number with what there is to know of it. */
function Row({
  project,
  issue,
  issues,
  thread,
  now,
}: {
  project: string;
  issue: Issue;
  issues: readonly Issue[];
  thread?: Thread;
  now: number;
}) {
  const path = issuePath(project, issue.number);
  const current = useSyncExternalStore(address.subscribe, address.get) === path;
  const blocked = issue.blockedBy.length > 0;
  // An archived thread is over: the issue can be started like one without.
  const on = thread && standing(thread) !== "Archived" ? thread : undefined;
  return (
    <div
      className={`group/row relative rounded-[10px] phone:rounded-[12px] ${
        current ? "bg-soft phone:bg-(--select)" : "hover:bg-hover focus-within:bg-hover phone:hover:bg-transparent"
      }`}
    >
      <button
        type="button"
        data-row=""
        aria-current={current ? "page" : undefined}
        onClick={() => openPage(path)}
        className="flex w-full flex-col gap-[2px] rounded-[10px] px-[11px] py-[9.5px] text-left outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-focus phone:rounded-[12px] phone:py-[10px] phone:active:bg-soft"
      >
        <span className="flex w-full items-baseline gap-[10px]">
          <strong className="line-clamp-2 min-w-0 flex-1 text-[13.5px] leading-[1.4] font-[470] tracking-[-0.01em] phone:text-[calc(16.5px*var(--type-scale))] phone:leading-[1.3] phone:font-semibold phone:tracking-[-0.012em]">
            {issue.title}
          </strong>
          <time
            dateTime={issue.updatedAt}
            className="shrink-0 text-[11.5px] whitespace-nowrap text-note tabular-nums group-focus-within/row:opacity-0 group-hover/row:opacity-0 phone:text-[12.5px] phone:text-hint phone:opacity-100! pointer-coarse:opacity-0"
          >
            {ago(Date.parse(issue.updatedAt), now)}
          </time>
        </span>
        <span className="block w-full truncate text-[12.5px] leading-[1.45] font-[405] tracking-[-0.008em] text-mut phone:text-[calc(14.5px*var(--type-scale))] phone:leading-[1.36]">
          <span className="tabular-nums">#{issue.number}</span>
          {on && (
            <>
              {" · "}
              <Standing thread={on} />
            </>
          )}
          {blocked && ` · ${blockers(issue)}`}
          {thread && !on && " · Archived thread"}
          {!on && !blocked && issue.labels.length > 0 && ` · ${issue.labels.join(", ")}`}
        </span>
      </button>
      {/* What most come for, without the issue's page between: to the thread on it, or the start of one. */}
      <IconButton
        aria-label={on ? `Open ${on.title}` : `Start a thread on #${issue.number}`}
        title={on ? `Open ${on.title}` : "Start a thread"}
        onClick={() => (on ? openThread(on.id) : startOn(project, issue, issues))}
        className="absolute top-[8px] right-[8px] size-[26px] opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 phone:hidden pointer-coarse:opacity-100 [&_svg:not([class*='size-'])]:size-4"
      >
        {on ? <ArrowRight /> : <SquarePen />}
      </IconButton>
    </div>
  );
}

/** The list of a project's issues, which finds those that `query` names. */
export function Issues({ sync, project, query }: { sync: Sync; project: Project; query: string }) {
  const { issues, problem, load } = useIssues(sync, project.id);
  const threads = useSyncExternalStore(sync.threads.subscribe, sync.threads.get);
  const [now] = useState(Date.now);
  const groups = issueGroups(
    (issues ?? []).filter((issue) => query === "" || findsIssue(issue, query)),
    threads,
    project.id,
  ).filter((group) => group.rows.length > 0);
  const refused = problem !== undefined && (
    <div role="alert">
      <Zero text={problem}>
        <QuietButton className={zeroButton} onClick={() => void load()}>
          Try again
        </QuietButton>
      </Zero>
    </div>
  );
  if (!issues) return refused || <Zero text="Loading issues…" />;
  return (
    <>
      {refused}
      {groups.map(({ name, rows }) => (
        <section
          key={name}
          aria-label={name}
          className="[&+&]:before:mx-[10px] [&+&]:before:mt-[8px] [&+&]:before:mb-[10px] [&+&]:before:block [&+&]:before:h-px [&+&]:before:bg-line [&+&]:before:content-[''] phone:[&+&]:before:hidden"
        >
          <div className="flex items-center gap-[6px] px-[10px] pt-[2px] pb-[5px] text-[11.5px] leading-[1.5] font-[540] text-mut phone:pt-[12px] phone:text-[12px]">
            {name}
            <span className="text-[11px] font-[440] text-hint tabular-nums phone:text-[12px]">{rows.length}</span>
          </div>
          {rows.map(({ issue, thread }) => (
            <div key={issue.number} className="mb-[2px] [contain-intrinsic-size:auto_58px] [content-visibility:auto]">
              <Row project={project.id} issue={issue} issues={issues} thread={thread} now={now} />
            </div>
          ))}
        </section>
      ))}
      {groups.length === 0 &&
        !refused &&
        (query === "" ? (
          <Zero icon={<CircleDot />} text="No open issues" />
        ) : (
          <Zero icon={<Search />} text="No matching issues" />
        ))}
    </>
  );
}
