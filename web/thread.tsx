// A thread as a document, as the design's "Focus thread" has it: the prompts are headings, the replies are prose under
// them, and the reply that is being written grows at the end. The first paint needs none of this, so this file and
// what it alone imports, the Markdown parser and the highlighter, are a script of their own (web/app.tsx loads it).
import { ChevronRight, FileCode2, Play } from "lucide-react";
import { Fragment, memo, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Failure } from "../host/contract.ts";
import type { End } from "./failure.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/ui/tooltip";
import { diffOf } from "./activity.ts";
import { Activity, Diff, Place, Spinner } from "./activity.tsx";
import { QuietButton } from "./controls.tsx";
import { Logo } from "./logo.tsx";
import { CopyButton, Markdown, Rich } from "./markdown.tsx";
import { Decide, type Deciding, Later, PermissionCard, Shown } from "./permission.tsx";
import type { QuestionPlace, Reader } from "./reader.ts";
import { liveOf, type OpenThread, queueOf, type ThreadCopy } from "./sync.ts";
import {
  type Call,
  documentOf,
  type Prompt,
  type ReplyFile,
  type Reply as ReplyItem,
  sameFiles,
  sameParts,
  sameTicks,
  took,
} from "./transcript.ts";

const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const timeToTheSecond = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
/** A time as the design writes it out: "Dec 15 · 00:57:56". */
const when = (at: number) => `${day.format(at)} · ${timeToTheSecond.format(at)}`;

/**
 * The thread's copy as it was when the last frame began. The host sends a change for every chunk of a reply, and
 * several of them may arrive between two frames: the page takes them in once, before it is painted.
 */
function useFrames(thread: OpenThread): ThreadCopy {
  const [store] = useState(() => {
    let shown = thread.get();
    return {
      get: () => shown,
      subscribe(listener: () => void) {
        let frame = 0;
        const show = () => {
          frame = 0;
          shown = thread.get();
          listener();
        };
        // The copy may have changed between the first render and this.
        show();
        const end = thread.subscribe(() => {
          frame ||= requestAnimationFrame(show);
        });
        return () => {
          cancelAnimationFrame(frame);
          end();
        };
      },
    };
  });
  return useSyncExternalStore(store.subscribe, store.get);
}

/**
 * Where the reader is: more than a little away from the thread's end, which prompt the view is at, and where the
 * card of the oldest question that waits is.
 */
type Place = { away: boolean; prompt: number; question: QuestionPlace };

/**
 * Keeps the reader's place in `view`, which scrolls `content`: at the end it stays at the end while the content
 * grows, and anywhere else what is at the top of the view stays where it is, whatever changes its height above:
 * earlier entries that are loaded, and entries that take their own height as they come near (the browser's own
 * scroll anchoring is turned off, because Safari has none). Tells of the place after every scroll and every change
 * of height. Returns what ends it.
 */
