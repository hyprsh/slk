// Syntax colours for code blocks, with @tanstack/highlight: its core is part of the thread's script, and the grammar
// of a language is a script of its own, loaded when the first block in that language is shown.
import { createHighlighter, type HighlightToken, type LanguageDefinition } from "@tanstack/highlight/core";

/** The grammars, by the name the package gives each: the languages a coding agent writes and reads. */
const grammars: Record<string, () => Promise<LanguageDefinition>> = {
  c: () => import("@tanstack/highlight/languages/c").then((module) => module.c),
  cpp: () => import("@tanstack/highlight/languages/cpp").then((module) => module.cpp),
  csharp: () => import("@tanstack/highlight/languages/csharp").then((module) => module.csharp),
  css: () => import("@tanstack/highlight/languages/css").then((module) => module.css),
  diff: () => import("@tanstack/highlight/languages/diff").then((module) => module.diff),
  dockerfile: () => import("@tanstack/highlight/languages/dockerfile").then((module) => module.dockerfile),
  go: () => import("@tanstack/highlight/languages/go").then((module) => module.go),
  graphql: () => import("@tanstack/highlight/languages/graphql").then((module) => module.graphql),
  html: () => import("@tanstack/highlight/languages/html").then((module) => module.html),
  ini: () => import("@tanstack/highlight/languages/ini").then((module) => module.ini),
  java: () => import("@tanstack/highlight/languages/java").then((module) => module.java),
  js: () => import("@tanstack/highlight/languages/js").then((module) => module.js),
  json: () => import("@tanstack/highlight/languages/json").then((module) => module.json),
  jsx: () => import("@tanstack/highlight/languages/jsx").then((module) => module.jsx),
  kotlin: () => import("@tanstack/highlight/languages/kotlin").then((module) => module.kotlin),
  lua: () => import("@tanstack/highlight/languages/lua").then((module) => module.lua),
  makefile: () => import("@tanstack/highlight/languages/makefile").then((module) => module.makefile),
  markdown: () => import("@tanstack/highlight/languages/markdown").then((module) => module.markdown),
  php: () => import("@tanstack/highlight/languages/php").then((module) => module.php),
  python: () => import("@tanstack/highlight/languages/python").then((module) => module.python),
  ruby: () => import("@tanstack/highlight/languages/ruby").then((module) => module.ruby),
  rust: () => import("@tanstack/highlight/languages/rust").then((module) => module.rust),
  scss: () => import("@tanstack/highlight/languages/scss").then((module) => module.scss),
  shell: () => import("@tanstack/highlight/languages/shell").then((module) => module.shell),
  sql: () => import("@tanstack/highlight/languages/sql").then((module) => module.sql),
  swift: () => import("@tanstack/highlight/languages/swift").then((module) => module.swift),
  toml: () => import("@tanstack/highlight/languages/toml").then((module) => module.toml),
  ts: () => import("@tanstack/highlight/languages/ts").then((module) => module.ts),
  tsx: () => import("@tanstack/highlight/languages/tsx").then((module) => module.tsx),
  yaml: () => import("@tanstack/highlight/languages/yaml").then((module) => module.yaml),
};

/** The other names of a grammar: what a fence calls the language, and how a file of it ends. */
const names: Record<string, string> = {
  h: "c",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  "c#": "csharp",
  cs: "csharp",
  patch: "diff",
  docker: "dockerfile",
  golang: "go",
  gql: "graphql",
  htm: "html",
  xml: "html",
  svg: "html",
  cfg: "ini",
  javascript: "js",
  mjs: "js",
  cjs: "js",
  jsonc: "json",
  json5: "json",
  jsonl: "json",
  kt: "kotlin",
  make: "makefile",
  mk: "makefile",
  md: "markdown",
  py: "python",
  rb: "ruby",
  rs: "rust",
  bash: "shell",
  sh: "shell",
  zsh: "shell",
  console: "shell",
  typescript: "ts",
  mts: "ts",
  cts: "ts",
  yml: "yaml",
};

/** The grammar for a language as a fence names it, or for a file by its ending or its name, if there is one. */
function grammarOf(name: string): string | undefined {
  const lower = name.toLowerCase();
  const grammar = Object.hasOwn(names, lower) ? names[lower]! : lower;
  return Object.hasOwn(grammars, grammar) ? grammar : undefined;
}

/**
 * What a code fence says after its backticks: the name of the code's file, the language as it is written there, and
 * the grammar to colour the code with.
 */
export type Fence = { file: string | undefined; language: string; grammar: string | undefined };

/** Whether a word of a fence is a file's name: it has an ending or a folder, and is nothing else a fence sets. */
const isFile = (word: string) => /^[\w@~+-]*[./][\w@.~/+-]*$/.test(word) && /\w/.test(word);

/**
 * Reads a fence's first line, as the Markdown parser hands it on: `lang` is its first word, which the parser ends at a
 * colon or a slash, and `meta` the rest. A file is named as `title="scene.ts"` or `file=scene.ts`, as the second word
 * (`ts scene.ts`), after a colon (`ts:scene.ts`), or in place of the language (`src/scene.ts`), and then its ending
 * tells the language.
 */
export function readFence(lang = "", meta = ""): Fence {
  // The first word as it was written.
  if (/^[:/]/.test(meta)) {
    const cut = /^\S+/.exec(meta)![0];
    lang += cut;
    meta = meta.slice(cut.length);
  }
  const colon = lang.indexOf(":");
  const first = colon < 0 ? lang : lang.slice(0, colon);
  const named = /(?:^|\s)(?:title|file|filename)=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(meta);
  const second = meta.trim().split(/\s+/)[0]!;
  const file =
    named?.[1] ??
    named?.[2] ??
    named?.[3] ??
    (colon < 0 ? [second, first].find(isFile) : lang.slice(colon + 1)) ??
    undefined;
  const language = first === file || first === "plaintext" ? "" : first;
  const grammar =
    grammarOf(language) ??
    (file === undefined
      ? undefined
      : (grammarOf(file.slice(file.lastIndexOf(".") + 1)) ?? grammarOf(file.slice(file.lastIndexOf("/") + 1))));
  return { file: file || undefined, language, grammar };
}

/** The grammars that are loaded or asked for, by name, and the highlighter that has the loaded ones. */
const loaded: LanguageDefinition[] = [];
const asked = new Set<string>();
let highlighter = createHighlighter({ languages: loaded });
const listeners = new Set<() => void>();

/** Which grammars are loaded, as React's `useSyncExternalStore` takes it: `has` changes when one arrives. */
export const loadedGrammars = {
  has: (grammar: string) => loaded.some((language) => language.name === grammar),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** Asks for a grammar, unless it is there or on its way. */
  load(grammar: string) {
    if (asked.has(grammar)) return;
    asked.add(grammar);
    grammars[grammar]!().then(
      (language) => {
        loaded.push(language);
        highlighter = createHighlighter({ languages: loaded });
        for (const listener of [...listeners]) listener();
      },
      // Asked for again by the next block in the language. Until then its code is shown without colours.
      () => void asked.delete(grammar),
    );
  },
};

/** `code` as pieces with the kind of each, by a grammar that is loaded. */
export const colour = (code: string, grammar: string): HighlightToken[] =>
  highlighter.tokenize(code, { lang: grammar }).tokens;
