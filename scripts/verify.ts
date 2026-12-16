// Smart verification gate: runs static checks, build, startup/memory budget gate, and tests ONLY for what changed.
// Pass `--all` to force a full unconditional verification run (`bun run verify:all`).
import { resolve } from "node:path";
import { gitChangedFiles, isBuildStale, selectForChanges } from "./test-select.ts";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const forceAll = args.includes("--all");
const baseIdx = args.indexOf("--base");
const hasBase = baseIdx >= 0;
const base = hasBase ? args[baseIdx + 1] : undefined;

const plan = forceAll
  ? selectForChanges([], { forceAll: true, root: ROOT })
  : (() => {
      const { files, fallbackAll } = gitChangedFiles({ hasBase, base, root: ROOT });
      return selectForChanges(files, { forceAll: fallbackAll, root: ROOT });
    })();

const selectedTests = [...plan.unit, ...plan.size, ...plan.host, ...plan.chrome];
const measureChanged = plan.changed.includes("scripts/measure.ts");
if (!plan.needStatic && !plan.needBuild && !measureChanged && selectedTests.length === 0) {
  console.log(
    `verify: nothing to check for ${plan.changed.length} non-code change(s) (use \`bun run verify:all\` for full gate).`,
  );
  process.exit(0);
}

console.log(
  `verify: ${plan.all ? "full" : "selective"} [static=${plan.needStatic} build=${plan.needBuild} tests=${selectedTests.length} (unit=${plan.unit.length} size=${plan.size.length} host=${plan.host.length} chrome=${plan.chrome.length})]`,
);

// 1. Static checks in parallel (read-only: fmt, lint, typecheck, knip).
if (plan.needStatic) {
  const checks: [string, string[]][] = [
    ["fmt", [process.execPath, "fmt", "--check"]],
    ["lint", [process.execPath, "run", "lint"]],
    ["check", [process.execPath, "run", "check"]],
    ["knip", [process.execPath, "run", "knip"]],
  ];
  const results = await Promise.all(
    checks.map(async ([name, cmd]) => {
      const proc = Bun.spawn(cmd, { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
      const [exitCode, stdout, stderr] = await Promise.all([proc.exited, proc.stdout.text(), proc.stderr.text()]);
      return { name, exitCode, stdout, stderr };
    }),
  );
  const failed = results.filter((r) => r.exitCode !== 0);
  if (failed.length > 0) {
    for (const r of failed) {
      console.error(`\n--- ${r.name} failed (exit ${r.exitCode}) ---`);
      if (r.stdout) process.stderr.write(r.stdout);
      if (r.stderr) process.stderr.write(r.stderr);
    }
    process.exit(1);
  }
  console.log("static: fmt, lint, check, knip passed");
}

// 2. Build + startup/memory budget gate when build inputs or measure.ts changed (or binary missing for binary tests).
const needsBinary = plan.size.length + plan.host.length + plan.chrome.length > 0 || measureChanged;
const shouldBuild = plan.needBuild || (needsBinary && isBuildStale(ROOT));
if (shouldBuild) {
  const build = Bun.spawnSync([process.execPath, "scripts/build.ts"], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (build.exitCode !== 0) process.exit(build.exitCode);
}
if (plan.needBuild || measureChanged) {
  const gate = Bun.spawnSync([process.execPath, "scripts/measure.ts", "--gate"], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (gate.exitCode !== 0) process.exit(gate.exitCode);
}

// 3. Selected tests (with shared Chrome server when Chrome tests are included).
if (selectedTests.length > 0) {
  const testArgs = forceAll
    ? ["scripts/test.ts", "--all", "--no-build"]
    : ["scripts/test.ts", "--no-build", "--files", selectedTests.join(",")];
  const run = Bun.spawnSync([process.execPath, ...testArgs], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
  if (run.exitCode !== 0) process.exit(run.exitCode);
}

// 4. Source-mode smoke check when host startup changed and not already run by `--all`.
if (!forceAll && plan.needSourceSmoke) {
  const smoke = Bun.spawnSync([process.execPath, "test", "test/host.test.ts"], {
    cwd: ROOT,
    env: { ...process.env, SLK_BINARY: "" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (smoke.exitCode !== 0) process.exit(smoke.exitCode);
}