function keepPlace(view: HTMLElement, content: HTMLElement, tell: (place: Place) => void) {
  /** Whether the view is at the end, where it stays. A thread opens at its end. */
  let following = true;
  /**
   * Where the view was put to stay at the end, and its heights then. The event that tells of that scroll may come after
   * the content has grown again, by what was drawn between two frames: it is no scroll of the reader's, and the view
   * stays at the end.
   */
  let placed = { top: -1, client: 0, all: 0 };
  /** Otherwise the child of the content that is held in place, how far below the view's top it is, and the scroll position then. */
  let held: { child: Element; top: number; scrolled: number } | undefined;
  const fromEnd = () => view.scrollHeight - view.scrollTop - view.clientHeight;
  function placeAtEnd() {
    view.scrollTop = view.scrollHeight;
    placed = { top: view.scrollTop, client: view.clientHeight, all: view.scrollHeight };
  }
  const below = (element: Element) => element.getBoundingClientRect().top - view.getBoundingClientRect().top;
  /** Of elements one under the other, the first that begins at `line` under the view's top or below it, as its index. */
  function firstFrom(elements: ArrayLike<Element>, line: number) {
    let first = 0;
    let end = elements.length;
    while (first < end) {
      const middle = (first + end) >> 1;
      if (below(elements[middle]!) < line) first = middle + 1;
      else end = middle;
    }
    return first;
  }
  /** Picks what is held in place: nothing at the end. */
  function hold() {
    held = undefined;
    if (following) return;
    // The first child that begins in the view: what changes its place is above it. Without one, the child before
    // it, which fills the view: that one is drawn, and so has its own height. Never a place where entries are
    // loaded: they come in under it, and it stays where it is.
    const children = content.children;
    const first = firstFrom(children, 0);
    const kept = (child: Element | undefined) => (child?.hasAttribute("data-more") ? undefined : child);
    const inView = (child: Element | undefined) =>
      child && below(child) < view.clientHeight ? kept(child) : undefined;
    const child =
      inView(children[first]) ?? inView(children[first + 1]) ?? kept(children[first - 1]) ?? children[first - 2];
    if (child) held = { child, top: below(child), scrolled: view.scrollTop };
  }
  function report() {
    // The prompt of the view is the last one that begins in its upper third, and at the end the last one.
    const prompts = content.querySelectorAll(":scope > [data-prompt]");
    const prompt =
      following && view.scrollTop > 0
        ? prompts.length - 1
        : Math.max(0, firstFrom(prompts, view.clientHeight * 0.3 + 0.5) - 1);
    // As the design tells it: the card is in the view while its foot is, and above it once that is near the top.
    const card = content.querySelector("[data-question=waiting]");
    let question: QuestionPlace;
    if (card) {
      const foot = card.getBoundingClientRect().bottom - view.getBoundingClientRect().top;
      question = foot <= 30 ? "above" : foot > view.clientHeight + 12 ? "below" : "in";
    }
    tell({ away: fromEnd() > 100, prompt, question });
  }
  // After a change of height, before it is painted.
  const sizes = new ResizeObserver(() => {
    if (following) placeAtEnd();
    // Not after a scroll that no event has told of yet: what is held then is no longer what is in view.
    else if (held?.child.isConnected && held.scrolled === view.scrollTop) {
      const moved = below(held.child) - held.top;
      if (Math.abs(moved) >= 1) {
        view.scrollTop += moved;
        held.scrolled = view.scrollTop;
      }
    } else hold();
    report();
  });
  const scrolled = () => {
    // Nor is it the reader's when the view got taller or the content shorter, and it moved up by no more than that: the
    // browser moved it, as it does when the on-screen keyboard closes after a prompt is sent.
    const less = Math.max(0, view.clientHeight - placed.client) + Math.max(0, placed.all - view.scrollHeight);
    const moved = placed.top - view.scrollTop;
    // A pixel more, because the heights are rounded.
    following = (following && moved >= 0 && moved <= (less && less + 1)) || fromEnd() < 2;
    if (following && less > 0) placeAtEnd();
    // A scroll that put back what is held leaves it held where it was: a scroll position is a whole number, and
    // holding anew what was put back to the nearest one would let it drift.
    if (following || held?.scrolled !== view.scrollTop) hold();
    report();
  };
  view.addEventListener("scroll", scrolled, { passive: true });
  sizes.observe(view);
  sizes.observe(content);
  return {
    /**
     * Notes where `element` is, and returns what puts it back there after a change of the page that the reader made
     * at it, such as opening what is under it. Then the view stays at the end only if that is where it still is.
     */
    pin(element: Element) {
      const top = below(element);
      return () => {
        if (!element.isConnected) return;
        const moved = below(element) - top;
        if (Math.abs(moved) >= 1) view.scrollTop += moved;
        following = fromEnd() < 2;
        hold();
        report();
      };
    },
    /** To the card of the oldest question that waits, with the keyboard on its options. At once, as to a prompt. */
    toQuestion() {
      const card = content.querySelector("[data-question=waiting]");
      card?.scrollIntoView({ block: "start" });
      card?.querySelector<HTMLElement>("input:checked")?.focus({ preventScroll: true });
    },
    /** To the end, where the view then stays. */
    toEnd() {
      following = true;
      held = undefined;
      placeAtEnd();
      report();
    },
    stop() {
      view.removeEventListener("scroll", scrolled);
      sizes.disconnect();
    },
  };
}

/** Scrolls to a prompt of the document, by its key. At once: on the way, entries would take their height and move it. */
const showPrompt = (key: string) => document.getElementById(key)?.scrollIntoView({ block: "start" });

/** The references of a prompt that names something (web/references.tsx), which the first such prompt loads. */
const references = () => import("./references.tsx");
/** The pictures and files a prompt was sent with (web/attach.tsx). */
const attachments = () => import("./attach.tsx");

