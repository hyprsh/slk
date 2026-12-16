// What a code fence names (web/highlight.ts): the file, the language, and the grammar that colours it.
import { expect, test } from "bun:test";
import { parseMarkdown } from "@tanstack/markdown/parser";
import { colour, loadedGrammars, readFence } from "../web/highlight.ts";

test("a fence names its file in the ways models write it, and the grammar follows the language or the file", () => {
  // As the page reads it: from what the Markdown parser makes of the fence.
  const read = (info: string) => {
    const code = parseMarkdown(`\`\`\`${info}\nlet a;\n\`\`\``).children[0] as { lang?: string; meta?: string };
    return readFence(code.lang, code.meta);
  };
  expect(read("ts")).toEqual({ file: undefined, language: "ts", grammar: "ts" });
  expect(read("TypeScript")).toEqual({ file: undefined, language: "TypeScript", grammar: "ts" });
  expect(read("ts scene.ts")).toEqual({ file: "scene.ts", language: "ts", grammar: "ts" });
  expect(read('ts title="src/scene one.ts"')).toEqual({ file: "src/scene one.ts", language: "ts", grammar: "ts" });
  expect(read("python file=tools/run.py {1,3}")).toEqual({
    file: "tools/run.py",
    language: "python",
    grammar: "python",
  });
  expect(read("js:web/app.js")).toEqual({ file: "web/app.js", language: "js", grammar: "js" });
  expect(read("scene.ts")).toEqual({ file: "scene.ts", language: "", grammar: "ts" });
  expect(read("./web/app.tsx")).toEqual({ file: "./web/app.tsx", language: "", grammar: "tsx" });
  expect(read("~/notes.md")).toEqual({ file: "~/notes.md", language: "", grammar: "markdown" });
  expect(read("src/Dockerfile")).toEqual({ file: "src/Dockerfile", language: "", grammar: "dockerfile" });
  expect(read("sh {1,3}")).toEqual({ file: undefined, language: "sh", grammar: "shell" });
  // A language without a grammar keeps its name, and no language is none.
  expect(read("elixir")).toEqual({ file: undefined, language: "elixir", grammar: undefined });
  expect(read("notes.txt")).toEqual({ file: "notes.txt", language: "", grammar: undefined });
  expect(readFence()).toEqual({ file: undefined, language: "", grammar: undefined });
  expect(readFence("plaintext")).toEqual({ file: undefined, language: "", grammar: undefined });
  // Not a name of this table, though every object has it.
  expect(read("constructor")).toEqual({ file: undefined, language: "constructor", grammar: undefined });
});

test("a grammar is loaded when it is asked for, and colours code from then on", async () => {
  const code = 'export function sceneAt(hour: number) {\n  return "sunset"; // always\n}';
  expect(loadedGrammars.has("ts")).toBe(false);
  const arrived = new Promise<void>((arrived) => loadedGrammars.subscribe(arrived));
  loadedGrammars.load("ts");
  loadedGrammars.load("ts");
  await arrived;
  expect(loadedGrammars.has("ts")).toBe(true);
  expect(loadedGrammars.has("python")).toBe(false);
  const colours = colour(code, "ts");
  expect(colours.map((token) => token.value).join("")).toBe(code);
  expect(colours.filter((token) => token.className).map((token) => [token.className, token.value])).toEqual([
    ["keyword", "export"],
    ["keyword", "function"],
    ["function", "sceneAt"],
    ["type", "number"],
    ["keyword", "return"],
    ["string", '"sunset"'],
    ["comment", "// always"],
  ]);
});
