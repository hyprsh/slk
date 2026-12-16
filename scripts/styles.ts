// The client's style sheet: web/styles.css, compiled by this repository's Tailwind with the utilities that the files of
// web/ use. Not by Bun's bundler, which breaks Tailwind in two ways: `bun-plugin-tailwind` carries an older Tailwind
// of its own, which lacks utilities that shadcn's components use, and Bun's CSS rewrites logical properties into
// selectors that beat the utilities meant to override them. So the sheet is a file of its own, which the page links:
// scripts/build.ts writes it and scripts/dev.ts serves it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";

const web = resolve(import.meta.dir, "../web");

/** The compiled style sheet for web/styles.css. */
export async function styles({ minify }: { minify: boolean }) {
  const sheet = resolve(web, "styles.css");
  const compiler = await compile(readFileSync(sheet, "utf8"), {
    base: web,
    onDependency() {},
    shouldRewriteUrls: true,
  });
  const scanner = new Scanner({ sources: [{ base: web, pattern: "**/*", negated: false }, ...compiler.sources] });
  const css = optimize(compiler.build(scanner.scan()), { file: sheet, minify }).code;
  return { css };
}
