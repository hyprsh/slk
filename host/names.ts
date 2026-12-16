// Shared prompt reference parser used by both the host (host/references.ts) and the client (web/names.ts) so the two
// can never disagree on commands, @file mentions, or @thread:<id> references. Imports nothing.

/**
 * A name in a prompt, where it was typed: `/name` as the first word, `@path` or `@"a path"` after a space or at the
 * start, and `@thread:<id>`, whose `name` is the id.
 */
export type Name = { kind: "command" | "file" | "thread"; name: string; start: number; end: number };

/** Punctuation stripped when a plain `@file` mention ends a sentence or clause (e.g. "look at @a.ts."). */
export const trailingPunctuation = /[.,;:!?)\]}'"]+$/;

/** The files and threads of a prompt that the host expands, at most. The rest stay text. */
const mostReferences = 20;

/** Extracts every command, file, and thread mention in `text` with exact character spans. */
export function namesOf(text: string): Name[] {
  const names: Name[] = [];
  const first = /^\s*\/([A-Za-z0-9][\w.-]{0,63})(?=\s|$)/.exec(text);
  if (first) {
    names.push({
      kind: "command",
      name: first[1]!,
      start: first[0].length - first[1]!.length - 1,
      end: first[0].length,
    });
  }
  for (const found of text.matchAll(/(?<=^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g)) {
    const named = found[1] ?? found[2]!;
    const thread = /^thread:(\d{1,15})$/.exec(named)?.[1];
    names.push({
      kind: thread === undefined ? "file" : "thread",
      name: thread ?? named,
      start: found.index,
      end: found.index + found[0].length,
    });
  }
  return names;
}

/**
 * What a prompt names, as the host expands it: an optional leading `/command` with the remaining text, plus unique
 * file paths and thread ids in order up to `mostReferences` total.
 */
export function referencesOf(prompt: string): {
  command: { name: string; rest: string } | undefined;
  paths: string[];
  threads: string[];
} {
  let command: { name: string; rest: string } | undefined;
  const paths: string[] = [];
  const threads: string[] = [];
  for (const item of namesOf(prompt)) {
    if (item.kind === "command") {
      command = { name: item.name, rest: prompt.slice(item.end).trim() };
      continue;
    }
    if (paths.length + threads.length >= mostReferences) break;
    if (item.kind === "thread") {
      if (!threads.includes(item.name)) threads.push(item.name);
    } else if (!paths.includes(item.name)) {
      paths.push(item.name);
    }
  }
  return { command, paths, threads };
}
