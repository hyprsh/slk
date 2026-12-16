// Changes, as the design's "Diffs" and its side panel draw them: the card under a
// reply that changed files, with each file's diff and its reviewed mark, and the side panel's Changes tab, of what the
// thread's folder holds that its last commit does not. A script of its own, loaded with the first card a thread shows
// or when the panel is first opened. In the phone's frame the panel is a sheet of the menus' script (web/phone.tsx),
// which draws the tab: Base UI's dialog, imported here, would split the script that the thread shares with the menus.
import { CircleCheck, GitBranch } from "lucide-react";
import {
  type ComponentType,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { FileDiff, FolderChanges, Hidden, Thread } from "../host/contract.ts";
import type { DiffLine } from "./activity.ts";
import { IconButton } from "./controls.tsx";
import { setPanel } from "./side.ts";
import { createStore, type Sync } from "./sync.ts";
import type { ReplyFile } from "./transcript.ts";

/**
 * What the thread's script gives (web/thread.tsx): the diff component and two of its icons. Given, and not imported, so that
 * this script holds the changes alone.
 */
export type Given = {
  Diff(props: { file: string; lines: readonly DiffLine[]; most?: number }): ReactNode;
  diffOf(patch: string): DiffLine[];
  Chevron: ComponentType;
  FileIcon: ComponentType;
};

/** A size in bytes, as the design writes one. */
const sized = (bytes: number) =>
  bytes < 1000
    ? `${bytes} ${bytes === 1 ? "byte" : "bytes"}`
    : bytes < 1_000_000
      ? `${(bytes / 1000).toFixed(1)} KB`
      : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** Lines added and removed, as the design writes them: "+3 −1". Nothing when they were not counted, or are none. */
function Counts({ added, removed }: { added: number | null; removed: number | null }) {
  if (added === null || removed === null || added + removed === 0) return null;
  return (
    <span className="counts">
      {added > 0 && <b>+{added}</b>}
      {added > 0 && removed > 0 && " "}
      {removed > 0 && <i>−{removed}</i>}
    </span>
  );
}

/** The sum of counts, or `null` when one of them was not counted. */
const sum = (counts: readonly (number | null)[]) =>
  counts.reduce<number | null>((all, count) => (all === null || count === null ? null : all + count), 0);

/**
 * A file's row: the button that opens it, with what is at its end, then `action`, and under it, while it is open, what
 * `body` draws: the lines of a diff are put together only when it is opened.
 */
function File({
  path,
  open,
  toggle,
  icon,
  end,
  done,
  given,
  action,
  body,
}: {
  path: string;
  open: boolean;
  toggle: (event: MouseEvent<HTMLElement>) => void;
  icon?: boolean;
  end: ReactNode;
  done?: boolean;
  given: Given;
  action?: ReactNode;
  body: () => ReactNode;
}) {
  const id = useId();
  const { Chevron, FileIcon } = given;
  return (
    <div data-file={path} className={done ? "done" : undefined}>
      <div className="head">
        <button type="button" title={path} aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
          <Chevron />
          {icon && <FileIcon />}
          <span className="truncate">{path}</span>
          {end}
        </button>
        {action}
      </div>
      {open && <div id={id}>{body()}</div>}
    </div>
  );
}

/** The question about each folder that is under way, of any tab or card. */
const asking = new Map<string, Promise<unknown>>();

/**
 * What asks for something again whenever the host says that the thread's folder may have changed, the connection is
 * back or the page is shown again, and at first: `ask` is given whether its answer is still the newest. One question
 * about a folder at a time: one that comes while another is under way is asked once that is answered, since the host
 * answers the questions of a folder that come during a scan of it with that scan, which may be from before the change.
 */
function follow(sync: Sync, folder: string, ask: (newest: () => boolean) => Promise<unknown>) {
  let asked = 0;
  let busy = false;
  let again = false;
  const go = () => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    const mine = ++asked;
    const newest = () => mine === asked;
    const now = (asking.get(folder) ?? Promise.resolve()).then(() => newest() && ask(newest));
    asking.set(folder, now);
    void now.finally(() => {
      if (asking.get(folder) === now) asking.delete(folder);
      busy = false;
      if (again && asked >= 0) {
        again = false;
        go();
      }
    });
  };
  go();
  const ends = [
    sync.changed.subscribe(() => sync.changed.get()?.folder === folder && go()),
    sync.status.subscribe(() => sync.status.get() === "connected" && go()),
  ];
  const look = () => document.visibilityState === "visible" && go();
  document.addEventListener("visibilitychange", look);
  return () => {
    // No answer after this is the newest.
    asked = -1;
    for (const end of ends) end();
    document.removeEventListener("visibilitychange", look);
  };
}

