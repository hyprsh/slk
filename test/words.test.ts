// What a prompt names, as the client reads it (web/names.ts): the same rules as the host's (host/references.ts),
// and for a prompt that was sent, which of its names led to something, by what the model got.
import { expect, test } from "bun:test";
import { referencesOf } from "../host/references.ts";
import { namesOf, sentNames } from "../web/names.ts";

const texts = [
  "/review the parser @a.ts and @src/b.ts",
  '  /fix-it.now @"a path/with spaces.md" then @thread:12',
  "mail me@example.com about @a.ts. Then @thread:x and @thread:123456789012345",
  "no /review here @",
  "/usr/bin/env is a path",
  '@"unclosed and @b.ts',
  "line one\n@c.ts\t@d.ts",
];

test("names what the host names, where it names it", () => {
  for (const text of texts) {
    const names = namesOf(text);
    const host = referencesOf(text);
    expect(names.find((name) => name.kind === "command")?.name).toBe(host.command?.name);
    // The host takes each file and thread once; the client colours every place one is named.
    const files = [...new Set(names.filter((name) => name.kind === "file").map((name) => name.name))];
    const threads = [...new Set(names.filter((name) => name.kind === "thread").map((name) => name.name))];
    expect(files).toEqual(host.paths);
    expect(threads).toEqual(host.threads);
    // Each name is where it was typed, with its `/` or `@`.
    for (const name of names) expect(text.slice(name.start, name.end)).toMatch(/^[/@]/);
  }
  expect(namesOf('  /fix-it.now @"a path/with spaces.md" then @thread:12')).toEqual([
    { kind: "command", name: "fix-it.now", start: 2, end: 13 },
    { kind: "file", name: "a path/with spaces.md", start: 14, end: 38 },
    { kind: "thread", name: "12", start: 44, end: 54 },
  ]);
});

test("a sent prompt shows the names that led to something, as what the model got tells", () => {
  const file = (path: string, text = "A.") => `<file path=${JSON.stringify(path)}>\n${text}\n</file>`;
  // A command: the model got its file in place of the first word.
  const command = "/review the parser @a.ts and @gone.ts";
  expect(sentNames(command, `Review it.\n\nthe parser @a.ts and @gone.ts\n\n${file("a.ts")}`)).toEqual([
    { kind: "command", name: "review", start: 0, end: 7, shown: "Review" },
    { kind: "file", name: "a.ts", start: 19, end: 24, shown: "a.ts" },
  ]);
  // A skill: its instructions.
  expect(sentNames("/tidy", '<skill name="tidy" folder="/x">\nTidy.\n</skill>')).toEqual([
    { kind: "skill", name: "tidy", start: 0, end: 5, shown: "Tidy" },
  ]);
  // Neither: the first word is text, and the prompt is there as it was typed, then what it names.
  const plain = '/nothing @"my notes.md". Look at @b.ts, then @thread:7';
  const got = `${plain}\n\n${file("my notes.md")}\n\n${file("b.ts")}\n\n<thread id="7" title=${JSON.stringify('The "old" one')}>\nIts prompts:\n- Hi\n</thread>`;
  expect(sentNames(plain, got)).toEqual([
    { kind: "file", name: "my notes.md", start: 9, end: 23, shown: "my notes.md" },
    // Tried without the punctuation at its end, as the host tries it: the comma stays text.
    { kind: "file", name: "b.ts", start: 33, end: 38, shown: "b.ts" },
    { kind: "thread", name: "7", start: 45, end: 54, shown: 'The "old" one' },
  ]);
  // A thread's line in a file's text whose title is no JSON is no thread.
  expect(
    sentNames("@a.ts @thread:8", `@a.ts @thread:8\n\n${file("a.ts", '\n\n<thread id="8" title="bad\\q">')}`),
  ).toEqual([{ kind: "file", name: "a.ts", start: 0, end: 5, shown: "a.ts" }]);
});
