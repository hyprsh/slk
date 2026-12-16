// Tells, quietly, that the connection to the host is lost, or that the host has a newer client than this page.
import { cn } from "cn";
import { useEffect, useState } from "react";
import type { Status } from "./sync.ts";

/**
 * A line that says so once it has been so for half a second: a short gap, and the time to connect, show nothing. A
 * newer client is offered at once, and loaded only when it is asked for: the composer keeps its draft through it.
 */
export function Connection({ status, className, pill }: { status: Status; className?: string; pill?: boolean }) {
  const away = status === "connecting";
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!away) return;
    const timer = setTimeout(() => setLate(true), 500);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [away]);
  const shell = pill
    ? "inline-flex items-center gap-2 rounded-full border border-edge bg-[color-mix(in_srgb,var(--card)_94%,transparent)] px-3 py-1 shadow-(--card-shadow) backdrop-blur-[14px]"
    : "inline-flex items-center gap-[6px]";
  return (
    // Always there, and empty: a screen reader tells of what comes into it.
    <p role="status" className={cn("text-[12.5px] text-mut", className)}>
      {status === "stale" ? (
        <span className={shell}>
          <span aria-hidden="true" className="size-[6px] shrink-0 rounded-full bg-news" />
          Update available{" · "}
          <button
            type="button"
            className="pointer-events-auto rounded-full bg-soft px-2 py-[1px] text-[11.5px] font-[540] text-fg transition-colors hover:bg-hover"
            onClick={() => location.reload()}
          >
            Reload
          </button>
        </span>
      ) : (
        away &&
        late && (
          <span className={shell}>
            <span aria-hidden="true" className="size-[6px] shrink-0 rounded-full bg-wait" />
            Reconnecting…
          </span>
        )
      )}
    </p>
  );
}
