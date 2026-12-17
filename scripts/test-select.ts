// Change-based test and check selection, used both locally (`bun run test`, `bun run verify`) and in GitHub Actions
// (`bun scripts/test-select.ts --base <sha> --json`). Uses only Node/Bun stdlib so CI can run it before `bun install`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";

export type TestKind = "unit" | "host" | "chrome" | "size";

export type Selection = {
  changed: string[];
  all: boolean;
  needStatic: boolean;
  needBuild: boolean;
  needSourceSmoke: boolean;
  unit: string[];
  host: string[];
  chrome: string[];
  size: string[];
};

const ROOT = resolve(import.meta.dir, "..");

const FULL_SUITE_FILES = new Set([
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.json",
  "web/tsconfig.json",
  "knip.json",
  "scripts/build.ts",
  "scripts/styles.ts",
  ".github/workflows/ci.yml",
]);

const NON_CODE_FILES = new Set([
  "LICENSE",
  ".gitignore",
  ".github/workflows/ios-testflight.yml",
  ".github/workflows/measure.yml",
]);

/** Leaf host modules mapped to the tests exercising them over HTTP/WS/Chrome. Unlisted host/ files run all. */
const HOST_E2E_MAP: Record<string, readonly string[]> = {
  "host/service.ts": ["test/service.test.ts", "test/host.test.ts"],
  "host/push.ts": ["test/push.test.ts", "test/apns.test.ts", "test/live.test.ts", "test/push-page.test.ts"],
  "host/redact.ts": [
    "test/errors.test.ts",
    "test/providers.test.ts",
    "test/boundaries.test.ts",
    "test/failure-page.test.ts",
  ],
  "host/failure-titles.ts": [
    "test/errors.test.ts",
    "test/failure-page.test.ts",
    "test/push.test.ts",
    "test/apns.test.ts",
    "test/push-page.test.ts",
  ],
  "host/gate.ts": [
    "test/permissions.test.ts",
    "test/permission-page.test.ts",
    "test/boundaries.test.ts",
    "test/changes.test.ts",
    "test/changes-page.test.ts",
    "test/attachments.test.ts",
    "test/attachments-page.test.ts",
    "test/references.test.ts",
    "test/references-page.test.ts",
    "test/rich.test.ts",
    "test/rich-page.test.ts",
    "test/tools.test.ts",
  ],
  "host/change.ts": [
    "test/changes.test.ts",
    "test/changes-page.test.ts",
    "test/permissions.test.ts",
    "test/permission-page.test.ts",
  ],
  "host/changes.ts": [
    "test/changes.test.ts",
    "test/changes-page.test.ts",
    "test/permissions.test.ts",
    "test/permission-page.test.ts",
  ],
  "host/references.ts": [
    "test/references.test.ts",
    "test/references-page.test.ts",
    "test/changes.test.ts",
    "test/changes-page.test.ts",
    "test/tools.test.ts",
    "test/boundaries.test.ts",
    "test/words.test.ts",
    "test/properties.test.ts",
  ],
  "host/names.ts": [
    "test/references.test.ts",
    "test/references-page.test.ts",
    "test/composer.test.ts",
    "test/boundaries.test.ts",
    "test/words.test.ts",
    "test/properties.test.ts",
  ],
  "host/pictures.ts": [
    "test/attachments.test.ts",
    "test/attachments-page.test.ts",
    "test/tools.test.ts",
    "test/rich.test.ts",
    "test/rich-page.test.ts",
  ],
  "host/images.ts": ["test/attachments.test.ts", "test/attachments-page.test.ts", "test/tools.test.ts"],
  "host/image-worker.ts": ["test/attachments.test.ts", "test/attachments-page.test.ts", "test/tools.test.ts"],
  "host/uploads.ts": ["test/attachments.test.ts", "test/attachments-page.test.ts"],
  "host/providers.ts": [
    "test/providers.test.ts",
    "test/settings-page.test.ts",
    "test/errors.test.ts",
    "test/engine.test.ts",
  ],
  "host/web.ts": ["test/web.test.ts", "test/tools.test.ts", "test/activity-page.test.ts"],
  "host/inbox.ts": [
    "test/engine.test.ts",
    "test/engine-invariants.test.ts",
    "test/invariants.test.ts",
    "test/navigation.test.ts",
    "test/phone.test.ts",
    "test/duo.test.ts",
    "test/page.test.ts",
    "test/push.test.ts",
    "test/apns.test.ts",
    "test/push-page.test.ts",
  ],
  "host/house-style.md": [
    "test/tools.test.ts",
    "test/rich.test.ts",
    "test/rich-page.test.ts",
    "test/references.test.ts",
    "test/references-page.test.ts",
  ],
  "host/types.d.ts": [],
};

