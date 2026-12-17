// The client: the sign-in screen, the empty state, or the frame, by what the session and the host's lists say.
import { ChevronDown, Ellipsis } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Decision, Project, Thread } from "../host/contract.ts";
import { inbox, needs } from "../host/inbox.ts";
import { address, jumpedFrom, leave, stay } from "./address.ts";
import { session } from "./client.ts";
import { Connection } from "./connection.tsx";
import { IconButton, QuietButton } from "./controls.tsx";
import { Branch, Header, logoButton, logoClass, moreClass } from "./header.tsx";
import { Logo } from "./logo.tsx";
import { Mark } from "./mark.tsx";
import { useMenus } from "./menus.ts";
import type { Page } from "./pages.tsx";
import { createReader, type Reader } from "./reader.ts";
import { layout, pane, railContext } from "./side.ts";
import { SignIn } from "./sign-in.tsx";
import { hasDiffsOf, type OpenThread, type Status, type Store, type Sync } from "./sync.ts";

const useStore = <T,>(store: Store<T>) => useSyncExternalStore(store.subscribe, store.get);
const noSubscribe = () => () => {};

/** The `…` menu. */
function More({
  sync,
  project,
  home,
  thread,
}: {
  sync: Sync;
  project: Project;
  home: Project | undefined;
  thread: Thread | undefined;
}) {
  const { menus, button, ...handover } = useMenus();
  if (menus) return <menus.Menu sync={sync} project={project} home={home} thread={thread} {...handover} />;
  return (
    <IconButton aria-label="Actions" aria-haspopup="menu" className={moreClass} {...button}>
      <Ellipsis />
    </IconButton>
  );
}

/** The logo's button, which opens the menu of projects and threads (web/workspace.tsx). */
function LogoMenu({ sync, current, frame }: { sync: Sync; current: string | undefined; frame: Project | undefined }) {
  const { menus, button, ...handover } = useMenus();
  const threads = useStore(sync.threads);
  // The inbox's counts, by the rule push and the app's badge follow too (web/push.ts).
  const { needsYou, unread } = inbox(threads);
  const { label, face } = logoButton(needsYou, unread);
  if (menus)
    return (
      <menus.Workspace sync={sync} current={current} frame={frame} label={label} {...handover}>
        {face}
      </menus.Workspace>
    );
  return (
    <QuietButton aria-label={label} aria-haspopup="dialog" className={logoClass} {...button}>
      {face}
    </QuietButton>
  );
}

/** The keys and the dialogs of the navigation (web/navigation.tsx), once the menus' script is there. */
function Navigation({
  sync,
  project,
  thread,
}: {
  sync: Sync;
  project: Project | undefined;
  thread: Thread | undefined;
}) {
  const { menus } = useMenus();
  return menus && <menus.Navigation sync={sync} project={project} thread={thread} />;
}

/**
 * The thread list as a pane beside the thread, where the phone's frame has room for two (web/side.ts): the phone's
 * Threads sheet, once the menus' script is there. Its place is there before.
 */
function ThreadList({ sync, current, frame }: { sync: Sync; current: string | undefined; frame: Project | undefined }) {
  const { menus } = useMenus();
  return (
    <aside className="w-[312px] shrink-0 border-r border-line bg-[color-mix(in_srgb,var(--soft)_45%,var(--bg))]">
      {menus && <menus.PhoneThreads pane sync={sync} current={current} frame={frame} />}
    </aside>
  );
}

/** The side panel (web/menu.tsx), once the menus' script is there. */
function SidePanel({
  sync,
  status,
  project,
  thread,
}: {
  sync: Sync;
  status: Status;
  project: Project;
  thread: Thread;
}) {
  const { menus } = useMenus();
  return menus && <menus.SidePanel sync={sync} status={status} project={project} thread={thread} />;
}

/** A page of the main column (web/pages.tsx), once the menus' script is there. */
function MainPage({ sync, page, title }: { sync: Sync; page: Page; title: string }) {
  const { menus } = useMenus();
  return menus && <menus.PageView sync={sync} page={page} title={title} />;
}

