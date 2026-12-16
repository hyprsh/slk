// References (docs/design/features.md, References): a sent prompt drawn with inline references: a command with ⌘ and a
// verb, a skill with sparkles and a verb, a file or a thread a word in the ink of a reference, without `@`. A script of
// its own, which a heading and the queue load when one of them shows a prompt that names something, and the composer's
// completion (web/completion.tsx) imports.
import { Command, Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { sentNames } from "./names.ts";

/**
 * A sent prompt with its references drawn: in a heading or a list of prompts (`sent`), with the design's small icon,
 * or in the queue, where the icon is the text's size and a reference is a little bolder.
 */
export function Words({ text, got, queued = false }: { text: string; got: string; queued?: boolean }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const name of sentNames(text, got)) {
    parts.push(text.slice(at, name.start));
    const Icon = name.kind === "command" ? Command : name.kind === "skill" ? Sparkles : undefined;
    parts.push(
      <span
        key={name.start}
        className={
          Icon
            ? `whitespace-nowrap [&_svg]:inline-block [&_svg]:text-(--ref-ink) ${queued ? "font-[495] [&_svg]:mr-[0.34em] [&_svg]:size-[1em] [&_svg]:align-[-0.13em] [&_svg]:stroke-[1.8]" : "[&_svg]:mr-[0.24em] [&_svg]:size-[0.68em] [&_svg]:align-[0.01em] [&_svg]:stroke-[1.75]"}`
            : `text-(--ref-ink) ${queued ? "font-[495]" : ""}`
        }
      >
        {Icon && <Icon aria-hidden />}
        {name.shown}
      </span>,
    );
    at = name.end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}