/**
 * A prompt: the first of a thread is the document's title, every later one a section's heading. One that names
 * something has its references drawn, once their script is there.
 */
const Heading = memo(function Heading({
  id,
  text,
  first,
  got,
}: {
  id: string;
  text: string;
  first: boolean;
  got: string | undefined;
}) {
  const Level = first ? "h1" : "h2";
  return (
    <Level
      id={id}
      data-prompt
      className={`mb-[clamp(24px,3.5vh,32px)] font-serif whitespace-pre-wrap text-pretty first:mt-0 ${
        first
          ? "text-[clamp(26px,3.6cqw,34px)] leading-[1.2] tracking-[-0.018em] @phone:text-[calc(28px*var(--type-scale))] @phone:leading-[1.21]"
          : "mt-[calc(clamp(52px,7.5vh,72px)-40px)] text-[clamp(22px,2.7cqw,27px)] leading-[1.24] tracking-[-0.015em] @phone:text-[calc(22px*var(--type-scale))] @phone:leading-[1.27]"
      }`}
    >
      {got === undefined ? (
        text
      ) : (
        <Later load={references} show={({ Words }) => <Words text={text} got={got} />} or={text} />
      )}
    </Level>
  );
});

/**
 * The line of a reply that was stopped, as the design's "Streaming" has it once it is stopped: "Stopped", how long the
 * reply ran, and on the thread's last reply, while nothing runs, Resume. Not over the reply but under it, where it
 * stopped: the design's line over a reply is the one that tells of its steps while it works (`v0.2`).
 */
function Stopped({ took: ms, resume }: { took: number | undefined; resume: (() => Promise<unknown>) | undefined }) {
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);
  async function go() {
    setSending(true);
    setProblem("");
    try {
      await resume!();
    } catch (error) {
      setProblem((error as Error).message);
    }
    setSending(false);
  }
  return (
    <>
      <div className="stopped">
        <Logo className="logo" />
        <span>Stopped</span>
        {ms !== undefined && <span className="ran">{took(ms)}</span>}
        {resume && (
          <button type="button" aria-disabled={sending} onClick={() => sending || void go()}>
            <Play />
            Resume
          </button>
        )}
      </div>
      {problem && <p role="alert">{problem}</p>}
    </>
  );
}

/** The question card (web/question.tsx), and the card of a failure and the line of a retry (web/failure.tsx). */
const questions = () => import("./question.tsx");
const failures = () => import("./failure.tsx");

/** The card of a call that asked a question. */
function Question({ call }: { call: Call }) {
  const { answer } = useContext(Decide);
  const pin = useContext(Place);
  return (
    <Later
      load={questions}
      show={({ QuestionCard }) => <QuestionCard call={call} send={answer} pin={pin} Shown={Shown} />}
    />
  );
}

/** The card of what a reply changed, and the side panel (web/changes.tsx), which this script gives what they draw with. */
const changes = () => import("./changes.tsx");
export const given = { Diff, diffOf, Chevron: ChevronRight, FileIcon: FileCode2 };

/** The card of the files that a reply's writes and edits changed. */
function Changes({ files }: { files: readonly ReplyFile[] }) {
  const { thread, folder, sync } = useContext(Decide);
  const pin = useContext(Place);
  return (
    <Later
      load={changes}
      show={({ Card }) => <Card files={files} sync={sync} thread={thread} folder={folder} pin={pin} given={given} />}
      // Until its script is there, its place, as high as the card with its files closed: what comes in later would
      // move the end that the view keeps.
      or={
        <div className="review card" aria-hidden="true">
          <div data-summary="">&nbsp;</div>
          {files.map((file) => (
            <div key={file.path} data-file="">
              <div className="head">
                <button type="button" tabIndex={-1}>
                  &nbsp;
                </button>
              </div>
            </div>
          ))}
        </div>
      }
    />
  );
}

/**
 * A reply: prose, with a line for what the agent did with its tools wherever it used some, the card of the files it
 * changed once it has ended, and under it, where the
 * pointer or the keyboard is, a button that copies its Markdown, when it ended and how long it took. A reply that was
 * stopped says so in a line, with `resume` when it can be resumed. One that failed has its card, which Retries with
 * `resume`. On the thread's last reply, `end` is what the card says of it, or the request that waits to be retried.
 * Its boxes are ticked by the entry of its prompt, `id` without its `r` and `p`.
 */
