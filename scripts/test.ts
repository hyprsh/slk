// Smart test runner: selects only affected tests (or all with `--all` / explicit paths), orders slowest files first
// (LPT scheduling), and rebuilds `dist/slk` only when stale.
import { cpus } from "node:os";
import { resolve } from "node:path";
import {
  discoverTests,
  gitChangedFiles,
  isBuildStale,
  selectForChanges,
  shardFiles,
  sortByWeight,
  toPosix,
} from "./test-select.ts";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);

/** Bun test flags that consume a following argument value when written without `=`. */
const VALUE_FLAGS = new Set([
  "-t",
  "--test-name-pattern",
  "--timeout",
  "--rerun-each",
  "--max-concurrency",
  "--seed",
  "--preload",
  "--reporter",
  "--reporter-outfile",
  "--bail",
  "--dots",
]);

let forceAll = false;
let noBuild = false;
let hasBase = false;
let base: string | undefined;
let only: "unit" | "host" | "chrome" | "size" | undefined;
let shard: [number, number] | undefined;
let parallel: number | undefined;
let timeoutMs: number | undefined;
let explicitList: string[] | undefined;
const passthroughFlags: string[] = [];
const positionalPatterns: string[] = [];

const parseValue = (arg: string, next: () => string | undefined): [string, string | undefined] => {
  const eq = arg.indexOf("=");
  return eq >= 0 ? [arg.slice(0, eq), arg.slice(eq + 1)] : [arg, next()];
};

for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === "--all") forceAll = true;
  else if (arg === "--no-build") noBuild = true;
  else if (arg === "--base" || arg.startsWith("--base=")) {
    hasBase = true;
    [, base] = parseValue(arg, () => args[++i]);
  } else if (arg === "--only" || arg.startsWith("--only=")) {
    const [, value] = parseValue(arg, () => args[++i]);
    only = value as typeof only;
  } else if (arg === "--files" || arg.startsWith("--files=")) {
    const [, value] = parseValue(arg, () => args[++i]);
    explicitList = (value ?? "").split(",").map(toPosix).filter(Boolean);
  } else if (arg === "--parallel" || arg.startsWith("--parallel=")) {
    const [, value] = parseValue(arg, () => args[++i]);
    parallel = Number(value);
  } else if (arg === "--timeout" || arg.startsWith("--timeout=")) {
    const [, value] = parseValue(arg, () => args[++i]);
    timeoutMs = Number(value);
  } else if (arg === "--shard" || arg.startsWith("--shard=")) {
    const [, value] = parseValue(arg, () => args[++i]);
    const [idx, total] = (value ?? "").split("/").map(Number);
    if (!idx || !total || idx < 1 || idx > total) throw new Error(`invalid --shard: ${value}`);
    shard = [idx, total];
  } else if (arg.startsWith("-")) {
    passthroughFlags.push(arg);
    if (!arg.includes("=") && VALUE_FLAGS.has(arg) && i + 1 < args.length) {
      passthroughFlags.push(args[++i]!);
    }
  } else {
    positionalPatterns.push(arg);
  }
}

const allTests = discoverTests(ROOT);
let selected: string[];
let needSourceSmoke = false;

if (explicitList) {
  const unknown = explicitList.filter((f) => !allTests.has(f));
  if (unknown.length > 0) throw new Error(`unknown test file(s): ${unknown.join(", ")}`);
  selected = sortByWeight(explicitList);
} else if (positionalPatterns.length > 0) {
  const matched = [...allTests.keys()].filter((file) =>
    positionalPatterns.some((pat) => file === toPosix(pat) || file.includes(toPosix(pat))),
  );
  if (matched.length === 0) throw new Error(`no test files matched: ${positionalPatterns.join(", ")}`);
  selected = sortByWeight(matched);
} else if (forceAll) {
  const plan = selectForChanges([], { forceAll: true, root: ROOT });
  selected = only ? plan[only] : sortByWeight([...plan.chrome, ...plan.host, ...plan.size, ...plan.unit]);
  needSourceSmoke = !only;
} else {
  const { files, fallbackAll } = gitChangedFiles({ hasBase, base, root: ROOT });
  const plan = selectForChanges(files, { forceAll: fallbackAll, root: ROOT });
  selected = only ? plan[only] : sortByWeight([...plan.chrome, ...plan.host, ...plan.size, ...plan.unit]);
  needSourceSmoke = !only && plan.needSourceSmoke;
}

if (shard) selected = shardFiles(selected, shard[0], shard[1]);

if (selected.length === 0) {
  console.log("tests: none needed for current changes (pass --all to run full suite).");
  process.exit(0);
}

const hasChrome = selected.some((f) => allTests.get(f) === "chrome");
const needsBinary = selected.some((f) => allTests.get(f) !== "unit");

if (needsBinary && !noBuild && isBuildStale(ROOT)) {
  console.log("tests: dist/slk is missing or stale, running build...");
  const build = Bun.spawnSync([process.execPath, "scripts/build.ts"], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (build.exitCode !== 0) process.exit(build.exitCode);
}

const defaultParallel = process.env.CI ? 2 : Math.min(12, Math.max(4, Math.floor(cpus().length * 0.75)));
const workers = Math.min(parallel ?? defaultParallel, Math.max(1, selected.length));
const resolvedTimeout = timeoutMs ?? (process.env.CI ? 30_000 : undefined);
const flags = [
  // A run that is killed takes its hosts and its browsers with it.
  "--no-orphans",
  ...(workers > 1 ? [`--parallel=${workers}`] : []),
  ...(resolvedTimeout ? [`--timeout=${resolvedTimeout}`] : []),
  ...passthroughFlags,
];
const env: Record<string, string | undefined> = {
  ...process.env,
  ...(needsBinary ? { SLK_BINARY: "dist/slk" } : {}),
  ...(hasChrome ? { SLK_CHROME: "1" } : {}),
};

const run = Bun.spawnSync([process.execPath, "test", ...flags, ...selected], {
  cwd: ROOT,
  env,
  stdio: ["ignore", "inherit", "inherit"],
});
if (run.exitCode !== 0) process.exit(run.exitCode);

// Quick source-mode smoke check (~150 ms) when core host startup changed or running `--all`.
if (needSourceSmoke) {
  const smoke = Bun.spawnSync(
    [process.execPath, "test", ...(resolvedTimeout ? [`--timeout=${resolvedTimeout}`] : []), "test/host.test.ts"],
    { cwd: ROOT, env: { ...process.env, SLK_BINARY: "" }, stdio: ["ignore", "inherit", "inherit"] },
  );
  if (smoke.exitCode !== 0) process.exit(smoke.exitCode);
}
