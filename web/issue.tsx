// An issue on GitHub as a document, in the column and the type of a thread: its title, what is known of it (the
// threads on it, what blocks it, its pull requests), its text and its newest comments, and at the foot the start of a
// thread on it. Its texts are others' Markdown, drawn as a reply's are (web/markdown.tsx). A script of its own, loaded
// with the first issue that is opened.
import { ArrowUpRight, ChevronRight, CircleSlash, GitPullRequest, SquarePen } from "lucide-react";
import { type ReactNode, useSyncExternalStore } from "react";
import type { Issue as IssueData, Project } from "../host/contract.ts";
import { Spinner } from "./activity.tsx";
import { Column } from "./column.tsx";
import { TextButton } from "./controls.tsx";
import { zeroButton } from "./entries.tsx";
import { Standing } from "./issue-list.tsx";
import { issuePath, since, standing, startOn, threadsOn, useIssues } from "./issues.ts";
import { Logo } from "./logo.tsx";
import { Markdown, Rich } from "./markdown.tsx";
import { openPage, openThread } from "./navigate.ts";
import { Decide } from "./permission.tsx";
import type { Sync } from "./sync.ts";

/** A link to GitHub, in a new tab that knows nothing of this one. */
function Outside({ href, className, children }: { href: string; className: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className={className}>
      {children}
    </a>
  );
}

const row =
  "flex min-h-[38px] w-full items-center gap-[9px] px-[13px] py-[8px] text-left outline-offset-[-2px] hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus phone:min-h-[44px] [&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-mut [&>svg:last-child]:ml-auto [&>svg:last-child]:size-[13px] [&>svg:last-child]:opacity-70";

/** What there is to know of the issue beside its text, each a row that goes there. Nothing when there is nothing. */
function Facts({
  sync,
  project,
  issue,
  others,
}: {
  sync: Sync;
  project: string;
  issue: IssueData;
  others: readonly IssueData[];
}) {
  const threads = threadsOn(useSyncExternalStore(sync.threads.subscribe, sync.threads.get), project, issue.number);
  if (threads.length + issue.blockedBy.length + issue.pulls.length === 0) return null;
  return (
    <div className="mb-[clamp(22px,3vh,30px)] divide-y divide-line overflow-hidden rounded-[13px] border border-line bg-faint text-[13px] leading-[1.5]">
      {threads.map((thread) => (
        <button key={thread.id} type="button" className={row} onClick={() => openThread(thread.id)}>
          {thread.state === "working" ? <Spinner /> : <Logo className="size-[15px] text-mut" />}
          <span className="truncate">{thread.title || "New thread"}</span>
          <span className="shrink-0 text-mut">
            {standing(thread) === "Archived" ? "Archived" : <Standing thread={thread} />}
          </span>
          <ChevronRight />
        </button>
      ))}
      {issue.blockedBy.map(({ number, title, url }) => {
        const face = (
          <>
            <CircleSlash />
            <span className="truncate">
              Blocked by #{number} <span className="text-mut">{title}</span>
            </span>
          </>
        );
        // One of another repository can have the same number.
        return others.some((other) => other.url === url) ? (
          <button key={url} type="button" className={row} onClick={() => openPage(issuePath(project, number))}>
            {face}
            <ChevronRight />
          </button>
        ) : (
          <Outside key={url} href={url} className={row}>
            {face}
            <ArrowUpRight />
          </Outside>
        );
      })}
      {issue.pulls.map(({ number, url }) => (
        <Outside key={url} href={url} className={row}>
          <GitPullRequest />
          Pull request #{number}
          <ArrowUpRight />
        </Outside>
      ))}
    </div>
  );
}

/** A text of the issue. Nothing of it can be ticked, and no file it names is asked for: there is no thread it is of. */
function Text({ children }: { children: string }) {
  return (
    <Rich value={{ ticks: {}, tick: async () => {}, writing: true }}>
      <div
        data-reply=""
        className="prose text-[15.5px] leading-[1.6] tracking-[-0.008em] wrap-anywhere @phone:text-[calc(17px*var(--type-scale))] @phone:leading-[1.52] @phone:tracking-[-0.01em]"
      >
        <Markdown text={children} writing={false} />
      </div>
    </Rich>
  );
}

