// A footnote's reference in a reply, as the design's citation chip: its number, which opens
// the footnote over the text, beside the chip. A popover of the browser's: Escape, a click elsewhere and the chip
// close it. And the footnotes, listed under the reply, closed, as the design's notes. A script of its own, loaded with
// the first footnote a thread shows, which draws its own icons.
import { type CSSProperties, type ReactNode, useId } from "react";

/** The chip of the footnote `number`, which opens `children`, the footnote. */
export function Cite({ number, children }: { number: number; children: ReactNode }) {
  const id = useId();
  const anchor = `--cite${id.replace(/\W/g, "")}`;
  return (
    <>
      <button
        type="button"
        className="cite"
        popoverTarget={id}
        aria-label={`Source ${number}`}
        style={{ anchorName: anchor } as CSSProperties}
      >
        {number}
      </button>
      <span
        id={id}
        popover="auto"
        role="note"
        className="cite-note"
        style={{ positionAnchor: anchor } as CSSProperties}
      >
        {children}
      </span>
    </>
  );
}

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

/** The footnotes of a reply, `children`, each an item of the list, under a line that opens them. */
export function Sources({ children }: { children: ReactNode[] }) {
  return (
    <details className="sources">
      <summary>
        {icon(
          "M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4M2 6h4m-4 4h4m-4 4h4m-4 4h4m15.4-11.4a2.1 2.1 0 1 0-3-3l-5 5a2 2 0 0 0-.5.9l-.8 2.9a.5.5 0 0 0 .6.6l2.9-.8a2 2 0 0 0 .9-.5z",
        )}
        {children.length} {children.length === 1 ? "source" : "sources"}
        {icon("m9 18 6-6-6-6")}
      </summary>
      <ol>{children}</ol>
    </details>
  );
}
