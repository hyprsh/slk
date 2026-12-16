// A picture opened large: immersive Apple Photos / Quick Look presentation over a blurred dark canvas with floating
// translucent Liquid Glass controls (filename + counter pill, Download, Close, side chevrons, and optional gallery
// thumbnail scrubber). Shared by prompt attachments (web/attach.tsx) and reply galleries (web/gallery.tsx); draws its
// own icons and imports nothing from lucide or the thread script.
import { useEffect, useRef } from "react";

/** An icon of Lucide's, by its path. */
export const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="lightbox-icon" aria-hidden="true">
    <path d={d} />
  </svg>
);
export const Close = () => <Icon d="M18 6 6 18M6 6l12 12" />;
export const button =
  "flex items-center justify-center rounded-full text-mut outline-focus hover:bg-hover hover:text-fg focus-visible:outline-2";

/**
 * A picture opened large: fullscreen modal over a blurred dark canvas with floating Liquid Glass controls.
 * Escape and clicking the backdrop close it; arrow keys, side chevrons, swipe, and thumbnails navigate galleries.
 */
export function Lightbox({
  src,
  name,
  close,
  previous,
  next,
  gallery,
  index,
  pick,
}: {
  src: string;
  name: string;
  close: () => void;
  previous?: () => void;
  next?: () => void;
  gallery?: readonly { src: string; name: string }[];
  index?: number;
  pick?: (index: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  /** Where a finger or the pointer went down on the stage, and whether the release was a swipe. */
  const down = useRef<number | null>(null);
  const swiped = useRef(false);
  useEffect(() => dialog.current!.showModal(), []);
  const shut = (event: { target: EventTarget; currentTarget: EventTarget }) => {
    if (swiped.current) {
      swiped.current = false;
      return;
    }
    if (event.target === event.currentTarget) dialog.current?.close();
  };
  const nav = (to: (() => void) | undefined, label: string, d: string, side: string) =>
    to && (
      <button type="button" aria-label={label} onClick={to} className={`glass nav ${side}`}>
        <Icon d={d} />
      </button>
    );
  return (
    <dialog
      ref={dialog}
      aria-label={name}
      onClose={close}
      onClick={shut}
      onKeyDown={(event) => (event.key === "ArrowLeft" ? previous : event.key === "ArrowRight" ? next : undefined)?.()}
      className="lightbox"
    >
      <div className="bar" onClick={shut}>
        <div className="glass title">
          <h2 className="truncate">{name}</h2>
          {gallery && gallery.length > 1 && index !== undefined && (
            <span>
              {index + 1} of {gallery.length}
            </span>
          )}
        </div>
        <div className="actions">
          <a href={src} download={name} aria-label={`Download ${name}`} className="glass tap">
            <Icon d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
          </a>
          <button type="button" aria-label="Close image" onClick={() => dialog.current!.close()} className="glass tap">
            <Close />
          </button>
        </div>
      </div>
      <div
        onClick={shut}
        onPointerDownCapture={() => {
          swiped.current = false;
        }}
        onPointerDown={(event) => {
          if (!(event.target as Element).closest("button")) down.current = event.clientX;
        }}
        onPointerCancel={() => {
          down.current = null;
        }}
        onPointerUp={(event) => {
          if (down.current === null) return;
          const moved = event.clientX - down.current;
          down.current = null;
          const step = Math.abs(moved) > 40 ? (moved > 0 ? previous : next) : undefined;
          if (step) {
            swiped.current = true;
            step();
          }
        }}
        className="stage"
      >
        {nav(previous, "Previous image", "m15 18-6-6 6-6", "prev")}
        <img src={src} alt={name} draggable={false} />
        {nav(next, "Next image", "m9 18 6-6-6-6", "next")}
      </div>
      {gallery && gallery.length > 1 && pick && (
        <div onClick={shut} className="scrubber">
          <div>
            {gallery.map((item, at) => (
              <button
                key={at}
                type="button"
                aria-label={item.name}
                aria-current={at === index ? "true" : undefined}
                onClick={() => pick(at)}
              >
                <img src={item.src} alt="" />
              </button>
            ))}
          </div>
        </div>
      )}
    </dialog>
  );
}
