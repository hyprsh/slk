// The size of the client's scripts, as the host sends them to a browser: compressed with brotli. And the executable's.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";

const root = join(import.meta.dir, "..");
const web = join(root, "dist/web");

/** The budget for the JavaScript that the first paint needs (docs/architecture.md, Budgets). */
const firstPaint = 100_000;
/** A little above the size of web/sync.ts as it is: raise it with the file, by what the file grew. */
const sync = 6000;
/**
 * A little above what the thread's document and the composer need as they are: the document's own script, with the
 * Markdown parser, the highlighter's core and the lines of tool calls, Base UI's popups, which it shares with the
 * menus, and the composer's script. Raise it with what the two gain. The card of a question is not in it: it is a
 * script of its own, loaded with the first question a thread shows. Nor are the card of a failure and the line of a
 * retry, loaded with the first one a thread shows.
 */
// The gate stays at least 1,000 bytes above what the two need: brotli's size of the same
// scripts moves by up to about 200 bytes when the minifier renames what they import from the first-paint script, so a
// gate closer than that trips on a change elsewhere (#23). A change that leaves less raises it by what its code added.
// Raised from 60,000 by the 315 bytes #18's references added, and by the 550 bytes #17's changes added: a reply's
// files and their marks, and the card's loader. And by the 647 bytes #19's attachments added: the composer's
// picker, paste, drop and sending with files, a picture of the folder in a reply, and the loader of a prompt's files.
// And by the 2,001 bytes #20's rich content added: the definitions given to every block, the walk that finds
// paths, threads and entities, a reply's ticks, and the loaders of its five scripts.
// And to 64,800: the 1,000 bytes above had been used up, and #56's keys of lost prompts added 250.
// And by the 983 bytes #40's worktrees and #44's issues added: where a thread works and its start, which goes on
// while its composer is gone, the branch in the header, and the Markdown as a script that an issue's page shares.
const afterFirstPaint = 65_800;
/** The budget of the executable, in bytes (docs/architecture.md, Budgets: 80 MB, decimal). */
const binary = 80_000_000;

/** The scripts that `path` needs to run: itself, and the ones it imports, and those import. Not what it loads later, with `import()`. */
function withImports(path: string, scripts = new Set<string>()): Set<string> {
  if (scripts.has(path)) return scripts;
  scripts.add(path);
  const code = readFileSync(join(web, path), "utf8");
  // `import … from "/assets/…js"` and `import "/assets/…js"`, as the bundler writes them, and not `import("…")`.
  for (const [, imported] of code.matchAll(/(?:\bfrom|\bimport)\s*"(\/assets\/[^"]+\.js)"/g))
    withImports(imported!, scripts);
  return scripts;
}

const page = readFileSync(join(web, "index.html"), "utf8");
/**
 * The scripts that the page runs before it can paint: the ones its HTML names as scripts, with what they import. The
 * build puts what a script loads later into files of its own. Some of them the page names too, to be fetched early
 * (`modulepreload`): they are not run, and so do not hold up the paint, until the client asks for them.
 */
const firstPaintScripts = new Set<string>();
for (const [, path] of page.matchAll(/<script[^>]* src="(\/[^"]+\.js)"/g)) withImports(path!, firstPaintScripts);
const fetchedEarly = [...page.matchAll(/<link rel="modulepreload"[^>]* href="(\/[^"]+\.js)"/g)].map(
  ([, path]) => path!,
);
/** The one script of the build with this name, as the page names it. */
function script(name: string): string {
  const found = [...new Bun.Glob(`assets/${name}-*.js`).scanSync(web)];
  expect(found.length).toBe(1);
  return `/${found[0]}`;
}
/** How many bytes the host sends for the scripts: the build made the copies. A script under 1 KB is sent as it is. */
const sent = (scripts: Iterable<string>) =>
  [...scripts].reduce((sum, path) => {
    const file = join(web, path);
    return sum + readFileSync(existsSync(`${file}.br`) ? `${file}.br` : file).length;
  }, 0);

test(`the first paint needs at most ${firstPaint} bytes of JavaScript`, () => {
  expect(firstPaintScripts.size).toBeGreaterThan(0);
  expect(sent(firstPaintScripts)).toBeLessThanOrEqual(firstPaint);
  // The menus, the thread's document with the Markdown parser, the composer and the highlighter are not needed for
  // it, and are not in it.
  for (const name of [
    "menu",
    "thread",
    "composer",
    "question",
    "failure",
    "change",
    "changes",
    "attach",
    "settings",
    "issue",
    "kept",
    "references",
    "completion",
    "table",
    "gallery",
    "cite",
    "ticks",
    "mentions",
    "ts",
  ])
    expect(firstPaintScripts).not.toContain(script(name));
});

