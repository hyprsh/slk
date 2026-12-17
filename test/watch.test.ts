// The watch of a folder that a client has a thread of open: the list of changes that looks only where something changed is
// the one that a look at everything gives. That clients are told is in changes.test.ts.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { folderChanges } from "../host/changes.ts";
import { filesOf } from "../host/references.ts";
import { stopWatching, watchFolder, watchOf } from "../host/watch.ts";
import { until } from "./host.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "slk-watch-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A repository with a commit, its data folder, and what changes it. */
function repository(name: string) {
  const folder = join(root, name, "repo");
  const home = join(root, name, "home");
  mkdirSync(folder, { recursive: true });
  mkdirSync(home);
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: folder,
      env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
    });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  };
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  git("init", "-q", "-b", "main");
  write(".gitignore", "out/\n");
  for (const path of ["a.txt", "b.txt", "src/one.ts", "src/two.ts", "src/deep/three.ts"]) write(path, "old\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  return { folder, home, git, write, list: () => folderChanges(folder, home, async () => []) };
}

/** Waits for the events of what was done so far: a file of its own comes after them. */
async function settled(folder: string) {
  const { version } = watchOf(folder)!;
  // Written until it is told of: on a busy machine the system tells of nothing for a while after a watch began.
  while (watchOf(folder)!.version === version) {
    writeFileSync(join(folder, "out-of-it"), String(Math.random()));
    await Bun.sleep(60);
  }
  await Bun.sleep(60);
}
/** Watches a folder, and waits until the system tells of it. */
async function watching(folder: string, home: string, changed = () => {}) {
  watchFolder(folder, home, changed);
  await settled(folder);
}

// Each test ends its watch at once: one that lingers would end in a later test, and have that list everything again.
test("after each change the list of a watched folder is the one of a folder that is not watched", async () => {
  const { folder, home, git, write, list } = repository("same");
  // A client's clock starts once the events of making the repository are over.
  await Bun.sleep(150);
  await watching(folder, home);
  await list();
  const at = (path: string) => join(folder, path);
  const steps: [string, () => void][] = [
    ["a file changes", () => write("a.txt", "new\n")],
    ["another does, and the first stays listed", () => write("src/one.ts", "new\n")],
    ["it is as it was", () => write("a.txt", "old\n")],
    ["a folder is renamed, which is told of as one path", () => renameSync(at("src"), at("lib"))],
    ["a file in it changes", () => write("lib/deep/three.ts", "newer\n")],
    ["it is back", () => renameSync(at("lib"), at("src"))],
    ["a folder goes", () => rmSync(at("src"), { recursive: true })],
    ["a file stands in its place", () => write("src", "a file\n")],
    ["a link does", () => (rmSync(at("src")), symlinkSync("/etc", at("src")))],
    ["what is ignored changes", () => write("out/x.txt", "x\n")],
    ["it is no longer ignored", () => write(".gitignore", "")],
    ["a composed name", () => write("é.txt", "x\n")],
    ["more at once than are kept by name", () => Array.from({ length: 150 }, (_, i) => write(`many/${i}.txt`, "x\n"))],
    ["a folder becomes a repository", () => void Bun.spawnSync(["git", "init", "-q"], { cwd: at("many") })],
    ["a file is staged", () => git("add", "a.txt", ".gitignore")],
    ["a commit", () => git("commit", "-q", "-m", "second")],
    ["a branch", () => git("checkout", "-q", "-b", "other")],
    ["a commit is taken back, and the files stay", () => git("reset", "-q", "--soft", "HEAD~1")],
  ];
  for (const [what, step] of steps) {
    step();
    await settled(folder);
    const watched = await list();
    // The same files by another name of the host's: the copy of the module that watches nothing.
    const anew = Bun.spawnSync([
      process.execPath,
      "-e",
      `const { folderChanges } = await import(${JSON.stringify(join(import.meta.dir, "../host/changes.ts"))});
       console.log(JSON.stringify(await folderChanges(${JSON.stringify(folder)}, ${JSON.stringify(home)}, async () => [])));`,
    ]);
    expect({ what, ...watched }).toEqual({ what, ...JSON.parse(anew.stdout.toString()) });
  }
  stopWatching(folder);
}, 30_000);

test("a change that was not told of is listed when a tab asks and nothing else changed", async () => {
  const { folder, home, write, list } = repository("missed");
  await Bun.sleep(150);
  await watching(folder, home);
  await list();
  write("a.txt", "new\n");
  write("added.txt", "new\n");
  await settled(folder);
  // As when the system tells of nothing. A list of just now would still be given to a second client.
  watchOf(folder)!.paths = new Set();
  await Bun.sleep(1000);
  expect((await list()).files.map((file) => file.path)).toEqual(["a.txt", "added.txt", "out-of-it"]);
  stopWatching(folder);
});

