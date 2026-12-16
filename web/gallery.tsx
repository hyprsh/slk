// Pictures of the thread's folder alone in a paragraph of a reply, as the design's gallery: a
// row of them, each with its name, which opens large with the previous and the next. A script of its own, loaded with
// the first gallery a thread shows; the lightbox is the one of a prompt's pictures (web/lightbox.tsx).
import { useState } from "react";
import { Icon, Lightbox } from "./lightbox.tsx";

/** The pictures, by where the host serves them, with their names: a title, else a description, else the path. */
export function Gallery({ pictures }: { pictures: readonly { src: string; name: string }[] }) {
  const [open, setOpen] = useState<number>();
  /** The pictures the host had none for, which show their names alone. */
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const count = pictures.length;
  return (
    <div className="gallery" style={{ gridTemplateColumns: `repeat(${Math.min(count, 3)}, minmax(0, 1fr))` }}>
      {pictures.map(({ src, name }, index) =>
        missing.has(src) ? (
          // A picture is its place in the paragraph.
          <span key={index}>{name}</span>
        ) : (
          <button key={index} type="button" aria-label={`Enlarge ${name}`} onClick={() => setOpen(index)}>
            <span className="shot">
              <img src={src} alt={name} onError={() => setMissing((had) => new Set(had).add(src))} />
              <Icon d="M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16m10 18-4.3-4.3M11 8v6m-3-3h6" />
            </span>
            {name}
          </button>
        ),
      )}
      {open !== undefined && (
        <Lightbox
          {...pictures[open]!}
          gallery={pictures}
          index={open}
          pick={setOpen}
          close={() => setOpen(undefined)}
          previous={() => setOpen((open + count - 1) % count)}
          next={() => setOpen((open + 1) % count)}
        />
      )}
    </div>
  );
}