/** The project a new thread is started in, which chooses another one. */
function ProjectChoice({ sync, project }: { sync: Sync; project: Project }) {
  const { menus, button, ...handover } = useMenus();
  const face = (
    <>
      <Mark name={project.name} className="text-mut" />
      <span className="truncate">{project.name}</span>
      <ChevronDown className="size-[13px] text-mut" />
    </>
  );
  if (menus)
    return (
      <menus.ProjectPick sync={sync} project={project} className={projectClass} {...handover}>
        {face}
      </menus.ProjectPick>
    );
  return (
    <QuietButton aria-label={`Project: ${project.name}`} aria-haspopup="menu" className={projectClass} {...button}>
      {face}
    </QuietButton>
  );
}
const projectClass = "max-w-[72%] min-w-0 shrink gap-[9px] px-[10px] py-[5px] text-[13px] leading-[1.5] font-medium";

/** The thread's title in the header, which lists the thread's prompts. On the phone, under its project's name. */
function Title({
  thread,
  project,
  branch,
  opened,
  reader,
}: {
  thread: Thread;
  project: string;
  branch: string | null;
  opened: OpenThread | undefined;
  reader: Reader;
}) {
  const { menus, button, ...handover } = useMenus();
  const title = (
    <>
      <small className="hidden max-w-full truncate text-[11.5px] leading-[1.25] text-mut phone:block">
        {project} {branch !== null && <Branch name={branch} />}
      </small>
      <span className="flex max-w-full min-w-0 items-center gap-[6px] phone:gap-[4px]">
        <strong className="truncate font-[550] phone:text-[14.5px] phone:leading-[1.25] phone:font-[560]">
          {thread.title || "New thread"}
        </strong>
        <ChevronDown className="size-[13px] shrink-0 text-mut phone:text-hint" />
      </span>
    </>
  );
  if (menus && opened)
    return (
      <menus.Prompts thread={opened} reader={reader} className={titleButton} {...handover}>
        {title}
      </menus.Prompts>
    );
  return (
    <QuietButton aria-haspopup="menu" className={titleButton} {...button}>
      {title}
    </QuietButton>
  );
}
const titleButton =
  "tap max-w-[80%] min-w-0 shrink gap-[6px] px-[6px] py-1 phone:max-w-[240px] phone:flex-col phone:gap-0 phone:rounded-[10px] phone:px-[10px] phone:py-[3px]";

/**
 * The thread as a document (web/thread.tsx), which the first paint does not need either. Its script, with the
 * Markdown parser and the highlighter, is asked for once the frame is there, and again whenever the connection
 * changes while it could not be loaded. The page names the script, so the browser has fetched it by then.
 */
function Document({
  sync,
  status,
  thread,
  project,
  opened,
  reader,
}: {
  sync: Sync;
  status: Status;
  thread: Thread;
  /** The name of the thread's project. */
  project: string;
  opened: OpenThread | undefined;
  reader: Reader;
}) {
  const [View, setView] = useState<typeof import("./thread.tsx").default>();
  const missing = View === undefined;
  // The same one while it says the same: the cards of the thread are drawn again when it changes.
  const { id, folder } = thread;
  const deciding = useMemo(
    () => ({
      thread: id,
      sync,
      folder,
      project,
      decide: (permission: number, decision: Decision) => sync.decide(id, permission, decision),
      answer: (question: number, answer: { option: number } | { text: string }) => sync.answer(id, question, answer),
    }),
    [sync, id, folder, project],
  );
  const resume = useCallback(() => sync.resumeThread(id), [sync, id]);
  useEffect(() => {
    if (missing) {
      import("./thread.tsx").then(
        (loaded) => setView(() => loaded.default),
        () => {},
      );
    }
  }, [missing, status]);
  // A thread's document is its own: another thread begins anew, at its end.
  return (
    View &&
    opened && (
      <View
        key={thread.id}
        thread={opened}
        // The document marks the thread read once it shows it. Not without a connection, which it would fail under.
        unread={thread.unread && status === "connected"}
        failure={thread.failure}
        read={() => sync.updateThread(thread.id, { unread: false })}
        reader={reader}
        deciding={deciding}
        resume={resume}
      />
    )
  );
}

/**
 * The addresses that name what the frame shows: a thread, the start of a new thread in a project, or a page of the
 * main column: Settings, a new project, a project's settings, or an issue of a project.
 */
