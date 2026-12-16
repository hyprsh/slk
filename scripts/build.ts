// `bun run build` builds the client into dist/web and compresses it, then compiles the host with the client embedded
// into two executables: dist/slk, compiled ahead of time with the release flags, and
// dist/slk-noaot, the fallback that runs the same code without the ahead-of-time compiler.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { styles } from "./styles.ts";

// The paths below are from the repository's root. dist/slk keeps them, and host/main.ts finds the client by them.
process.chdir(resolve(import.meta.dir, ".."));
rmSync("dist", { recursive: true, force: true });

// The page and its scripts, with the React Compiler. The page names its files by absolute paths, because the host also
// answers the client's routes with it. Everything but the page goes to assets/ under a name with a hash of its content,
// which the host lets a browser keep for good; what the first paint does not need is in chunks of its own.
await Bun.build({
  entrypoints: ["web/index.html"],
  outdir: "dist/web",
  minify: true,
  publicPath: "/",
  splitting: true,
  reactCompiler: true,
  naming: { entry: "[dir]/[name].[ext]", chunk: "assets/[name]-[hash].[ext]", asset: "assets/[name]-[hash].[ext]" },
  define: { "process.env.NODE_ENV": '"production"' },
});

// The service worker (web/sw.ts), at /sw.js: a page can register a worker for the paths under the worker's own, so it
// is at the root, under a name without a hash, which the host has a browser ask for again every time.
await Bun.build({ entrypoints: ["web/sw.ts"], outdir: "dist/web", minify: true, naming: "sw.js" });