/**
 * Lazy-loaded / leaf web modules mapped to the Chrome tests exercising them.
 * Static `import ... from` edges inside `web/` propagate upward automatically, so shared helpers imported statically
 * by `web/app.tsx` / `web/workspace.tsx` / `web/phone.tsx` (e.g. `mark.tsx`, `entries.tsx`, `address.ts`) automatically
 * trigger all affected suites without relying on manual listing.
 */
const WEB_E2E_MAP: Record<string, readonly string[]> = {
  "web/table.tsx": ["test/rich-page.test.ts", "test/thread.test.ts"],
  "web/gallery.tsx": ["test/rich-page.test.ts", "test/thread.test.ts"],
  "web/cite.tsx": ["test/rich-page.test.ts", "test/thread.test.ts"],
  "web/ticks.tsx": ["test/rich-page.test.ts", "test/thread.test.ts"],
  "web/mentions.tsx": ["test/rich-page.test.ts", "test/thread.test.ts"],
  "web/lightbox.tsx": ["test/rich-page.test.ts", "test/attachments-page.test.ts"],
  "web/markdown.tsx": ["test/rich-page.test.ts", "test/thread.test.ts"],
  "web/blocks.ts": ["test/rich-page.test.ts", "test/thread.test.ts"],
  "web/highlight.ts": [
    "test/thread.test.ts",
    "test/changes-page.test.ts",
    "test/activity-page.test.ts",
    "test/rich-page.test.ts",
  ],
  "web/settings.tsx": ["test/settings-page.test.ts", "test/push-page.test.ts"],
  "web/push.ts": ["test/push-page.test.ts", "test/settings-page.test.ts"],
  "web/changes.tsx": ["test/changes-page.test.ts"],
  "web/change.tsx": ["test/permission-page.test.ts", "test/changes-page.test.ts"],
  "web/attach.tsx": ["test/attachments-page.test.ts", "test/composer.test.ts"],
  "web/question.tsx": ["test/question-page.test.ts"],
  "web/permission.tsx": ["test/permission-page.test.ts", "test/rich-page.test.ts"],
  "web/failure.tsx": ["test/failure-page.test.ts", "test/thread.test.ts"],
  "web/activity.ts": [
    "test/activity-page.test.ts",
    "test/changes-page.test.ts",
    "test/permission-page.test.ts",
    "test/thread.test.ts",
  ],
  "web/activity.tsx": [
    "test/activity-page.test.ts",
    "test/changes-page.test.ts",
    "test/permission-page.test.ts",
    "test/thread.test.ts",
  ],
  "web/completion.tsx": ["test/references-page.test.ts", "test/composer.test.ts"],
  "web/references.tsx": ["test/references-page.test.ts", "test/composer.test.ts"],
  "web/names.ts": ["test/references-page.test.ts", "test/composer.test.ts"],
  "web/composer.tsx": [
    "test/composer.test.ts",
    "test/references-page.test.ts",
    "test/attachments-page.test.ts",
    "test/question-page.test.ts",
    "test/phone.test.ts",
  ],
  "web/sw.ts": ["test/offline-page.test.ts", "test/push-page.test.ts"],
  "web/kept.ts": ["test/offline-page.test.ts"],
  "web/rail.ts": ["test/duo.test.ts", "test/phone.test.ts"],
  "web/menu.tsx": [
    "test/navigation.test.ts",
    "test/phone.test.ts",
    "test/duo.test.ts",
    "test/page.test.ts",
    "test/changes-page.test.ts",
    "test/push-page.test.ts",
    "test/references-page.test.ts",
    "test/thread.test.ts",
  ],
  "web/menus.ts": ["test/navigation.test.ts", "test/phone.test.ts", "test/duo.test.ts", "test/page.test.ts"],
  "web/navigation.tsx": ["test/navigation.test.ts", "test/phone.test.ts", "test/duo.test.ts", "test/page.test.ts"],
  "web/finder.tsx": ["test/navigation.test.ts", "test/page.test.ts"],
  "web/threads.ts": ["test/navigation.test.ts", "test/phone.test.ts", "test/duo.test.ts"],
  "web/project-form.tsx": ["test/page.test.ts", "test/navigation.test.ts"],
  "web/form.tsx": ["test/page.test.ts", "test/settings-page.test.ts", "test/navigation.test.ts"],
  "web/sign-in.tsx": ["test/page.test.ts"],
  "web/empty-state.tsx": ["test/page.test.ts"],
  "web/start.tsx": ["test/composer.test.ts", "test/page.test.ts"],
  "web/reader.ts": [
    "test/thread.test.ts",
    "test/activity-page.test.ts",
    "test/rich-page.test.ts",
    "test/question-page.test.ts",
    "test/composer.test.ts",
  ],
  "web/thread.tsx": [
    "test/thread.test.ts",
    "test/activity-page.test.ts",
    "test/rich-page.test.ts",
    "test/changes-page.test.ts",
    "test/question-page.test.ts",
    "test/permission-page.test.ts",
    "test/failure-page.test.ts",
    "test/attachments-page.test.ts",
    "test/references-page.test.ts",
    "test/offline-page.test.ts",
    "test/phone.test.ts",
    "test/duo.test.ts",
  ],
  "web/transcript.ts": [
    "test/thread.test.ts",
    "test/activity-page.test.ts",
    "test/rich-page.test.ts",
    "test/changes-page.test.ts",
    "test/question-page.test.ts",
    "test/permission-page.test.ts",
    "test/failure-page.test.ts",
    "test/attachments-page.test.ts",
    "test/references-page.test.ts",
    "test/offline-page.test.ts",
    "test/phone.test.ts",
    "test/duo.test.ts",
  ],
  "web/types.d.ts": [],
};