const threadAt = /^\/thread\/([^/]+)\/?$/;
const startAt = /^\/project\/([^/]+)\/new\/?$/;
const pageAt = /^\/(?:(settings)|(projects\/new)|project\/([^/]+)\/(?:settings|issue\/(\d+)))\/?$/;
const titles = { settings: "Settings", "new-project": "New project", project: "Project settings" };
const titleOf = (page: Page) => (page.kind === "issue" ? `Issue #${page.number}` : titles[page.kind]);

/**
 * What the start address shows: the first thread of the inbox that needs its user, else the thread that was last
 * active, else the start of a thread in the first project. Nothing without a project: the empty state.
 */
function startOf(projects: readonly Project[], threads: readonly Thread[]): string | undefined {
  let thread = threads.find((row) => {
    const [first] = needs(row);
    return first !== undefined && first !== "unread";
  });
  if (!thread)
    for (const row of threads) if (!row.archived && !(thread && thread.activity >= row.activity)) thread = row;
  if (thread) return `/thread/${thread.id}`;
  const first = projects.find((project) => !project.deleted);
  return first && `/project/${first.id}/new`;
}

/**
 * What the frame is about: the thread of the address with its project, the project a new thread is started in, or a
 * page, whose project is its own or the start's. Any other address is the start (`startOf`). `missing` says that the
 * address names what is not there; the frame is then of the first project.
 */
function current(
  path: string,
  projects: readonly Project[],
  threads: readonly Thread[],
): { project: Project | undefined; thread: Thread | undefined; missing: string | undefined; page?: Page } {
  const first = projects.find((project) => !project.deleted);
  const page = pageAt.exec(path);
  if (page) {
    const named = page[3] && projects.find((project) => project.id === page[3] && !project.deleted);
    const start = startOf(projects, threads);
    const frame = named || (start ? current(start, projects, threads).project : first);
    const missing = page[3] && !named ? "No such project." : undefined;
    return {
      project: frame,
      thread: undefined,
      missing,
      page: named
        ? page[4]
          ? { kind: "issue", project: named, number: Number(page[4]) }
          : { kind: "project", project: named }
        : missing
          ? undefined
          : { kind: page[1] ? "settings" : "new-project" },
    };
  }
  const starts = startAt.exec(path)?.[1];
  if (starts !== undefined) {
    const project = projects.find((project) => project.id === starts && !project.deleted);
    return { project: project ?? first, thread: undefined, missing: project ? undefined : "No such project." };
  }
  const named = threadAt.exec(path)?.[1];
  if (named === undefined) {
    const start = startOf(projects, threads);
    return start ? current(start, projects, threads) : { project: undefined, thread: undefined, missing: undefined };
  }
  const thread = threads.find((row) => row.id === named);
  const project = thread ? projects.find((project) => project.id === thread.project) : first;
  return { project, thread, missing: thread ? undefined : "No such thread." };
}

