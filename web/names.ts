// What a prompt names, sharing the parser in host/names.ts, and for a sent prompt which of its names led to something.
// Without the DOM and without React: web/references.tsx draws them, and web/completion.tsx colours them in the composer.
import { type Name, namesOf, trailingPunctuation } from "../host/names.ts";

export { type Name, namesOf };

/** A name of a sent prompt that led to something, with what is shown for it. */
export type Shown = Omit<Name, "kind"> & { kind: Name["kind"] | "skill"; shown: string };

/** A command's or a skill's name as a verb: "review" is "Review". */
const verb = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/**
 * The names of a sent prompt that led to something, by `got`, what the model got for it (host/engine.ts `expand`): a
 * first word that was a command or a skill, the files whose text or note follows the prompt, tried also without the
 * punctuation at their end as the host tries them, and the threads whose summary follows, shown by the title they had.
 * A file's text that holds such a block itself could make another name look found: a limit taken for a word's colour.
 */
export function sentNames(text: string, got: string): Shown[] {
  const shown: Shown[] = [];
  for (const name of namesOf(text)) {
    if (name.kind === "command") {
      // The prompt as typed begins what the model got when its first word was neither.
      if (got.startsWith(text)) continue;
      const kind =
        got.startsWith(`<skill name="${name.name}" `) || got.startsWith(`<skill name="${name.name}">`)
          ? "skill"
          : "command";
      shown.push({ ...name, kind, shown: verb(name.name) });
    } else if (name.kind === "file") {
      const bare = name.name.replace(trailingPunctuation, "");
      const found = [name.name, bare].find((path) => path && got.includes(`\n\n<file path=${JSON.stringify(path)}>\n`));
      if (found === undefined) continue;
      // Without the punctuation, which stays text, unless the path was quoted.
      const end = found === name.name || text[name.start + 1] === '"' ? name.end : name.start + 1 + found.length;
      shown.push({ ...name, name: found, end, shown: found });
    } else {
      const title = new RegExp(`\\n\\n<thread id="${name.name}" title=("(?:[^"\\\\]|\\\\.)*")>\\n`).exec(got)?.[1];
      if (title === undefined) continue;
      // A file's text could hold such a line with an escape JSON does not know: then it is no title.
      let named: string;
      try {
        named = JSON.parse(title) as string;
      } catch {
        continue;
      }
      shown.push({ ...name, shown: named === "" ? text.slice(name.start + 1, name.end) : named });
    }
  }
  return shown;
}