const SCRIPT_E2E_MAP: Record<string, readonly string[]> = {
  "scripts/install-service.ts": ["test/service.test.ts"],
  "scripts/remove-service.ts": ["test/service.test.ts"],
  "scripts/test-select.ts": ["test/test-select.test.ts"],
  "scripts/test.ts": ["test/test-select.test.ts", "test/host.test.ts", "test/page.test.ts"],
  "scripts/verify.ts": ["test/test-select.test.ts"],
  "scripts/dev.ts": [],
  "scripts/measure.ts": [],
  "scripts/fidelity.ts": [],
};

/** Slowest files first (LPT scheduling) so critical-path tests start at t=0 and shards balance evenly. */
const WEIGHT_ORDER = [
  "test/thread.test.ts",
  "test/watch.test.ts",
  "test/navigation.test.ts",
  "test/composer.test.ts",
  "test/push-page.test.ts",
  "test/settings-page.test.ts",
  "test/failure-page.test.ts",
  "test/phone.test.ts",
  "test/offline-page.test.ts",
  "test/page.test.ts",
  "test/transport.test.ts",
  "test/activity-page.test.ts",
  "test/tools.test.ts",
  "test/permission-page.test.ts",
  "test/changes-page.test.ts",
  "test/duo.test.ts",
  "test/question-page.test.ts",
  "test/rich-page.test.ts",
  "test/providers.test.ts",
  "test/crash.test.ts",
  "test/references-page.test.ts",
  "test/engine.test.ts",
  "test/attachments-page.test.ts",
];
const WEIGHT_RANK = new Map(WEIGHT_ORDER.map((file, i) => [file, i]));

export function toPosix(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

/** Sorts test files heaviest-first (unknown files alphabetically after). */
export function sortByWeight(files: readonly string[]): string[] {
  return [...files].sort((a, b) => {
    const ra = WEIGHT_RANK.get(a) ?? Number.MAX_SAFE_INTEGER;
    const rb = WEIGHT_RANK.get(b) ?? Number.MAX_SAFE_INTEGER;
    return ra !== rb ? ra - rb : a.localeCompare(b);
  });
}

/** Discovers every test file under `test/` and classifies it by runtime requirements. */
export function discoverTests(root = ROOT): Map<string, TestKind> {
  const dir = join(root, "test");
  const result = new Map<string, TestKind>();
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".test.ts")) continue;
    const rel = `test/${name}`;
    if (rel === "test/size.test.ts") {
      result.set(rel, "size");
      continue;
    }
    const src = readFileSync(join(root, rel), "utf8");
    if (src.includes("./chrome.ts")) result.set(rel, "chrome");
    else if (
      src.includes("./engine.ts") ||
      src.includes("./host.ts") ||
      src.includes("../scripts/install-service.ts")
    ) {
      result.set(rel, "host");
    } else {
      result.set(rel, "unit");
    }
  }
  return result;
}