// The style sheet, which Bun does not bundle (scripts/styles.ts). System fonts require no bundled font files.
const { css } = await styles({ minify: true });
const sheet = `assets/styles-${Bun.hash(css).toString(36).padStart(8, "0").slice(0, 8)}.css`;
writeFileSync(`dist/web/${sheet}`, css);
// The scripts of the thread and of the composer (web/thread.tsx, web/composer.tsx) and the scripts they import are not
// needed for the first paint, and are needed right after it. The page names them, so the browser fetches them beside
// the page's own script and has them when the client asks: they do not wait for the client to run first. They are run
// only when it asks.
const after = ["thread", "composer"].map((name) => {
  const [script, ...others] = [...new Bun.Glob(`assets/${name}-*.js`).scanSync("dist/web")];
  if (!script || others.length > 0) throw new Error(`the build has not exactly one script of the ${name}`);
  return script;
});
const entry = /<script type="module"[^>]* src="\/([^"]+)"/.exec(readFileSync("dist/web/index.html", "utf8"))?.[1];
if (!entry) throw new Error("dist/web/index.html names no script");
const later = new Set<string>();
const add = (path: string) => {
  if (path === entry || later.has(path)) return;
  later.add(path);
  // `import … from "/assets/…js"` and `import "/assets/…js"`, as the bundler writes them, and not `import("…")`.
  const code = readFileSync(`dist/web/${path}`, "utf8");
  for (const [, imported] of code.matchAll(/(?:\bfrom|\bimport)\s*"\/(assets\/[^"]+\.js)"/g)) add(imported!);
};
for (const script of after) add(script);
// The app's icons and its manifest, at the root under fixed names, where browsers look for them. The icons are
// web/logo.svg in the ink of the light appearance on its paper, drawn by macOS's own
// `sips`, which renders SVG: no image library. The logo's 36 units take 52 of the icon, so that its farthest point is
// 0.34 of the icon from the centre, inside the circle of 0.4 that a maskable icon keeps: one picture serves both.
const light = /:root \{[^}]*--bg: (#\w+);[^}]*--fg: (#\w+);/.exec(readFileSync("web/styles.css", "utf8"));
const dark = /\.dark \{[^}]*--fg: (#\w+);/.exec(readFileSync("web/styles.css", "utf8"));
if (!light || !dark) throw new Error("web/styles.css has no --bg and --fg of the light and dark appearance");
const [, paper, ink] = light;
const logo = readFileSync("web/logo.svg", "utf8").trim();
const drawing = /^<svg[^>]*>([\s\S]*)<\/svg>$/.exec(logo)?.[1];
if (!drawing) throw new Error("the logo is not an SVG");
writeFileSync(
  "dist/icon.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 52"><rect width="52" height="52" fill="${paper}"/>` +
    `<g transform="translate(8 8)" fill="${ink}">${drawing}</g></svg>`,
);
function icon(size: number, name: string) {
  const { exitCode, stderr } = Bun.spawnSync(
    ["sips", "-s", "format", "png", "-z", `${size}`, `${size}`, "dist/icon.svg", "--out", `dist/web/${name}`],
    { stdout: "ignore" },
  );
  if (exitCode !== 0) throw new Error(`sips could not draw ${name}: ${stderr.toString()}`);
}
// The manifest's are the sizes Chrome asks for.
icon(192, "icon-192.png");
icon(512, "icon-512.png");
// /favicon.ico, which browsers ask for by themselves: the 32 px picture in an ICO file that holds a PNG.
icon(32, "favicon.png");
const favicon = readFileSync("dist/web/favicon.png");
const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2); // an icon
ico.writeUInt16LE(1, 4); // one picture
ico.set([32, 32], 6); // its width and height
ico.writeUInt16LE(1, 10); // one plane
ico.writeUInt16LE(32, 12); // 32 bits a pixel
ico.writeUInt32LE(favicon.length, 14);
ico.writeUInt32LE(ico.length, 18); // where the picture begins
writeFileSync("dist/web/favicon.ico", Buffer.concat([ico, favicon]));
rmSync("dist/web/favicon.png");
rmSync("dist/icon.svg");
// A browser tab's icon: the logo alone, in the ink of the appearance the system has.
writeFileSync(
  "dist/web/favicon.svg",
  logo.replace(
    /^<svg[^>]*>/,
    (open) => `${open}<style>svg{color:${ink}}@media(prefers-color-scheme:dark){svg{color:${dark[1]}}}</style>`,
  ),
);
// The manifest has one set of colours, and has them of the light appearance: the page's `theme-color` follows the
// appearance that is shown (web/index.html, web/appearance.ts).
writeFileSync(
  "dist/web/manifest.webmanifest",
  JSON.stringify({
    id: "/",
    name: "slk",
    short_name: "slk",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: paper,
    theme_color: paper,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }),
);

const links =
  '<link rel="manifest" href="/manifest.webmanifest" />' +
  '<link rel="icon" href="/favicon.ico" sizes="32x32" />' +
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />' +
  `<link rel="stylesheet" href="/${sheet}" />` +
  [...later].map((path) => `<link rel="modulepreload" crossorigin href="/${path}" />`).join("");
const bundled = readFileSync("dist/web/index.html", "utf8");
if (!bundled.includes("</head>")) throw new Error("dist/web/index.html has no </head>");
writeFileSync("dist/web/index.html", bundled.replace("</head>", `${links}</head>`));

// The build of the client: a hash of its files. The page names it, where the client and the host both read it: a
// client that the browser kept from an earlier build tells the host another one, and is reloaded.
const files = [...new Bun.Glob("**").scanSync("dist/web")].sort();
const hash = createHash("sha256");
for (const name of files) hash.update(name).update(readFileSync(`dist/web/${name}`));
const page = readFileSync("dist/web/index.html", "utf8");
const unnamed = '<meta name="slk-build" content="" />';
if (!page.includes(unnamed)) throw new Error(`dist/web/index.html has no ${unnamed}`);
writeFileSync(
  "dist/web/index.html",
  page.replace(unnamed, `<meta name="slk-build" content="${hash.digest("hex").slice(0, 16)}" />`),
);

// A brotli copy beside every text file of at least 1 KB. The host sends it to a browser that accepts brotli.
for (const name of files) {
  const path = `dist/web/${name}`;
  const content = readFileSync(path);
  if (/^text\/|json|xml/.test(Bun.file(path).type) && content.length >= 1024) {
    writeFileSync(`${path}.br`, brotliCompressSync(content));
  }
}

// Stage dist/embed for the AOT executable: omit uncompressed duplicates when a `.br` copy exists beside them.
// host/client.ts serves `.br` directly to browsers and decompresses on demand for non-brotli callers.
const embedDir = "dist/embed";
for (const name of new Bun.Glob("**").scanSync("dist/web")) {
  if (!name.endsWith(".br") && existsSync(`dist/web/${name}.br`)) continue;
  const dest = `${embedDir}/${name}`;
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(`dist/web/${name}`, dest);
}

/**
 * Runs `bun compile` with the pinned Bun, which also type-checks the host. Prints the build's output and returns the
 * lines of a JSON report in it.
 */
function compile(outfile: string, assetDir: string, flags: string[]): string[] {
  const { exitCode, stdout } = Bun.spawnSync(
    [
      process.execPath,
      "compile",
      ...flags,
      // An executable would otherwise read bunfig.toml and .env from the folder it runs in.
      "--no-compile-autoload-bunfig",
      "--no-compile-autoload-dotenv",
      "--asset",
      assetDir,
      "host/main.ts",
      // The worker thread that prepares images, which runs only what is compiled into the executable.
      "host/image-worker.ts",
      "--outfile",
      outfile,
    ],
    { stderr: "inherit" },
  );
  const lines = stdout.toString().trimEnd().split("\n");
  console.log(lines.filter((line) => !line.startsWith("{")).join("\n"));
  if (exitCode !== 0) throw new Error(`bun compile ${outfile} exited with code ${exitCode}`);
  return lines.filter((line) => line.startsWith("{"));
}

// --explain=json adds a report to the build's output: a summary line, then a line for every place the compiler could
// not make fast, in dependencies and in slk's code.
let report: string[];
try {
  report = compile("dist/slk", embedDir, [
    "--production",
    "--trim",
    "--trim-locales=en",
    "--disallow-code-generation-from-strings",
    "--explain=json",
  ]);
} finally {
  rmSync(embedDir, { recursive: true, force: true });
}
if (report.length === 0) throw new Error("bun compile --explain=json printed no report");

// The gate: a warning in slk's own code fails the build. The compiler marks a place "warn" when it slows down a loop
// and the fix removes the slow code, and "note" when whether a change is worth it depends; its documentation says to
// aim for no warnings, not for no notes (https://bun.com/docs/compiler/explain). Own code is told by the path: the
// report has `inDependency`, but the spike saw it false for files in node_modules.
type Place = {
  level: "warn" | "note";
  file: string;
  line: number;
  column: number;
  runs: string;
  message: string;
  source: string;
  fix: string;
};
const own = report
  .slice(1)
  .map((line) => JSON.parse(line) as Place)
  .filter((place) => !place.file.includes("node_modules/"));
const warnings = own.filter((place) => place.level === "warn");
if (warnings.length > 0) {
  for (const place of warnings) {
    console.error(`\n${place.file}:${place.line}:${place.column}: ${place.message} (${place.runs})`);
    console.error(`  ${place.source.trim()}\n  fix: ${place.fix}`);
  }
  rmSync("dist/slk");
  console.error(
    `\nerror: the compiler warns of ${warnings.length} slow path(s) in slk's own code. dist/slk is removed.`,
  );
  process.exit(1);
}
const notes = own.filter((place) => !place.fix.startsWith("Nothing to fix")).length;
console.log(
  `  explain: no warnings in slk's own code, ${notes} note(s). \`bun compile --explain host/main.ts\` lists them.`,
);

// Bytecode as ESM: --bytecode alone makes the bundle CommonJS, and the host uses import.meta. Without --trim, which is
// experimental.
compile("dist/slk-noaot", "dist/web", [
  "--no-aot",
  "--production",
  "--bytecode",
  "--format=esm",
  "--disallow-code-generation-from-strings",
]);