/** The issue under its title: its facts, its text and its newest comments. */
function Body({
  sync,
  project,
  issue,
  others,
}: {
  sync: Sync;
  project: string;
  issue: IssueData;
  others: readonly IssueData[];
}) {
  const { body, comments, commented } = issue;
  return (
    <>
      <Facts sync={sync} project={project} issue={issue} others={others} />
      {body.trim() === "" ? <p className="text-[13.5px] text-mut">No description.</p> : <Text>{body}</Text>}
      {comments.length > 0 && (
        <section aria-labelledby="comments" className="mt-[clamp(30px,5vh,44px)]">
          <h2 id="comments" className="flex items-baseline gap-[7px] text-[12.5px] leading-[1.4] font-[560] text-mut">
            Comments
            <span className="font-normal text-hint tabular-nums">
              {commented > comments.length ? `the last ${comments.length} of ${commented}` : commented}
            </span>
          </h2>
          {comments.map((comment, index) => (
            // A comment is its place in the list.
            <article key={index} className="mt-[14px] border-t border-line pt-[14px]">
              <p className="mb-[5px] text-[13px] leading-[1.5] text-mut">
                <strong className="font-[560] text-fg">{comment.author}</strong> {since(comment.at)}
              </p>
              <Text>{comment.body}</Text>
            </article>
          ))}
        </section>
      )}
    </>
  );
}

/**
 * The page is one column while the issue is loaded and after: its title keeps the keyboard that it took when the page
 * was opened, and takes it from nothing that was opened since.
 */
export default function Issue({ sync, project, number }: { sync: Sync; project: Project; number: number }) {
  const { issues, problem, load } = useIssues(sync, project.id);
  const threads = useSyncExternalStore(sync.threads.subscribe, sync.threads.get);
  const issue = issues?.find((one) => one.number === number);
  const taken = threadsOn(threads, project.id, number).some((thread) => standing(thread) !== "Archived");
  return (
    <Decide
      value={{
        thread: "",
        sync,
        folder: project.folder,
        project: project.name,
        decide: async () => {},
        answer: async () => {},
      }}
    >
      <Column
        title={issue?.title ?? `Issue #${number}`}
        focus
        under={
          issue && (
            <p className="text-[13px] leading-[1.7] text-mut">
              #{number} by {issue.author} · Updated {since(issue.updatedAt)}
              {issue.assignees.length > 0 && ` · Assigned to ${issue.assignees.join(", ")}`}
              {issue.labels.length > 0 && ` · ${issue.labels.join(", ")}`}
            </p>
          )
        }
        foot={
          // There from the start, empty: the column stays the same one.
          <>
            {issue && (
              <>
                <Outside
                  href={issue.url}
                  className="tap -ml-[10px] flex items-center gap-[5px] rounded-full px-[10px] py-[7px] text-[13px] font-[480] text-mut outline-offset-1 transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
                >
                  Open on GitHub
                  <ArrowUpRight className="size-[14px]" />
                </Outside>
                <TextButton
                  primary={!taken}
                  onClick={() => startOn(project.id, issue, issues!)}
                  className={`tap gap-[8px] rounded-full px-[16px] py-[8px] font-[510] [&_svg:not([class*='size-'])]:size-[15px] ${
                    taken ? "bg-soft text-fg hover:text-fg" : ""
                  }`}
                >
                  <SquarePen />
                  {taken ? "Start another thread" : "Start a thread"}
                </TextButton>
              </>
            )}
          </>
        }
      >
        {issue ? (
          <Body sync={sync} project={project.id} issue={issue} others={issues!} />
        ) : problem !== undefined ? (
          <div role="alert" className="text-[13px] leading-[1.5] text-mut">
            <p className="mb-2 wrap-anywhere">{problem}</p>
            <TextButton className={`-ml-[10px] ${zeroButton}`} onClick={() => void load()}>
              Try again
            </TextButton>
          </div>
        ) : (
          <p className="text-[13px] text-mut">{issues ? "There is no open issue with this number." : "Loading…"}</p>
        )}
      </Column>
    </Decide>
  );
}
