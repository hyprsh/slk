// The cut of a reply's Markdown into blocks (web/blocks.ts): what a block is, that parsing the blocks one by one gives
// what parsing the whole text gives, and that a block which is finished stays as it is while the text grows.
import { expect, test } from "bun:test";
import { parseMarkdown } from "@tanstack/markdown/parser";
import { definitionsOf, splitBlocks as split } from "../web/blocks.ts";

const splitBlocks = (text: string) => split(text).blocks;

const lines = (...text: string[]) => text.join("\n");

/** A reply with every kind of block, and with the places where a cut would be wrong. */
const reply = lines(
  "## Choosing a scene",
  "",
  "I kept the ridgelines fixed and changed only the light, with **bold**, `code` and a [link](https://example.com).",
  "A second line of the same paragraph.",
  "",
  "- one",
  "- two",
  "  - nested",
  "",
  "- three, after a blank line",
  "",
  "  with a second paragraph",
  "",
  "1. first",
  "",
  "2. second",
  "",
  "   ```sh",
  "   echo in an item",
  "",
  "   echo still in it",
  "   ```",
  "",
  "10. tenth",
  "",
  "- ```ts",
  "  let inAnItem;",
  "  ```",
  "",
  "```",
  "after a list that ended in a fence",
  "",
  "and a blank line",
  "```",
  "",
  "```ts scene.ts",
  "export function sceneAt(hour: number) {",
  "",
  '  return "sunset";',
  "}",
  "```",
  "",
  "> a quote",
  "",
  "> that goes on",
  "",
  "| Image | Local time |",
  "| --- | --- |",
  "| morning.webp | 05:00 |",
  "",
  "````md",
  "```",
  "",
  "inside the longer fence",
  "```",
  "````",
  "",
  "~~~",
  "tildes",
  "",
  "~~~",
  "",
  "Setext",
  "======",
  "",
  "---",
  "",
  "The end, with ```three backticks``` in a line.",
  "",
  "2026 was a year.",
);

test("a block is a paragraph, a heading, a whole list, a whole quote, a table or a fence", () => {
  expect(splitBlocks(reply)).toEqual([
    "## Choosing a scene",
    lines(
      "I kept the ridgelines fixed and changed only the light, with **bold**, `code` and a [link](https://example.com).",
      "A second line of the same paragraph.",
    ),
    lines(
      "- one",
      "- two",
      "  - nested",
      "",
      "- three, after a blank line",
      "",
      "  with a second paragraph",
      "",
      "1. first",
      "",
      "2. second",
      "",
      "   ```sh",
      "   echo in an item",
      "",
      "   echo still in it",
      "   ```",
      "",
      "10. tenth",
      "",
      "- ```ts",
      "  let inAnItem;",
      "  ```",
    ),
    lines("```", "after a list that ended in a fence", "", "and a blank line", "```"),
    lines("```ts scene.ts", "export function sceneAt(hour: number) {", "", '  return "sunset";', "}", "```"),
    lines("> a quote", "", "> that goes on"),
    lines("| Image | Local time |", "| --- | --- |", "| morning.webp | 05:00 |"),
    lines("````md", "```", "", "inside the longer fence", "```", "````"),
    lines("~~~", "tildes", "", "~~~"),
    lines("Setext", "======"),
    "---",
    "The end, with ```three backticks``` in a line.",
    "2026 was a year.",
  ]);
});

test("blank lines around the text are no blocks, and a fence that is still open is one block", () => {
  expect(splitBlocks("")).toEqual([]);
  expect(splitBlocks("\n\n  \n")).toEqual([]);
  expect(splitBlocks("\n\nOne\n\n\n\nTwo\n\n")).toEqual(["\n\nOne", "Two"]);
  expect(splitBlocks("Before\r\n\r\n```\r\ncode\r\n\r\nmore\r\n```\r\n\r\nAfter")).toEqual([
    "Before",
    "```\r\ncode\r\n\r\nmore\r\n```",
    "After",
  ]);
  expect(splitBlocks("Text\n\n```js\nlet a;\n\nlet b;\n\n")).toEqual(["Text", "```js\nlet a;\n\nlet b;"]);
});