const Reply = memo(
  function Reply({
    id,
    text,
    parts,
    files,
    ticks,
    state,
    at,
    took: ms,
    error,
    resume,
    end,
  }: Omit<ReplyItem, "kind" | "key"> & {
    id: string;
    resume: (() => Promise<unknown>) | undefined;
    end: End | undefined;
  }) {
    const ended = state !== "writing";
    const { thread, sync } = useContext(Decide);
    const ticking = {
      ticks,
      writing: !ended,
      tick: (box: number, ticked: boolean) => sync.tick(thread, Number(id.slice(2)), box, ticked),
    };
    return (
      // The space under a reply is its own, and so is some to its sides, so that the line of actions is inside it: what
      // is outside an entry that the browser may leave undrawn is not drawn.
      <div
        data-reply={state}
        className="group/reply relative -mx-3 px-3 pb-10 [contain-intrinsic-size:auto_240px] [content-visibility:auto]"
      >
        <div className={`prose ${ended ? "" : "writing"}`}>
          {parts.map((part, index) =>
            part.kind === "text" ? (
              // A part is its place in the reply.
              <Rich key={index} value={ticking}>
                <Markdown text={part.text} writing={!ended} />
              </Rich>
            ) : part.kind === "question" ? (
              // By its question: calls that run at the same time can change the places of the parts.
              <Question key={`q${part.call.question!.id}`} call={part.call} />
            ) : (
              // The calls that asked for a permission, each as its card, over the line of the run they are in.
              <Fragment key={index}>
                {part.calls.map((call) => call.permission && <PermissionCard key={call.permission.id} call={call} />)}
                {/* While a request waits to be asked again, the line under the calls is the one that runs. */}
                <Activity calls={part.calls} took={part.took} working={!ended && !end && index === parts.length - 1} />
              </Fragment>
            ),
          )}
          {(end || state === "failed") && (
            <Later
              load={failures}
              show={({ Ending }) => (
                <Ending end={end} error={error} retry={resume} Chevron={ChevronRight} Spinner={Spinner} />
              )}
            />
          )}
          {/* The caret of a reply that has nothing yet. */}
          {!ended && !end && parts.length === 0 && <p />}
        </div>
        {ended && files.length > 0 && <Changes files={files} />}
        {state === "stopped" && <Stopped took={ms} resume={resume} />}
        {ended && text !== "" && at !== undefined && (
          <div className="absolute inset-x-3 bottom-[6.6px] opacity-0 transition-opacity duration-[130ms] select-none group-hover/reply:opacity-100 has-focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
            <div className="-ml-[7px] flex w-fit items-center text-[12px] leading-[1.45] font-[420] tracking-normal whitespace-nowrap text-mut tabular-nums">
              <CopyButton
                text={() => text}
                label="Copy reply"
                aria-description={`${state === "stopped" ? "Stopped" : "Completed"} ${when(at)}${ms === undefined ? "" : ` · Took ${took(ms)}`}`}
                className="min-w-[74px] justify-start gap-[6px] px-[7px] py-[5px] font-[470] hover:text-fg [&_svg:not([class*='size-'])]:size-[14px]"
              >
                {true}
              </CopyButton>
              <span className="ml-1 flex items-center gap-[7px] border-l border-edge pl-3 leading-[12px]">
                <time title={when(at)} dateTime={new Date(at).toISOString()}>
                  {time.format(at)}
                </time>
                {ms !== undefined && (
                  <>
                    <span aria-hidden="true">·</span> Took {took(ms)}
                  </>
                )}
              </span>
            </div>
          </div>
        )}
      </div>
    );
  },
  // The parts of a reply are put together anew with every entry of the thread: what counts is what they show.
  (a, b) =>
    a.state === b.state &&
    a.at === b.at &&
    a.took === b.took &&
    a.error === b.error &&
    a.resume === b.resume &&
    a.end === b.end &&
    sameTicks(a.ticks, b.ticks) &&
    sameParts(a.parts, b.parts) &&
    sameFiles(a.files, b.files),
);

/**
 * Where entries can be loaded: the ones before the oldest the client has, or the ones it missed while it was not
 * connected. They are loaded when the place comes near the view, and by the button, which is also what is left when
 * that failed.
 */
