// A reply's Markdown, cut into its top-level blocks: paragraphs, headings, lists, quotes, tables and fenced code. While
// a reply streams, only its last block changes, so every block before it is parsed once and never again.
// Without the DOM and without React.

const listItem = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const quote = /^ {0,3}>/;
/** A line that defines a footnote, `[^1]: …`, and one that defines the address of a link by a label, `[label]: …`. */
const footnote = /^ {0,3}\[\^([^\]\n]+)\]:[ \t]*(.*)$/;
const reference = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(\S.*)$/;
/** The address of such a link, and its title, as the parser reads them (@tanstack/markdown's `parseDestination`). */
const destination = /^(?:<([^<>\n]*)>|([^<>\s]*?))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?$/;
/** A further line of a footnote: indented by four spaces or a tab. */
const further = /^(?: {4}|\t)/;

/**
 * The fence that `line` opens or closes: three or more backticks or tildes, however far the line is indented, and
 * also after the marker of a list's item or of a quote (`- \`\`\`ts`). A line with backticks after them is text.
 */
function fenceOf(line: string): { run: string; alone: boolean } | undefined {
  const fence = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]?)*(`{3,}|~{3,})([^]*)$/.exec(line);
  if (!fence || (fence[1]![0] === "`" && fence[2]!.includes("`"))) return;
  return { run: fence[1]!, alone: fence[2]!.trim() === "" };
}

/**
 * The blocks of `text`, in order and without the blank lines between them. A block ends at a blank line that is
 * followed by a line which starts a new one: one that is not indented, not a further item of the same list and not a
 * further line of the same quote, and that is outside a code fence. So the blocks of a text that grew at its end are
 * the same ones as before, but for the last.
 *
 * A link by a label (`[text][label]`) and a footnote refer to a definition elsewhere in the text. The definitions are
 * taken out of the text, as the parser takes them out before it reads the blocks, and returned beside the blocks, which
 * are each parsed with them (web/markdown.tsx). While the text is `writing`, a definition on its last line is still
 * being written: it is in neither until its line ends, so that the blocks that refer to it are not parsed again at
 * every character.
 */
export function splitBlocks(text: string, writing = false): { blocks: string[]; definitions: string } {
  const { content, definitions } = lift(text, writing);
  return { blocks: cut(content), definitions };
}

/** The text without its definitions, and the lines of its definitions. Outside code fences only, as the parser. */
function lift(text: string, writing: boolean) {
  if (!text.includes("]:")) return { content: text, definitions: "" };
  const lines = text.split("\n");
  const kept: string[] = [];
  const defined: string[] = [];
  let open = "";
  /** Whether the line before was of a footnote, which a further indented line goes on with. */
  let note = false;
  lines.forEach((line, index) => {
    const fence = fenceOf(line);
    // A line's own text, without the carriage return of a text that ends its lines with one.
    const bare = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (open) {
      if (fence?.alone && fence.run[0] === open[0] && fence.run.length >= open.length) open = "";
      kept.push(line);
      return;
    }
    const isNote = footnote.test(bare) || (note && further.test(bare));
    const link = isNote ? null : reference.exec(bare);
    note = isNote;
    if (isNote || (link && destination.test(link[2]!.trimEnd()))) {
      if (!writing || index < lines.length - 1) defined.push(bare);
      return;
    }
    if (fence) open = fence.run;
    kept.push(line);
  });
  return { content: kept.join("\n"), definitions: defined.join("\n") };
}

/** A footnote's definition, as the parser keeps it. */
type Note = { label: string; content: string; id: string };
/**
 * What the definitions define, by their labels as the parser compares them, for the parser's options: the address of
 * each link, and each footnote with its number, which is its place among the footnotes, in the order they are defined.
 * The first definition of a label holds. Without a prototype, as the parser's: a label can be `constructor`.
 */
export function definitionsOf(definitions: string) {
  const references: Record<string, { href: string; title?: string }> = Object.create(null);
  const footnotes: Record<string, Note> = Object.create(null);
  const order: string[] = [];
  const key = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();
  let last: Note | undefined;
  for (const line of definitions.split("\n")) {
    const note = footnote.exec(line);
    const link = note ? null : reference.exec(line);
    const address = link && destination.exec(link[2]!.trimEnd());
    if (note) {
      const label = key(note[1]!);
      last = { label: note[1]!, content: note[2]!, id: label };
      if (!(label in footnotes)) {
        footnotes[label] = last;
        order.push(label);
      }
    } else if (address) {
      last = undefined;
      references[key(link![1]!)] ??= {
        href: (address[1] ?? address[2]!).replace(/\\([!-/:-@[-`{-~])/g, "$1"),
        ...((address[3] ?? address[4] ?? address[5]) && { title: address[3] ?? address[4] ?? address[5] }),
      };
    } else if (last) last.content += `\n${line.replace(further, "")}`;
  }
  return { references, footnotes, order };
}

/** The blocks of a text without definitions. */
function cut(text: string): string[] {
  const blocks: string[] = [];
  /** Where the block that is being read starts. */
  let start = 0;
  /** The fence that is open. */
  let open = "";
  /** Of the block so far: whether it has a line that is not blank, and whether a blank line is its last one. */
  let content = false;
  let blank = false;
  /** What its last line that is not blank was, outside a fence: an item of a list, indented, a line of a quote. */
  let list = false;
  let indented = false;
  let quoted = false;
  for (let at = 0; at < text.length;) {
    const newline = text.indexOf("\n", at);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(at, end);
    if (open) {
      // A fence ends at a line of at least as many of its characters, and nothing else.
      const closing = fenceOf(line);
      if (closing?.alone && closing.run[0] === open[0] && closing.run.length >= open.length) open = "";
    } else if (line.trim() === "") {
      blank = content;
    } else {
      const isIndented = /^[ \t]/.test(line);
      // The digits of a line that is still being written may be the number of a list's next item. Taken as one, so
      // that the list above is not a finished block now and an open one again when the full stop arrives.
      const isItem = listItem.test(line) || (newline < 0 && /^ {0,3}\d{1,9}$/.test(line));
      const isQuote = quote.test(line);
      if (blank && !isIndented && !(isItem && (list || indented)) && !(isQuote && quoted)) {
        blocks.push(text.slice(start, at).trimEnd());
        start = at;
        list = false;
      }
      content = true;
      blank = false;
      const opening = fenceOf(line)?.run;
      if (opening) {
        open = opening;
        // A fence that is not indented ends a list. One inside an item belongs to it.
        if (!isIndented) list = false;
      } else if (isItem) list = true;
      indented = isIndented && !opening;
      quoted = isQuote && !opening;
    }
    at = end + 1;
  }
  // The last block without the blank lines after it, so that it is the same text once the next block begins.
  if (content) blocks.push(text.slice(start).trimEnd());
  return blocks;
}