test("definitions are taken out of the text and given beside its blocks, which are cut as without them", () => {
  const byLabel = lines("See [the notes][notes].", "", "More.", "", '[notes]: <https://example.com/a\\(b> "Notes"');
  expect(split(byLabel.slice(0, 30))).toEqual({ blocks: ["See [the notes][notes].", "More."], definitions: "" });
  expect(split(byLabel)).toEqual({
    blocks: ["See [the notes][notes].", "More."],
    definitions: '[notes]: <https://example.com/a\\(b> "Notes"',
  });
  const footnote = lines("A claim[^1].", "[^1]: The source,", "    on two lines.", "Same paragraph.", "", "More.");
  expect(split(footnote)).toEqual({
    blocks: ["A claim[^1].\nSame paragraph.", "More."],
    definitions: "[^1]: The source,\n    on two lines.",
  });
  // Not what looks like one inside a fence, nor a label without an address.
  expect(split(lines("Text", "", "```", "[label]: not a definition", "```", "", "[empty]: ", "More"))).toEqual({
    blocks: ["Text", "```\n[label]: not a definition\n```", "[empty]: \nMore"],
    definitions: "",
  });
  // While the text is written, a definition on its last line is in neither, until the line ends.
  expect(split("A claim[^1].\n\n[^1]: The sou", true)).toEqual({ blocks: ["A claim[^1]."], definitions: "" });
  expect(split("A claim[^1].\n\n[^1]: The source.\n", true).definitions).toBe("[^1]: The source.");
  expect(split("A claim[^1].\n\n[^1]: The source.").definitions).toBe("[^1]: The source.");
  // A text whose lines end in a carriage return too.
  expect(split("A claim[^a]\r\n\r\n[^a]: The note.\r\n")).toEqual({
    blocks: ["A claim[^a]"],
    definitions: "[^a]: The note.",
  });
});

test("a label that is a name of every object's is a label like any other", () => {
  const { blocks, definitions } = split(
    "[constructor] and a claim[^constructor] and [toString][x].\n\n[x]: https://x.example",
  );
  const { references, footnotes, order } = definitionsOf(definitions);
  const parsed = parseMarkdown(blocks[0]!, {
    references,
    footnotes,
    footnoteOrder: [...order],
    footnoteCounts: Object.create(null),
  });
  expect(JSON.stringify(parsed)).toContain('"href":"https://x.example"');
  expect(JSON.stringify(parsed)).toContain("[constructor]");
});

test("what the definitions define, by their labels as the parser compares them, footnotes in their order", () => {
  expect(
    definitionsOf(
      lines(
        "[^Two]: The second,",
        "    on two lines.",
        "[Notes  Here]: https://example.com/notes 'The notes'",
        "[^1]: The first.",
        "[^two]: Not the first definition of its label.",
        "[notes here]: https://example.com/other",
      ),
    ),
  ).toEqual({
    references: { "notes here": { href: "https://example.com/notes", title: "The notes" } },
    footnotes: {
      two: { label: "Two", content: "The second,\non two lines.", id: "two" },
      "1": { label: "1", content: "The first.", id: "1" },
    },
    order: ["two", "1"],
  });
});

test("the blocks, parsed one by one, are what the whole text is parsed to", () => {
  const options = { frontmatter: false, headingIds: false };
  const whole = parseMarkdown(reply, options).children;
  const cut = splitBlocks(reply).flatMap((block) => parseMarkdown(block, options).children);
  expect(cut).toEqual(whole);
});

test("the blocks, parsed one by one with the definitions, are what the whole text is parsed to, but for the footnotes", () => {
  const text = lines(
    "A claim[^a] and [a link][notes].",
    "",
    "- [Notes] in a list, and a claim[^b].",
    "",
    "[notes]: https://example.com/notes",
    "[^a]: The first source.",
    "[^b]: The second source.",
  );
  const options = { frontmatter: false, headingIds: false };
  // The parser numbers the footnotes as they are referred to; slk as they are defined, the same here.
  const whole = parseMarkdown(lines(text, "", "[^c]: Not referred to."), options).children;
  const { blocks, definitions } = split(text);
  const { references, footnotes, order } = definitionsOf(definitions);
  const cut = blocks.flatMap(
    (block) =>
      parseMarkdown(block, {
        ...options,
        references,
        footnotes,
        footnoteOrder: [...order],
        footnoteCounts: Object.create(null),
      }).children,
  );
  expect(whole.at(-1)!.type).toBe("footnotes");
  // The ids: the parser's are of the label, slk's are the label as compared, which are the same for these.
  expect(cut).toEqual(whole.slice(0, -1));
});

test("while a text grows, every block but the last is the block it was", () => {
  // The text arrives a character at a time: the hardest case, as every line is seen at every length.
  let before: string[] = [];
  for (let length = 1; length <= reply.length; length++) {
    const now = splitBlocks(reply.slice(0, length));
    expect(now.slice(0, Math.max(0, before.length - 1))).toEqual(before.slice(0, -1));
    // No block comes and goes again: the blocks only become more.
    expect(now.length).toBeGreaterThanOrEqual(before.length);
    before = now;
  }
  expect(before).toEqual(splitBlocks(reply));
});