function LoadMore({ label, load, gap }: { label: string; load: () => Promise<void>; gap?: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const [loading, setLoading] = useState(false);
  const latest = useRef(load);
  const run = useRef<() => void>(undefined);
  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    const place = button.current!;
    let busy = false;
    let ended = false;
    const near = new IntersectionObserver((entries) => entries.at(-1)!.isIntersecting && run.current!(), {
      root: place.closest("[data-view]"),
      rootMargin: "600px 0px",
    });
    run.current = () => {
      if (busy) return;
      busy = true;
      setLoading(true);
      void (async () => {
        const loaded = await latest.current().then(
          () => true,
          () => false,
        );
        busy = false;
        if (ended) return;
        setLoading(false);
        // The place may still be near, which the observer tells only of a place it begins to watch. Not after a
        // failure, which would fail again at once: then it is tried when the place comes near again, or by the button.
        if (loaded) {
          near.disconnect();
          near.observe(place);
        }
      })();
    };
    near.observe(place);
    return () => {
      ended = true;
      near.disconnect();
    };
  }, []);
  return (
    <div data-more data-gap={gap || undefined} className="load-more">
      <QuietButton ref={button} aria-disabled={loading} onClick={() => run.current?.()}>
        {loading ? "Loading…" : label}
      </QuietButton>
    </div>
  );
}

/**
 * The prompt rail: a dot for every prompt at the left edge. The dot of the prompt in view is darker, a dot under the
 * pointer or the keyboard shows its prompt and when it was sent, and a press goes to it.
 */
const Rail = memo(function Rail({ prompts, current }: { prompts: readonly Prompt[]; current: number }) {
  const rail = useRef<HTMLElement>(null);
  // A rail with more dots than it has room for scrolls, and keeps the dot of the prompt in view in its own view. In the
  // next frame, whose layout is the last one's: read at once, the rail's place would lay out the page again in the
  // frame that draws a new prompt.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const nav = rail.current;
      const dot = nav?.children[current] as HTMLElement | undefined;
      if (!nav || !dot || prompts.length === 0) return;
      if (dot.offsetTop < nav.scrollTop) nav.scrollTop = dot.offsetTop;
      else nav.scrollTop = Math.max(nav.scrollTop, dot.offsetTop + dot.offsetHeight - nav.clientHeight);
    });
    return () => cancelAnimationFrame(frame);
  }, [current, prompts]);
  return (
    <TooltipProvider delay={110}>
      <nav
        ref={rail}
        aria-label="Your prompts"
        className="prompt-rail absolute top-1/2 left-[clamp(0px,2.6cqw-6px,22px)] z-2 flex max-h-[60%] -translate-y-1/2 flex-col overflow-y-auto overscroll-contain [scrollbar-width:none] @max-[540px]:hidden phone:hidden"
      >
        {prompts.map((prompt, index) => (
          <Tooltip key={prompt.key}>
            <TooltipTrigger
              aria-current={index === current ? "location" : undefined}
              aria-label={`Go to prompt ${index + 1}: ${prompt.text}`}
              onClick={() => showPrompt(prompt.key)}
            >
              <span />
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={6} className="prompt-tip data-open:animate-slide">
              <time dateTime={new Date(prompt.at).toISOString()} className="text-[11.5px] text-mut tabular-nums">
                {when(prompt.at)}
              </time>
              <span className="max-h-[35vh] overflow-auto whitespace-pre-wrap text-pretty">{prompt.text}</span>
            </TooltipContent>
          </Tooltip>
        ))}
      </nav>
    </TooltipProvider>
  );
});

/**
 * The thread that is open, as a document. Nothing before the host has sent it, and nothing for a thread without a
 * prompt. `read` marks the thread read, which the document does for an `unread` one once it shows it. It tells
 * `reader` whether the view is away from the thread's end, and how to go there: "Jump to latest" is the composer's.
 * The permissions that its calls asked for are cards in it, which `deciding` answers, and `resume` goes on with its
 * last reply when that was stopped or failed, which `failure`, the row's, says why.
 */