test(`the thread's document and the composer need at most ${afterFirstPaint} bytes of JavaScript after the first paint, which the page has fetched by then`, () => {
  const composer = withImports(script("composer")).difference(firstPaintScripts);
  // The composer is its own script and little else: no editor, and the list of models comes with the menus.
  expect(sent(composer)).toBeGreaterThan(2000);
  // Raised from 7,000 by the 442 bytes #40's worktrees added: where a thread works, and a start that goes on while
  // its composer is gone.
  expect(sent(composer)).toBeLessThanOrEqual(7450);
  const scripts = withImports(script("thread")).difference(firstPaintScripts).union(composer);
  expect(sent(scripts)).toBeGreaterThan(10_000);
  expect(sent(scripts)).toBeLessThanOrEqual(afterFirstPaint);
  expect(new Set(fetchedEarly)).toEqual(scripts);
  // The card of a question is loaded when a thread shows one, and is small.
  const question = withImports(script("question")).difference(scripts).difference(firstPaintScripts);
  expect(question).toEqual(new Set([script("question")]));
  expect(sent(question)).toBeLessThanOrEqual(2000);
  // So are the card of a failure and the line of a retry.
  const failure = withImports(script("failure")).difference(scripts).difference(firstPaintScripts);
  expect(failure).toEqual(new Set([script("failure")]));
  expect(sent(failure)).toBeLessThanOrEqual(3000);
  // So is what a write or an edit outside the project's folder would change, on its permission's card.
  const change = withImports(script("change")).difference(scripts).difference(firstPaintScripts);
  expect(change).toEqual(new Set([script("change")]));
  expect(sent(change)).toBeLessThanOrEqual(1500);
  // So is the card of what a reply changed, with the side panel's Changes tab, which is loaded with the first card or
  // when the panel is first opened. It is given the diff and draws its own icons, so that it
  // needs nothing beside it.
  const changes = withImports(script("changes")).difference(scripts).difference(firstPaintScripts);
  expect(changes).toEqual(new Set([script("changes")]));
  expect(sent(changes)).toBeLessThanOrEqual(5000);
  // What a prompt is sent with: the files of a draft, the picker's results and a picture opened large, and the
  // pictures under a sent prompt, loaded with the first file or the first prompt that has some.
  // It draws its own icons, so that it needs nothing beside it.
  // It shares the lightbox with a reply's gallery: 4,000 with it.
  const attach = withImports(script("attach")).difference(scripts).difference(firstPaintScripts);
  expect(attach.size).toBeLessThanOrEqual(2);
  expect(sent(attach)).toBeLessThanOrEqual(4000);
  // What a reply's rich content needs is loaded with the first that has it, each a small script that needs nothing
  // the thread has not: a sortable table, footnote chips, boxes that can be ticked, and a
  // gallery, with the lightbox, and a reply's references.
  for (const [name, most] of [
    ["table", 1200],
    ["cite", 1200],
    ["ticks", 1000],
    ["mentions", 1000],
  ] as const) {
    const rich = withImports(script(name)).difference(scripts).difference(firstPaintScripts);
    expect(rich).toEqual(new Set([script(name)]));
    expect(sent(rich)).toBeLessThanOrEqual(most);
  }
  const gallery = withImports(script("gallery")).difference(scripts).difference(firstPaintScripts);
  expect(gallery.size).toBe(2);
  expect(sent(gallery)).toBeLessThanOrEqual(2400);
  // The references of a sent prompt are drawn by a script that a prompt which names something loads, and the
  // composer's completion and colours by one that the first `/` or `@` loads, with the first.
  const references = withImports(script("references")).difference(scripts).difference(firstPaintScripts);
  expect(sent(references)).toBeLessThanOrEqual(2000);
  const completion = withImports(script("completion")).difference(scripts).difference(firstPaintScripts);
  expect(sent(completion)).toBeLessThanOrEqual(7000);
  // Settings are loaded when they are first opened, and are none of the above: what else they need, the menus have.
  const settings = withImports(script("settings"))
    .difference(scripts)
    .difference(firstPaintScripts)
    .difference(withImports(script("menu")));
  expect(settings).toEqual(new Set([script("settings")]));
  expect(sent(settings)).toBeLessThanOrEqual(8000);
  // So is an issue's page, with the first issue that is opened.
  const issue = withImports(script("issue"))
    .difference(scripts)
    .difference(firstPaintScripts)
    .difference(withImports(script("menu")));
  expect(issue).toEqual(new Set([script("issue")]));
  expect(sent(issue)).toBeLessThanOrEqual(3500);
  // What the device keeps of the host's state is loaded after the first paint, and is small.
  const kept = withImports(script("kept")).difference(firstPaintScripts);
  expect(kept).toEqual(new Set([script("kept")]));
  expect(sent(kept)).toBeLessThanOrEqual(1500);
  // A grammar is loaded with the first code in its language, and is small: the highlighter's core is the thread's.
  const grammar = withImports(script("ts")).difference(scripts).difference(firstPaintScripts);
  expect(sent(grammar)).toBeGreaterThan(500);
  expect(sent(grammar)).toBeLessThanOrEqual(4000);
});

test(`dist/slk is at most ${binary} bytes`, () => {
  expect(statSync(join(root, "dist/slk")).size).toBeLessThanOrEqual(binary);
});

// web/sync.ts takes three exports of pi-durable and chord, which are 3 KB when the bundler leaves out the rest of the
// two packages, and 88 KB when it does not: pi-durable exports them from its root only, beside
// its whole engine.
test(`the client's side of the transport is at most ${sync} bytes`, async () => {
  const built = await Bun.build({ entrypoints: [join(root, "web/sync.ts")], target: "browser", minify: true });
  const size = brotliCompressSync(await built.outputs[0]!.arrayBuffer()).length;
  expect(size).toBeGreaterThan(1000);
  expect(size).toBeLessThanOrEqual(sync);
});