/** Extracts normalized repo-relative imports from a TS/TSX file. When `staticOnly`, skips lazy `import(...)`. */
function parseImports(relPath: string, root: string, staticOnly = false): string[] {
  const abs = join(root, relPath);
  if (!existsSync(abs)) return [];
  const src = readFileSync(abs, "utf8");
  const baseDir = dirname(abs);
  const found: string[] = [];
  const pattern = staticOnly
    ? /(?:from\s+|^\s*import\s+)["'](\.[^"']+)["']/gm
    : /(?:from\s+|import\s*\(\s*|^\s*import\s+)["'](\.[^"']+)["']/gm;
  for (const match of src.matchAll(pattern)) {
    const spec = match[1]!;
    const resolved = normalize(resolve(baseDir, spec));
    const candidates = extname(resolved)
      ? [resolved]
      : [`${resolved}.ts`, `${resolved}.tsx`, join(resolved, "index.ts")];
    const hit = candidates.find((c) => existsSync(c));
    if (hit) found.push(toPosix(relative(root, hit)));
  }
  return found;
}

/** Walks `test/` (and its local imports) to map each imported file to every test file that transitively imports it. */
function buildTestDependents(testFiles: Iterable<string>, root: string): Map<string, Set<string>> {
  const dependents = new Map<string, Set<string>>();
  for (const testFile of testFiles) {
    const visited = new Set<string>();
    const stack = [testFile];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      if (current !== testFile) {
        let set = dependents.get(current);
        if (!set) dependents.set(current, (set = new Set()));
        set.add(testFile);
      }
      for (const dep of parseImports(current, root, false)) {
        if (!visited.has(dep)) stack.push(dep);
      }
    }
  }
  return dependents;
}

/** Maps each file under `web/` to every `web/` file that statically (eagerly) imports it. */
function buildStaticWebImporters(root: string): Map<string, Set<string>> {
  const importers = new Map<string, Set<string>>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) {
        const rel = toPosix(relative(root, full));
        for (const dep of parseImports(rel, root, true)) {
          let set = importers.get(dep);
          if (!set) importers.set(dep, (set = new Set()));
          set.add(rel);
        }
      }
    }
  };
  walk(join(root, "web"));
  return importers;
}

/** Returns `file` plus all `web/` files that transitively statically import it (stopping at lazy `import()` chunks). */
function staticWebClosure(file: string, importers: Map<string, Set<string>>): string[] {
  const visited = new Set<string>();
  const stack = [file];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const next = importers.get(current);
    if (next) for (const importer of next) stack.push(importer);
  }
  return [...visited];
}

function isNonCode(file: string): boolean {
  if (NON_CODE_FILES.has(file)) return true;
  if (file.startsWith("docs/")) return true;
  if (file.startsWith("ios/") && !/\.(ts|tsx|js|jsx)$/.test(file)) return true;
  return false;
}

