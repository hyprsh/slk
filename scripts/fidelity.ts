// `bun run fidelity`: screenshots of the built UI for visual inspection. Each screen in scripts/fidelity/screens.ts is
// shot at its configured sizes, light and dark, as one 2× PNG per shot.
//   bun run fidelity --out <name>           to ~/slk-fidelity/<name>/
//   bun run fidelity --issue 29             to ~/slk-fidelity/issue-29/
//   bun run fidelity --out <name> --only re only shots whose name (<screen>-<size>-<scheme>) matches the regex
//   bun run fidelity --list                 list screens and their sizes
// Runs dist/slk as `bun run build` left it, and builds nothing. Every host uses a temp home folder, port 0, and the
// scripted fake provider, so it never reads ~/.slk. Not part of `verify` or `bun run test`.
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { BrowserContextOptions } from "playwright-core";

const root = join(import.meta.dir, "..");
const { values: args } = parseArgs({
  options: { issue: { type: "string" }, out: { type: "string" }, only: { type: "string" }, list: { type: "boolean" } },
});

// Copy dist/slk so a concurrent build cannot affect later shots. test/host.ts reads SLK_BINARY on load.
const binary = join(root, "dist/slk");
const copy = join(tmpdir(), `slk-fidelity-${process.pid}`);
process.env.SLK_BINARY = join(copy, "slk");
const { chromium } = await import("playwright-core");
const { screens, sizes, newFolder, start } = await import("./fidelity/screens.ts");
type Size = keyof typeof sizes;

if (args.list) {
  for (const screen of screens) {
    console.log(`${screen.name.padEnd(20)} ${screen.sizes.join(", ")}`);
  }
  process.exit(0);
}

const base = join(homedir(), "slk-fidelity");
const name = args.issue ? `issue-${args.issue}` : args.out;
if (!name) throw new Error("say where: --issue <n> or --out <name> (a folder under ~/slk-fidelity)");
const out = resolve(base, name);
if (relative(base, out).startsWith("..") || out === base) throw new Error(`${out} is not a folder under ${base}`);
const only = args.only === undefined ? undefined : new RegExp(args.only);
const shots = screens.flatMap((screen) =>
  screen.sizes.flatMap((size) =>
    (["light", "dark"] as const)
      .map((scheme) => ({ screen, size, scheme, name: `${screen.name}-${size}-${scheme}` }))
      .filter((shot) => !only || only.test(shot.name)),
  ),
);
if (shots.length === 0) throw new Error(`no shot's name matches ${args.only}: see --list`);
if (!existsSync(binary)) throw new Error("dist/slk is not there: run `bun run build` first");
mkdirSync(out, { recursive: true });
if (relative(realpathSync(base), realpathSync(out)).startsWith("..")) throw new Error(`${out} leads out of ${base}`);

const browser = await chromium.launch({ channel: "chrome" });
const timeout = 15_000;
const shotTimeout = 120_000;

async function page(options: BrowserContextOptions) {
  const context = await browser.newContext({ deviceScaleFactor: 2, ...options });
  context.setDefaultTimeout(timeout);
  return context.newPage();
}
const touch = (size: Size) => (size === "desktop" ? {} : { hasTouch: true, isMobile: true });

async function shoot(shot: (typeof shots)[number], engine: Awaited<ReturnType<typeof start>>) {
  const { screen, size, scheme } = shot;
  const build = await page({ viewport: sizes[size], colorScheme: scheme, ...touch(size) });
  if (size.startsWith("duo")) {
    const insets = { top: 0, right: 84, bottom: 34, left: 0 };
    const cdp = await build.context().newCDPSession(build);
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets } as never);
  }
  await screen.build({
    page: build,
    engine,
    size,
    open: async (path: string) => {
      await build.goto(`${engine.url}${path}#token=${engine.token}`);
    },
  });
  await build.mouse.move(sizes[size].width - 1, sizes[size].height / 2);
  await build.waitForTimeout(450);
  const target = join(out, `${shot.name}.png`);
  await build.screenshot({ path: target });
  console.log(target);
}

mkdirSync(copy);
copyFileSync(binary, join(copy, "slk"));
const began = performance.now();
try {
  for (const shot of shots) {
    let engine: Awaited<ReturnType<typeof start>> | undefined;
    let timer: Timer | undefined;
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`not done in ${shotTimeout / 1000} s`)), shotTimeout);
      });
      const run = async () => {
        const folder = newFolder();
        engine = await start({ folder, env: shot.screen.env?.(folder) });
        await shoot(shot, engine);
      };
      await Promise.race([run(), late]);
    } catch (error) {
      throw new Error(`${shot.name} failed`, { cause: error });
    } finally {
      clearTimeout(timer);
      for (const context of browser.contexts()) await context.close();
      await engine?.[Symbol.asyncDispose]();
    }
  }
} finally {
  await browser.close();
  rmSync(copy, { recursive: true });
}
console.log(`${shots.length} shots in ${Math.round((performance.now() - began) / 1000)} s: ${out}`);