/** The branch of a thread's folder, which the cards of the thread share while any of them is drawn. */
const branches = new Map<
  string,
  { branch: ReturnType<typeof createStore<string | null>>; cards: number; end?: () => void }
>();
function useBranch(sync: Sync, thread: string, folder: string) {
  const [shared] = useState(() => {
    let known = branches.get(thread);
    if (!known) branches.set(thread, (known = { branch: createStore<string | null>(null), cards: 0 }));
    return known;
  });
  useEffect(() => {
    if (shared.cards++ === 0)
      shared.end = follow(sync, folder, (newest) =>
        sync.branch(thread).then(
          (branch) => newest() && shared.branch.set(branch),
          () => {},
        ),
      );
    return () => {
      if (--shared.cards > 0) return;
      shared.end!();
      branches.delete(thread);
    };
  }, [shared, sync, thread, folder]);
  return useSyncExternalStore(shared.branch.subscribe, shared.branch.get);
}

/**
 * The lines of a file's changes in a reply, one after the other, and why some are not shown. The patch of a change
 * that is not shown is empty.
 */
function linesOf(file: ReplyFile, diffOf: Given["diffOf"]) {
  const lines: DiffLine[] = [];
  const hidden = new Set<Hidden>();
  for (const change of file.changes) {
    if (change.hidden) hidden.add(change.hidden);
    if (!change.patch) continue;
    // Between two changes, as between two places of a file.
    if (lines.length > 0) lines.push({ before: undefined, after: undefined, sign: " ", text: "" });
    lines.push(...diffOf(change.patch));
  }
  return { lines, hidden: [...hidden] };
}

/**
 * The card of what a reply changed: the branch, how many files and lines, how many of them are reviewed, and a row for
 * each file, which opens its diff and marks it reviewed or no longer. `pin` keeps what was pressed in its place while
 * what it opens or closes changes the page (web/activity.tsx).
 */
