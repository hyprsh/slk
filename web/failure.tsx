// When the model side fails: the line of a reply while a request waits to be asked again,
// counting down, and the card of a reply that failed, as the design's "Errors" draws its card: a red outline, what
// failed in plain words, a line on what Retry does, Details with the provider's message, and Retry. Its picture and
// progress bar are of that example's upload, and not here. The first paint of a thread does not need either, so they
// are a script of their own, loaded with the first one a thread shows.
//
// Why a reply failed is the thread's row (`Thread.failure`), which the host reads from pi-durable, and the provider's
// message, which the host has cleaned of secrets, is the thread's view.
import { CircleAlert, RotateCcw } from "lucide-react";
import { type ComponentType, useEffect, useId, useState } from "react";
import type { Failure } from "../host/contract.ts";
import { failureTitles } from "../host/failure-titles.ts";
import { go as goTo } from "./address.ts";
import { TextButton } from "./controls.tsx";

/** The icons the thread's document has, which it gives: imported here, they would be split out of its script. */
export type Icons = { Chevron: ComponentType; Spinner: ComponentType<{ className?: string }> };

/**
 * How the thread's last reply ends, as its document tells it: a request that waits to be asked again, or that the
 * reply failed, why (the row's `failure`, nothing until the row says it), with the provider's message and the
 * number of follow-ups that wait behind it.
 */
export type End =
  { retry: { at: number; error: string } } | { failure: Failure | null; detail: string; queued: number };

/**
 * The end of a reply: the line of a retry, or the card of a failure. A reply that failed and is not the thread's last
 * has no `end`, and its card says that it failed, with the provider's message, `error`. `retry` goes on with the last.
 */
export function Ending({
  end,
  error,
  retry,
  Chevron,
  Spinner,
}: Icons & { end: End | undefined; error: string | undefined; retry: (() => Promise<unknown>) | undefined }) {
  if (end && "retry" in end) return <Retrying retry={end.retry} Spinner={Spinner} />;
  if (end?.failure === null) return null;
  return (
    <ErrorCard
      failure={end?.failure}
      detail={end?.detail || error || ""}
      queued={end?.queued ?? 0}
      retry={retry}
      Chevron={Chevron}
    />
  );
}

/** The words for a retry's reason, from the provider's message, as pi-ai's patterns of what it retries group them. */
function reason(error: string) {
  if (/rate.?limit|too many requests|\b429\b/i.test(error)) return "rate limited";
  if (/overloaded|capacity|busy|high demand|unavailable|\b(503|529)\b/i.test(error)) return "overloaded";
  if (/\b5\d\d\b|server.?error|internal.?error|api_error/i.test(error)) return "server error";
  // pi-durable's words for a request the host was stopped during.
  if (/^The host stopped/.test(error)) return "slk restarted";
  return "connection lost";
}

/**
 * The line of a reply whose request failed and waits to be asked again: how long it waits, counted down, and why.
 * `from` and `at` are the host's clock, which a client's is taken to agree with.
 */
function Retrying({ retry, Spinner }: { retry: { at: number; error: string }; Spinner: Icons["Spinner"] }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const left = Math.ceil((retry.at - now) / 1000);
  return (
    <div className="activity" data-activity="working">
      <div className="row">
        <Spinner className="logo" />
        <span className="truncate">
          {left > 0 ? `Waiting ${left}s to retry` : "Retrying"} · {reason(retry.error)}
        </span>
      </div>
    </div>
  );
}

/**
 * What Retry does, in the card's line, under what failed, its title (host/failure-titles.ts). `{provider}` is the
 * failure's.
 */
const lines: Record<Failure["kind"], string> = {
  unreachable:
    "The connection to {provider} failed, also when slk tried again. Retry goes on from where the reply stopped.",
  rate_limit:
    "{provider} turned the requests away, also when slk tried again. Retry goes on from where the reply stopped.",
  overloaded:
    "{provider} was too busy to answer, also when slk tried again. Retry goes on from where the reply stopped.",
  server: "{provider} failed on its side, also when slk tried again. Retry goes on from where the reply stopped.",
  refused: "Retry asks the model again, which may end the same way. A prompt that asks otherwise may not.",
  context:
    "The thread is longer than the model can read. Retry needs a model with a larger context; a new thread starts empty.",
  quota: "The plan or the quota of {provider} is used up. Retry works once it allows more.",
  no_key: "slk has no key or sign-in for {provider}. Connect it in Settings, then Retry.",
  sign_in: "{provider} refused its key or sign-in, or it has expired. Connect it again in Settings, then Retry.",
  no_model: "{provider} no longer offers the thread's model. Choose another in the composer, then Retry.",
  interrupted: "slk stopped too often while the model answered. Retry goes on from where the reply stopped.",
  other: "Retry goes on from where the reply stopped.",
};

/**
 * The card of a reply that failed. On the thread's last reply, `failure` says why, `queued` is how many follow-ups
 * wait behind it, and `retry`, while nothing runs, goes on with it. An earlier reply that failed has neither, and
 * its card says only that it failed, with Details. `detail` is the provider's message.
 */
function ErrorCard({
  failure,
  detail,
  queued,
  retry,
  Chevron,
}: {
  failure: Failure | undefined;
  detail: string;
  queued: number;
  retry: (() => Promise<unknown>) | undefined;
  Chevron: Icons["Chevron"];
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const id = useId();
  const named = (text: string) => text.replaceAll("{provider}", failure?.provider || "The provider");
  const [title, line] = failure ? [failureTitles[failure.kind], lines[failure.kind]] : ["This reply failed", ""];
  const said = named(line);
  async function go() {
    setSending(true);
    setProblem("");
    try {
      await retry!();
    } catch (error) {
      setProblem((error as Error).message);
    }
    setSending(false);
  }
  return (
    <section className="failure" data-failure={failure?.kind ?? "earlier"} aria-label={named(title)}>
      <div className="tag">
        <CircleAlert />
        {named(title)}
      </div>
      {line && (
        <p>
          {said}
          {queued > 0 &&
            ` ${queued === 1 ? "1 queued follow-up waits" : `${queued} queued follow-ups wait`} until then.`}
        </p>
      )}
      {problem && (
        <p role="alert" className="problem">
          {problem}
        </p>
      )}
      <div className="buttons">
        <div>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => setOpen(!open)}
          >
            Details
            <Chevron />
          </button>
          {open && (
            <pre id={id} className="log" role="region" aria-label="The provider's message" tabIndex={0}>
              {detail || "The provider gave no message."}
            </pre>
          )}
        </div>
        {/* Settings are a page, at their providers (web/pages.tsx). */}
        {(failure?.kind === "no_key" || failure?.kind === "sign_in") && (
          <TextButton
            onClick={() => goTo("/settings#providers")}
            className="ml-auto rounded-full bg-soft px-[13px] py-[7px] font-[510] text-fg hover:bg-hover hover:text-fg @phone:px-[11px] @phone:py-2 @phone:text-[12px]"
          >
            Open Settings
          </TextButton>
        )}
        {retry && (
          <TextButton
            primary
            aria-disabled={sending}
            onClick={() => sending || void go()}
            className="gap-[6px] rounded-full px-[14px] py-[7px] font-[510] hover:opacity-[.86] @phone:px-[12px] @phone:py-2 @phone:text-[12px] @max-[365px]:px-[10px]! @max-[365px]:py-[7px]! @max-[365px]:text-[11.5px]! [&_svg:not([class*='size-'])]:size-[14px]"
          >
            <RotateCcw />
            Retry
          </TextButton>
        )}
      </div>
    </section>
  );
}