function Shell({ sync }: { sync: Sync }) {
  const status = useStore(sync.status);
  const projects = useStore(sync.projects);
  const threads = useStore(sync.threads);
  const path = useStore(address);
  // Nothing is shown before the lists are there, the host's or those the device kept: without them, a browser with
  // projects would show the empty state.
  const [listed, setListed] = useState(false);
  if ((status === "connected" || projects.length > 0) && !listed) setListed(true);
  const { project, thread, missing, page } = current(path, projects, threads);
  // The start address becomes the address of what it shows, so that it does not turn to another thread by itself, and
  // Back returns to it.
  const start =
    listed && !threadAt.test(path) && !startAt.test(path) && !pageAt.test(path)
      ? startOf(projects, threads)
      : undefined;
  useLayoutEffect(() => {
    if (start) stay(start);
  }, [start]);
  // After ⌥J, the way back to the thread it came from (web/navigation.tsx).
  // Where a new thread is started: the frame's project, or the first one while the frame's was deleted.
  const home = project?.deleted ? projects.find((project) => !project.deleted) : project;
  const jumped = useStore(jumpedFrom);
  const from = jumped === undefined ? undefined : threads.find((row) => row.id === jumped);

  // The host sends no push for the thread that a visible page shows. Told before the thread is opened.
  const id = thread?.id;
  useEffect(() => {
    const tell = () => sync.present(id ?? null, document.visibilityState === "visible");
    tell();
    document.addEventListener("visibilitychange", tell);
    return () => document.removeEventListener("visibilitychange", tell);
  }, [sync, id]);

  // The thread of the frame is open while it is: the host keeps its transcript current.
  const [open, setOpen] = useState<{ id: string; thread: OpenThread }>();
  useEffect(() => {
    if (id === undefined) return;
    setOpen({ id, thread: sync.open(id) });
    return () => sync.close(id);
  }, [sync, id]);
  const opened = open !== undefined && open.id === id ? open.thread : undefined;
  // A thread that does not work in its project's folder, as one in a worktree, has its branch named in the header. The
  // agent may have changed it with a reply.
  const apart = thread !== undefined && thread.folder !== project?.folder;
  const state = thread?.state;
  const [tree, setTree] = useState<{ id: string; branch: string | null }>();
  useEffect(() => {
    if (!apart || id === undefined || status !== "connected") return;
    sync.branch(id).then(
      (branch) => setTree({ id, branch }),
      () => {},
    );
  }, [sync, status, id, apart, state]);
  const branch = apart && tree?.id === id ? tree!.branch : null;
  const hasDiffs = useSyncExternalStore(opened?.subscribe ?? noSubscribe, () => hasDiffsOf(opened?.get().view));
  const hasThread = thread !== undefined && !page;
  // An issue is reached from the list, as a thread is, and the list is the way back.
  const onPage = page !== undefined && page.kind !== "issue";
  const homeId = home?.id;
  useEffect(() => {
    railContext.set({ hasThread, hasDiffs, page: onPage, homeId });
  }, [hasThread, hasDiffs, onPage, homeId]);

  // What the device kept of the host's state (web/kept.ts), a script that is loaded after the first paint: shown until
  // the host's own is there, also without the host, and kept from then on, with the view of the thread that is open.
  const [kept, setKept] = useState<ReturnType<typeof import("./kept.ts").keep>>();
  useEffect(() => {
    import("./kept.ts").then(
      (loaded) => setKept(loaded.keep(sync)),
      () => {},
    );
  }, [sync]);
  useEffect(() => (id !== undefined && opened ? kept?.follow(id, opened) : undefined), [kept, id, opened]);

  // The iOS app's native rail (web/rail.ts), a script loaded only where its handler is.
  useEffect(() => {
    const handler = (
      window as Window & { webkit?: { messageHandlers?: { slk?: { postMessage(message: unknown): void } } } }
    ).webkit?.messageHandlers?.slk;
    if (handler)
      import("./rail.ts").then(
        (rail) => rail.startRail(sync, handler),
        () => {},
      );
  }, [sync]);

  // The composer (web/composer.tsx) is a script of its own, as the thread's document is, and loaded like it.
  const [Composer, setComposer] = useState<typeof import("./composer.tsx").default>();
  const [reader] = useState(createReader);
  const composes = listed && project !== undefined && missing === undefined && page === undefined;
  const { panes } = useStore(layout);
  const listShown = useStore(pane);
  const awaited = composes && Composer === undefined;
  useEffect(() => {
    if (awaited) {
      import("./composer.tsx").then(
        (loaded) => setComposer(() => loaded.default),
        () => {},
      );
    }
  }, [awaited, status]);

  return (
    <>
      {listed &&
        (project ? (
          // Its height is the window's, or what the on-screen keyboard leaves of it (web/composer.tsx). The thread list
          // is beside the frame where there are two panes, and the frame is the same element with it and without, so
          // that folding the Duo keeps the place and what was typed.
          <div className="flex h-(--view-height,100dvh)">
            {panes && listShown && <ThreadList sync={sync} current={thread?.id} frame={home} />}
            {/* What the thread sets at an edge of the window is placed in this: its prompt rail, in the middle of the
                height. The safe areas of the top, and of the foot where the composer is not the phone's, which keeps
                its own. */}
            <div className="relative flex min-w-0 flex-1 flex-col pt-(--top) pb-[env(safe-area-inset-bottom)] phone:pb-0">
              <Header
                logo={<LogoMenu sync={sync} current={thread?.id} frame={home} />}
                back={
                  onPage
                    ? { label: "Back", go: leave }
                    : from && { label: `Back to ${from.title || "New thread"}`, go: () => history.back() }
                }
                // The design names the project of a new thread under the composer, and not here.
                project={thread || missing || (page && "project" in page) ? project : undefined}
                branch={branch}
                title={
                  thread ? (
                    <Title thread={thread} project={project.name} branch={branch} opened={opened} reader={reader} />
                  ) : (
                    !missing && (
                      <span className="flex min-w-0 flex-col items-center">
                        {page?.kind === "issue" && (
                          <small className="hidden max-w-full truncate text-[11.5px] leading-[1.25] text-mut phone:block">
                            {project.name}
                          </small>
                        )}
                        <strong className="max-w-full truncate font-[550]">
                          {page ? titleOf(page) : "New thread"}
                        </strong>
                      </span>
                    )
                  )
                }
                panel={thread !== undefined}
                hasDiffs={hasDiffs}
                menu={<More sync={sync} project={project} home={home} thread={thread} />}
              />
              <Navigation sync={sync} project={home} thread={thread} />
              {(thread || missing || page) && (
                <main className="@container min-h-0 flex-1">
                  {page ? (
                    // Each address is a page of its own: a form begins anew.
                    <MainPage key={path} sync={sync} page={page} title={titleOf(page)} />
                  ) : thread ? (
                    <Document
                      sync={sync}
                      status={status}
                      thread={thread}
                      project={project.name}
                      opened={opened}
                      reader={reader}
                    />
                  ) : (
                    <p className="mt-[18vh] text-center text-[13px] text-mut">{missing}</p>
                  )}
                </main>
              )}
              {/* The composer: under the thread, or in the middle of the frame where a thread is started. It is the same
                one in both places, so that a thread which it starts finds it as it left it. */}
              {!missing && !page && (
                <div
                  className={
                    thread
                      ? "@container shrink-0"
                      : "@container flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto pb-[12vh]"
                  }
                >
                  {!thread && (
                    <>
                      <Logo className="size-9" />
                      <h1 className="mt-3 mb-[15px] font-serif text-[32px] leading-[36px] tracking-[-0.03em]">
                        Start a thread
                      </h1>
                    </>
                  )}
                  {Composer && (
                    <Composer
                      sync={sync}
                      status={status}
                      project={project}
                      thread={thread}
                      opened={opened}
                      reader={reader}
                      choice={<ProjectChoice sync={sync} project={project} />}
                    />
                  )}
                </div>
              )}
            </div>
            {thread && !page && <SidePanel sync={sync} status={status} project={project} thread={thread} />}
          </div>
        ) : (
          <EmptyStateLazy sync={sync} status={status} />
        ))}
      {/* Where there is a composer, it says so itself. */}
      {!(composes && Composer) && (
        <Connection
          status={status}
          pill
          // Over the foot of an issue's page.
          className={`pointer-events-none fixed inset-x-0 text-center ${
            page?.kind === "issue"
              ? "bottom-[calc(env(safe-area-inset-bottom)+72px)]"
              : "bottom-[calc(env(safe-area-inset-bottom)+14px)]"
          }`}
        />
      )}
    </>
  );
}

let loadedEmptyState: typeof import("./empty-state.tsx").EmptyState | undefined;

/** Loads EmptyState lazily (with reconnect retry and module-level cache) so ProjectForm stays out of first paint. */
function EmptyStateLazy({ sync, status }: { sync: Sync; status: Status }) {
  const [View, setView] = useState(() => loadedEmptyState);
  useEffect(() => {
    if (View) return;
    let active = true;
    import("./empty-state.tsx").then(
      (loaded) => {
        loadedEmptyState = loaded.EmptyState;
        if (active) setView(() => loaded.EmptyState);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [View, status]);
  return View ? <View sync={sync} /> : null;
}

export function App() {
  const sync = useStore(session);
  // Not known yet: the page stays as the style sheet painted it.
  if (sync === undefined) return null;
  return sync ? <Shell sync={sync} /> : <SignIn />;
}