export function Card({
  files,
  sync,
  thread,
  folder,
  pin,
  given,
}: {
  files: readonly ReplyFile[];
  sync: Sync;
  thread: string;
  folder: string;
  pin: (element: Element) => () => void;
  given: Given;
}) {
  const branch = useBranch(sync, thread, folder);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  /** The files whose mark is on its way to the host. */
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState("");
  // What a mark that the host has taken opens is of the files as they are then, and not of those being marked.
  const now = useRef({ files, sending });
  useLayoutEffect(() => {
    now.current = { files, sending };
  });
  const settle = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    settle.current?.();
    settle.current = undefined;
  }, [open]);
  function show(pressed: Element, next: (open: ReadonlySet<string>) => ReadonlySet<string>) {
    settle.current = pin(pressed);
    setOpen(next);
  }
  async function mark(event: MouseEvent<HTMLElement>, file: ReplyFile) {
    const pressed = event.currentTarget;
    const reviewed = !file.reviewed;
    const { path } = file;
    setSending((paths) => new Set(paths).add(path));
    setProblem("");
    try {
      await sync.review(thread, path, file.last, reviewed);
      // As the design's "Diffs": once a file is marked, the first one that is not reviewed is open, and the others
      // closed; a file that is unmarked opens.
      const first = now.current.files.find(
        (other) => other.path !== path && !other.reviewed && !now.current.sending.has(other.path),
      )?.path;
      show(pressed, (open) => (reviewed ? new Set(first ? [first] : []) : new Set(open).add(path)));
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setSending((paths) => {
        const next = new Set(paths);
        next.delete(path);
        return next;
      });
    }
  }
  const reviewed = files.filter((file) => file.reviewed).length;
  const pct = files.length > 0 ? Math.round((reviewed / files.length) * 100) : 0;
  const { Diff, diffOf } = given;
  return (
    <div className="review card" role="group" aria-label="What this reply changed">
      <div data-summary="">
        {branch && (
          <>
            <span className="branch-pill">
              <GitBranch />
              {branch}
            </span>
            <span aria-hidden="true">·</span>
          </>
        )}
        <span>
          {files.length} {files.length === 1 ? "file" : "files"}
        </span>
        <Counts added={sum(files.map((file) => file.added))} removed={sum(files.map((file) => file.removed))} />
        <span className="reviewed">
          <span className="bar" aria-hidden="true">
            <span style={{ width: `${pct}%` }} />
          </span>
          {reviewed} / {files.length} reviewed
        </span>
      </div>
      {files.map((file) => {
        const isOpen = open.has(file.path);
        return (
          <File
            key={file.path}
            path={file.path}
            open={isOpen}
            icon
            done={file.reviewed}
            end={<Counts added={file.added} removed={file.removed} />}
            given={given}
            toggle={(event) =>
              show(event.currentTarget, (open) => {
                const next = new Set(open);
                if (isOpen) next.delete(file.path);
                else next.add(file.path);
                return next;
              })
            }
            action={
              <button
                type="button"
                className="mark tap"
                aria-pressed={file.reviewed}
                aria-label={`${file.reviewed ? "Unmark" : "Mark"} ${file.path} reviewed`}
                disabled={sending.has(file.path)}
                onClick={(event) => mark(event, file)}
              >
                {file.reviewed ? <CircleCheck /> : <span className="ring" />}
                {file.reviewed ? "Reviewed" : "Mark reviewed"}
              </button>
            }
            body={() => {
              const { lines, hidden } = linesOf(file, diffOf);
              return (
                <>
                  {lines.length > 0 && <Diff file={file.path} lines={lines} />}
                  {hidden.map((why) => (
                    <p key={why} className="note">
                      {lines.length > 0 ? "A change of this file" : "Its change"}{" "}
                      {why === "binary"
                        ? "is binary, and is not shown."
                        : "is too large to show: more than 1,000 lines or 50 KB."}
                    </p>
                  ))}
                  {lines.length === 0 && hidden.length === 0 && <p className="note">Its lines did not change.</p>}
                </>
              );
            }}
          />
        );
      })}
      {problem && (
        <p role="alert" className="problem">
          {problem}
        </p>
      )}
    </div>
  );
}

/** A file of the Changes tab, whose diff is asked for when it is opened, and again with each list after that. */
function TabFile({
  sync,
  thread,
  file,
  round,
  given,
}: {
  sync: Sync;
  thread: string;
  file: FolderChanges["files"][number];
  round: number;
  given: Given;
}) {
  const [open, setOpen] = useState(false);
  /** The last answer, which stays shown while the diff is asked for again with a new list. */
  const [shown, setShown] = useState<{ diff?: FileDiff; problem?: string }>();
  useEffect(() => {
    if (!open) return setShown(undefined);
    let current = true;
    sync.changesFile(thread, file.path).then(
      (diff) => current && setShown({ diff }),
      (error: Error) => current && setShown({ problem: error.message }),
    );
    return () => {
      current = false;
    };
  }, [open, round, sync, thread, file.path]);
  const { Diff, diffOf } = given;
  const body = () => {
    const diff = shown?.diff;
    if (shown?.problem !== undefined) return <p className="note problem">{shown.problem}</p>;
    if (!diff) return <p className="note">Loading…</p>;
    if (diff.hidden === "binary") return <p className="note">A binary file of {sized(diff.size)}: not shown.</p>;
    if (diff.hidden === "large") return <p className="note">Too large to show. It is {sized(diff.size)}.</p>;
    if (!diff.patch) return <p className="note">Its lines did not change.</p>;
    return <Diff file={diff.path} lines={diffOf(diff.patch)} most={2000} />;
  };
  return (
    <File
      path={file.path}
      open={open}
      toggle={() => setOpen(!open)}
      given={given}
      end={
        <span className="end">
          {file.status !== "modified" && <span>{file.status === "added" ? "New" : "Deleted"}</span>}
          {file.hidden ? (
            <span>{file.hidden === "binary" ? "Binary" : "Large"}</span>
          ) : (
            <Counts added={file.added} removed={file.removed} />
          )}
        </span>
      }
      body={body}
    />
  );
}