test("a commit in a repository that is above the watched folder, which tells of none, is seen at the next change", async () => {
  const { folder, home, git, write } = repository("above");
  const inner = join(folder, "src");
  await Bun.sleep(150);
  await watching(inner, home);
  const list = async () => (await folderChanges(inner, home, async () => [])).files.map((file) => file.path);
  write("src/one.ts", "new\n");
  await settled(inner);
  expect(await list()).toEqual(["one.ts", "out-of-it"]);
  git("commit", "-q", "-am", "second");
  write("src/two.ts", "new\n");
  await settled(inner);
  expect(await list()).toEqual(["out-of-it", "two.ts"]);
  stopWatching(inner);
});

test("a change that was not told of is listed also while something else changes all the time", async () => {
  const { folder, home, write, list } = repository("busy");
  await Bun.sleep(150);
  let told = 0;
  await watching(folder, home, () => told++);
  await list();
  write("a.txt", "new\n");
  await settled(folder);
  // As when the system tells of another change only: the next list looks there alone.
  watchOf(folder)!.paths = new Set(["b.txt"]);
  expect((await list()).files.map((file) => file.path)).not.toContain("a.txt");
  // Once it is quiet, clients are told once more, and what they ask for then is everything. They may be told of what
  // came before first.
  let files: string[] = [];
  while (!files.includes("a.txt")) {
    const before = told;
    await until(
      () => told,
      (count) => count > before,
    );
    files = (await list()).files.map((file) => file.path);
  }
  stopWatching(folder);
}, 15_000);

test("what changes as another folder's watch begins or ends is listed", async () => {
  const { folder, home, write, list } = repository("one");
  const other = repository("two");
  await Bun.sleep(150);
  await watching(folder, home);
  const missing: string[] = [];
  for (let round = 0; round < 4; round++) {
    await list();
    // In a folder that is there: a new one would be told of as a whole.
    const names = Array.from({ length: 30 }, (_, i) => `src/${round}-${i}.txt`);
    for (const name of names) {
      write(name, "x\n");
      await Bun.sleep(1);
    }
    watchFolder(other.folder, other.home, () => {})();
    await Bun.sleep(150);
    await settled(folder);
    const listed = new Set((await list()).files.map((file) => file.path));
    missing.push(...names.filter((name) => !listed.has(name)));
    // The other one's watch ends by itself, 5 s after its last client.
    stopWatching(other.folder);
  }
  expect(missing).toEqual([]);
  stopWatching(folder);
}, 30_000);

test("packages that git does not ignore are listed as they are", async () => {
  const { folder, home, write, list } = repository("packages");
  write("node_modules/a/i.js", "1\n");
  await Bun.sleep(150);
  await watching(folder, home);
  await list();
  write("node_modules/a/i.js", "1\n2\n");
  write("node_modules/b/i.js", "1\n");
  await settled(folder);
  const { files } = await list();
  expect(files.map(({ path, added }) => [path, added])).toEqual([
    ["node_modules/a/i.js", 2],
    ["node_modules/b/i.js", 1],
    ["out-of-it", 1],
  ]);
  stopWatching(folder);
});

test("a second client that asks right after the first is given the same list", async () => {
  const { folder, home, write, list } = repository("shared");
  await Bun.sleep(150);
  await watching(folder, home);
  await list();
  write("a.txt", "new\n");
  await settled(folder);
  const first = await list();
  expect(await list()).toBe(first);
  stopWatching(folder);
});

test("a watch that ends while a list waits leaves each file once in it", async () => {
  const { folder, home, write, list } = repository("ending");
  await Bun.sleep(150);
  await watching(folder, home);
  write("a.txt", "new\n");
  write("b.txt", "new\n");
  await settled(folder);
  await list();
  write("a.txt", "newer\n");
  await settled(folder);
  const listing = list();
  stopWatching(folder);
  expect((await listing).files.map((file) => file.path)).toEqual(["a.txt", "b.txt", "out-of-it"]);
});

test("completion lists a watched folder again only after something in it changed", async () => {
  const { folder, home, write } = repository("files");
  await Bun.sleep(150);
  await watching(folder, home);
  expect((await filesOf(folder, home, "deep")).files).toEqual(["src/deep/three.ts"]);
  write("src/deep/four.ts", "x\n");
  await settled(folder);
  expect((await filesOf(folder, home, "deep")).files).toEqual(["src/deep/four.ts", "src/deep/three.ts"]);
  stopWatching(folder);
});

test("completion does not give a list of an earlier watch", async () => {
  const { folder, home, write } = repository("again");
  await Bun.sleep(150);
  await watching(folder, home);
  expect((await filesOf(folder, home, "new")).files).toEqual([]);
  stopWatching(folder);
  write("src/deep/new.ts", "x\n");
  await Bun.sleep(150);
  await watching(folder, home);
  expect((await filesOf(folder, home, "new")).files).toEqual(["src/deep/new.ts"]);
  stopWatching(folder);
});