export default function Thread({
  thread,
  unread,
  failure,
  read,
  reader,
  deciding,
  resume,
}: {
  thread: OpenThread;
  unread: boolean;
  failure: Failure | null;
  read: () => Promise<unknown>;
  reader: Reader;
  /** What the cards of the thread's permissions show of the thread, and what sends their answers. */
  deciding: Deciding;
  resume: () => Promise<unknown>;
}) {
  const { view, error } = useFrames(thread);
  const scroller = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const [prompt, setPrompt] = useState(0);
  const shown = view !== undefined;
  /** What keeps the reader's place in the document that is shown, for what the reader opens and closes in it. */
  const place = useRef<ReturnType<typeof keepPlace>>(undefined);
  const [pin] = useState(() => (element: Element) => place.current?.pin(element) ?? (() => {}));
  // Before the first paint of the document, so that it is painted at its end.
  useLayoutEffect(() => {
    if (!shown) return;
    const kept = keepPlace(scroller.current!, article.current!, (next) => {
      setPrompt(next.prompt);
      reader.tell(next);
    });
    place.current = kept;
    const hide = reader.show(kept);
    kept.toEnd();
    return () => {
      place.current = undefined;
      hide();
      kept.stop();
    };
  }, [shown, reader]);
  // A thread that is on screen is read, and it is on screen only while the page is.
  const latestRead = useRef(read);
  useEffect(() => {
    latestRead.current = read;
  });
  useEffect(() => {
    if (!unread || !shown) return;
    const look = () => {
      // Without an answer, the thread stays unread, and is marked again when the connection is back.
      if (document.visibilityState === "visible") latestRead.current().catch(() => {});
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [unread, shown]);
  if (!view) return error === undefined ? null : <p className="mt-[18vh] text-center text-[13px] text-mut">{error}</p>;
  const { items, prompts } = documentOf(view);
  // Only the last reply can be resumed or retried, and only while nothing runs: the last work of the thread is the one
  // that was stopped or failed. A run that found nothing to answer would end so again.
  const live = liveOf(view);
  const ended = live?.run ? undefined : live?.runFailure;
  const resumable = ended !== undefined && ended.reason !== "nothing_to_answer" && ended.reason !== "reset";
  // How the last reply ends: a request that waits to be asked again, or why it failed, with the follow-ups that wait.
  const retry = live?.run ? live.generation?.retry : undefined;
  const last = items.at(-1);
  const end: End | undefined = retry
    ? { retry }
    : last?.kind === "reply" && last.state === "failed" && ended
      ? { failure, detail: ended.detail ?? "", queued: queueOf(view).length }
      : undefined;
  return (
    <Place value={pin}>
      <Decide value={deciding}>
        {prompts.length > 0 && <Rail prompts={prompts} current={prompt} />}
        <div
          ref={scroller}
          data-view
          // It slides in itself: a document that slides in it would change how far it scrolls.
          className="h-full animate-[slide_0.2s_ease-out] scroll-py-[30px] overflow-auto [mask-image:linear-gradient(transparent,#000_14px,#000_calc(100%-16px),transparent)] [overflow-anchor:none]"
        >
          <article
            ref={article}
            className="mx-auto w-[min(712px,100%-2*clamp(24px,6cqw,78px))] pt-[clamp(14px,3.8vh,70px)] pb-5 text-[15.5px] leading-[1.6] tracking-[-0.008em] wrap-anywhere @phone:pt-[17px] @phone:text-[calc(17px*var(--type-scale))] @phone:leading-[1.52] @phone:tracking-[-0.01em] [@media(max-height:730px)]:pt-[14px]"
          >
            {items.map((item) =>
              item.kind === "prompt" ? (
                <Fragment key={item.key}>
                  <Heading id={item.key} text={item.text} first={item.first} got={item.got} />
                  {item.attachments && (
                    <Later
                      load={attachments}
                      show={({ Sent }) => (
                        <Sent thread={deciding.thread} entry={item.key.slice(1)} files={item.attachments!} />
                      )}
                    />
                  )}
                </Fragment>
              ) : item.kind === "reply" ? (
                <Reply
                  key={item.key}
                  id={item.key}
                  text={item.text}
                  parts={item.parts}
                  files={item.files}
                  ticks={item.ticks}
                  state={item.state}
                  at={item.at}
                  took={item.took}
                  error={item.error}
                  resume={resumable && item === last && item.state !== "writing" ? resume : undefined}
                  end={item === last ? end : undefined}
                />
              ) : item.kind === "earlier" ? (
                <LoadMore key={item.key} label="Load earlier" load={thread.loadEarlier} />
              ) : (
                <LoadMore key={item.key} label="Load what was missed" load={() => thread.fillGap(item.gap)} gap />
              ),
            )}
          </article>
        </div>
      </Decide>
    </Place>
  );
}
