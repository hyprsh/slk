// A box of a reply's task list that can be ticked: the user's, kept by the thread as an entry
// the model never gets, so every device draws it. A box is its place among the reply's boxes as they are drawn, which
// is the same on every device; one of a reply that is still written cannot be ticked. A script of its own, loaded with
// the first task list a thread shows.
import { useLayoutEffect, useRef, useState } from "react";
import type { Ticking } from "./markdown.tsx";

/** The box, `checked` as the reply wrote it, ticked as the newest of the thread's entries for it says. */
export function Box({ checked, ticks, tick, writing }: { checked: boolean } & Ticking) {
  const box = useRef<HTMLInputElement>(null);
  const [place, setPlace] = useState(-1);
  const [label, setLabel] = useState("");
  /**
   * What was asked of the host, until the box has an entry more than it had then, and the host's words when it
   * refused. The thread's view is drawn once a frame, maybe after the answer.
   */
  const [asked, setAsked] = useState<{ ticked: boolean; count: number }>();
  const [problem, setProblem] = useState("");
  // Its place among the boxes of the reply's text, also those still drawn without this script, and its item's text,
  // which a reply that is written may add to until it ends. A box of a footnote is none of them, and is not ticked.
  useLayoutEffect(() => {
    const element = box.current!;
    const boxes = element.closest("[data-reply]")!.querySelectorAll("input[data-box]:not(.cite-note *, .sources *)");
    setPlace([...boxes].indexOf(element));
    setLabel(element.closest("li")?.textContent?.trim().slice(0, 200) ?? "");
  }, [writing]);
  const stored = ticks[place];
  const shown = asked && (stored?.count ?? 0) <= asked.count ? asked.ticked : (stored?.ticked ?? checked);
  return (
    <>
      <input
        ref={box}
        type="checkbox"
        data-box=""
        aria-label={label}
        checked={shown}
        disabled={writing || place < 0}
        onChange={(event) => {
          const ticked = event.currentTarget.checked;
          setAsked({ ticked, count: stored?.count ?? 0 });
          setProblem("");
          tick(place, ticked).catch((error: Error) => {
            setAsked(undefined);
            setProblem(error.message);
          });
        }}
      />
      {problem && (
        <span role="alert" className="text-[12px] text-mut">
          {problem}{" "}
        </span>
      )}
    </>
  );
}