/** The title of the tab: a heading, or a sheet's title. */
export type Title = "h3" | ComponentType<{ className: string; children: ReactNode }>;

/**
 * The Changes tab: the files of the thread's folder that changed since its last commit, untracked ones included, or
 * without git the thread's own writes and edits; each opens its diff. Asked for when it opens, when the host says the
 * folder may have changed, when the connection is back and when the page is shown again: nothing watches the folder.
 */
export function Changes({
  sync,
  thread,
  given,
  Title,
  close,
}: {
  sync: Sync;
  thread: Thread;
  given: Given;
  Title: Title;
  close?: ReactNode;
}) {
  const [listed, setListed] = useState<{ changes?: FolderChanges; problem?: string }>({});
  /** How many lists have come: an open file asks for its diff again with each. */
  const [round, setRound] = useState(0);
  const { id, folder } = thread;
  const branch = useBranch(sync, id, folder);
  useEffect(
    () =>
      follow(sync, folder, (newest) =>
        sync.changes(id).then(
          (changes) => {
            if (!newest()) return;
            setListed({ changes });
            setRound((round) => round + 1);
          },
          (error: Error) => newest() && setListed((was) => ({ ...was, problem: error.message })),
        ),
      ),
    [sync, id, folder],
  );
  const { changes, problem } = listed;
  const files = changes?.files ?? [];
  const added = sum(files.map((file) => (file.hidden ? 0 : file.added)));
  const removed = sum(files.map((file) => (file.hidden ? 0 : file.removed)));
  const hasCounts = added !== null && removed !== null && added + removed > 0;
  return (
    <>
      <div className={close ? "flex h-[56px] items-center justify-between gap-2" : undefined}>
        <Title className="title">
          Changes
          {changes && (
            <span>
              {files.length.toLocaleString()} {files.length === 1 ? "file" : "files"}
            </span>
          )}
        </Title>
        {close}
      </div>
      {changes && (branch || hasCounts) && (
        <div className="meta">
          {branch && (
            <span className="branch-pill" title={branch}>
              <GitBranch />
              <span className="truncate">{branch}</span>
            </span>
          )}
          <Counts added={added} removed={removed} />
        </div>
      )}
      {changes && !changes.git && (
        <p className="said">No git here: the changes are this thread's own writes and edits.</p>
      )}
      {problem !== undefined && (
        <p role="alert" className="said problem">
          The changes could not be listed: {problem}
        </p>
      )}
      {!changes && problem === undefined && <p className="said">Loading…</p>}
      {changes && files.length === 0 && (
        <p className="said">{changes.git ? "Nothing changed since the last commit." : "No file changed yet."}</p>
      )}
      <div className="review">
        {files.map((file) => (
          <TabFile key={file.path} sync={sync} thread={id} file={file} round={round} given={given} />
        ))}
      </div>
      {changes?.more && <p className="said">The first 1,000 files.</p>}
    </>
  );
}

/** Lucide's X, drawn here: imported, the build would make it a script of its own that the menus then need too. */
const Close = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="lucide">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

/** Balanced trailing Changes inspector beside the thread (~49% split, zero redundant single-tab chrome). */
export function Panel({ sync, thread, given }: { sync: Sync; thread: Thread; given: Given }) {
  return (
    <aside
      aria-label="Side panel"
      className="flex w-[49%] max-w-[720px] min-w-[min(390px,49%)] shrink-0 flex-col border-l border-line bg-bg pt-(--top)"
    >
      <div className="changes min-h-0 flex-1 overflow-auto px-5 pb-7">
        {/* Of each thread anew. */}
        <Changes
          key={thread.id}
          sync={sync}
          thread={thread}
          given={given}
          Title="h3"
          close={
            <IconButton aria-label="Close side panel" autoFocus onClick={() => setPanel(false)}>
              <Close />
            </IconButton>
          }
        />
      </div>
    </aside>
  );
}