/** Selects the minimum safe set of checks and tests for `changedFiles` (or everything if `forceAll` is true). */
export function selectForChanges(
  changedFiles: readonly string[],
  options: { forceAll?: boolean; root?: string } = {},
): Selection {
  const root = options.root ?? ROOT;
  const tests = discoverTests(root);
  const allUnit = sortByWeight([...tests.entries()].filter(([, k]) => k === "unit").map(([f]) => f));
  const allHost = sortByWeight([...tests.entries()].filter(([, k]) => k === "host").map(([f]) => f));
  const allChrome = sortByWeight([...tests.entries()].filter(([, k]) => k === "chrome").map(([f]) => f));
  const allSize = [...tests.entries()].filter(([, k]) => k === "size").map(([f]) => f);

  const normalized = [...new Set(changedFiles.map(toPosix).filter(Boolean))].sort();
  if (options.forceAll) {
    return {
      changed: normalized,
      all: true,
      needStatic: true,
      needBuild: true,
      needSourceSmoke: true,
      unit: allUnit,
      host: allHost,
      chrome: allChrome,
      size: allSize,
    };
  }

  const dependents = buildTestDependents(tests.keys(), root);
  const webImporters = buildStaticWebImporters(root);
  const picked = new Set<string>();
  let all = false;
  let needStatic = false;
  let needBuild = false;
  let needSourceSmoke = false;

  const addIfExists = (file: string) => {
    if (tests.has(file)) picked.add(file);
  };

  for (const file of normalized) {
    if (isNonCode(file)) continue;

    if (FULL_SUITE_FILES.has(file)) {
      all = true;
      needStatic = true;
      needBuild = true;
      needSourceSmoke = true;
      break;
    }

    if (/\.(ts|tsx|js|jsx|css|json|html|md)$/.test(file)) needStatic = true;

    // Formatted root markdown/config files (e.g. README.md, AGENTS.md, components.json): static fmt check only.
    if (file === "README.md" || file === "AGENTS.md" || file === "components.json") continue;

    // `ios/*.ts` (e.g. ios/asc.ts) is checked by fmt, lint, tsc, and knip, with no host/browser tests.
    if (file.startsWith("ios/")) continue;

    // Any test file directly changed or transitively importing the changed file.
    if (tests.has(file)) {
      picked.add(file);
      continue;
    }
    const directDependents = dependents.get(file);
    if (directDependents) {
      for (const dep of directDependents) picked.add(dep);
    }

    if (file.startsWith("test/fixtures/")) {
      addIfExists("test/engine.test.ts");
      continue;
    }

    if (file.startsWith("test/")) {
      // Shared helper under test/ already covered by directDependents.
      continue;
    }

    if (file.startsWith("host/")) {
      if (file !== "host/types.d.ts") {
        needBuild = true;
        addIfExists("test/size.test.ts");
      }
      if (file in HOST_E2E_MAP) {
        for (const t of HOST_E2E_MAP[file]!) addIfExists(t);
      } else {
        // Core host file (main, engine, transport, contract, client) or newly added file: run full host + chrome + size.
        for (const t of [...allHost, ...allChrome, ...allSize]) picked.add(t);
        needSourceSmoke = true;
      }
      continue;
    }

    if (file.startsWith("web/")) {
      if (file !== "web/types.d.ts") {
        needBuild = true;
        addIfExists("test/size.test.ts");
      }
      // Propagate through static imports inside web/ (stops cleanly at lazy `import()` chunk boundaries).
      for (const affected of staticWebClosure(file, webImporters)) {
        const affectedDeps = dependents.get(affected);
        if (affectedDeps) for (const dep of affectedDeps) picked.add(dep);
        if (affected in WEB_E2E_MAP) {
          for (const t of WEB_E2E_MAP[affected]!) addIfExists(t);
        } else {
          // Core shell/styles/ui or newly added web file: run all Chrome tests + size gates.
          for (const t of [...allChrome, ...allSize]) picked.add(t);
        }
      }
      continue;
    }

    if (file.startsWith("scripts/")) {
      if (file.startsWith("scripts/fidelity/")) continue;
      if (file in SCRIPT_E2E_MAP) {
        for (const t of SCRIPT_E2E_MAP[file]!) addIfExists(t);
      } else {
        all = true;
        needBuild = true;
        needSourceSmoke = true;
        break;
      }
      continue;
    }

    // Any unknown file at root: play it safe and run all.
    all = true;
    needStatic = true;
    needBuild = true;
    needSourceSmoke = true;
    break;
  }

  if (all) {
    return {
      changed: normalized,
      all: true,
      needStatic: true,
      needBuild: true,
      needSourceSmoke: true,
      unit: allUnit,
      host: allHost,
      chrome: allChrome,
      size: allSize,
    };
  }

  const unit = sortByWeight([...picked].filter((f) => tests.get(f) === "unit"));
  const host = sortByWeight([...picked].filter((f) => tests.get(f) === "host"));
  const chrome = sortByWeight([...picked].filter((f) => tests.get(f) === "chrome"));
  const size = [...picked].filter((f) => tests.get(f) === "size").sort();

  return {
    changed: normalized,
    all: false,
    needStatic,
    needBuild,
    needSourceSmoke,
    unit,
    host,
    chrome,
    size,
  };
}

/** Collects changed files from git: branch + working tree locally, or explicit `--base` in CI. */
export function gitChangedFiles(options: { hasBase?: boolean; base?: string; root?: string } = {}): {
  files: string[];
  fallbackAll: boolean;
} {
  const root = options.root ?? ROOT;
  const git = (...args: string[]) => {
    const out = Bun.spawnSync(["git", ...args], { cwd: root });
    return { ok: out.exitCode === 0, stdout: out.stdout.toString().trim() };
  };

  if (options.hasBase) {
    const base = options.base ?? "";
    // Handle empty base, initial commit zero SHA, or shallow history missing base commit.
    if (!base || /^0+$/.test(base) || !git("cat-file", "-e", `${base}^{commit}`).ok) {
      return { files: [], fallbackAll: true };
    }
    const diff = git("diff", "--no-renames", "--name-only", `${base}..HEAD`);
    if (!diff.ok) return { files: [], fallbackAll: true };
    const files = diff.stdout ? diff.stdout.split("\n").filter(Boolean) : [];
    return { files, fallbackAll: false };
  }

  // Local mode: union ahead-of-origin/main commits (three-dot so behind-main never diffs backward) + dirty + untracked.
  const tracked = git("diff", "--no-renames", "--name-only", "HEAD");
  const untracked = git("ls-files", "--others", "--exclude-standard");
  const branch = git("diff", "--no-renames", "--name-only", "origin/main...HEAD");
  const combined = [
    ...(tracked.ok && tracked.stdout ? tracked.stdout.split("\n") : []),
    ...(untracked.ok && untracked.stdout ? untracked.stdout.split("\n") : []),
    ...(branch.ok && branch.stdout ? branch.stdout.split("\n") : []),
  ].filter(Boolean);
  if (combined.length > 0) return { files: [...new Set(combined)], fallbackAll: false };

  // Clean working tree matching origin/main: run full suite so explicit `bun run verify` on clean main verifies all.
  return { files: [], fallbackAll: true };
}

/** Returns true if `dist/slk` or `dist/web/index.html` is missing or older than any host/web/build input. */
export function isBuildStale(root = ROOT): boolean {
  const binary = join(root, "dist/slk");
  const indexHtml = join(root, "dist/web/index.html");
  if (!existsSync(binary) || !existsSync(indexHtml)) return true;
  const builtAt = Math.min(statSync(binary).mtimeMs, statSync(indexHtml).mtimeMs);
  const checkFile = (path: string) => existsSync(path) && statSync(path).mtimeMs > builtAt;
  for (const single of ["package.json", "bun.lock", "scripts/build.ts", "scripts/styles.ts"]) {
    if (checkFile(join(root, single))) return true;
  }
  const walk = (dir: string): boolean => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (walk(full)) return true;
      } else if (statSync(full).mtimeMs > builtAt) {
        return true;
      }
    }
    return false;
  };
  return walk(join(root, "host")) || walk(join(root, "web"));
}

/** Splits LPT-ordered `files` into `total` balanced shards (1-indexed `index`) via snake round-robin. */
export function shardFiles(files: readonly string[], index: number, total: number): string[] {
  if (total <= 1) return [...files];
  const ordered = sortByWeight(files);
  return ordered.filter((_, i) => {
    const cycle = Math.floor(i / total);
    const pos = i % total;
    const bucket = cycle % 2 === 0 ? pos : total - 1 - pos;
    return bucket === index - 1;
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const forceAll = args.includes("--all");
  const json = args.includes("--json");
  const baseIdx = args.indexOf("--base");
  const hasBase = baseIdx >= 0;
  const base = hasBase ? args[baseIdx + 1] : undefined;
  const filesIdx = args.indexOf("--files");
  const explicitFiles = filesIdx >= 0 ? (args[filesIdx + 1] ?? "").split(",").filter(Boolean) : undefined;

  let selection: Selection;
  if (forceAll) {
    selection = selectForChanges([], { forceAll: true });
  } else if (explicitFiles) {
    selection = selectForChanges(explicitFiles);
  } else {
    const { files, fallbackAll } = gitChangedFiles({ hasBase, base });
    selection = selectForChanges(files, { forceAll: fallbackAll });
  }

  if (json) {
    console.log(JSON.stringify(selection));
  } else {
    const total = selection.unit.length + selection.host.length + selection.chrome.length + selection.size.length;
    console.log(
      `selected: ${total} test file(s) [unit=${selection.unit.length} host=${selection.host.length} chrome=${selection.chrome.length} size=${selection.size.length}] static=${selection.needStatic} build=${selection.needBuild}`,
    );
  }
}
