// Changes, the host's half: what a reply's writes and edits say they changed, the
// reviewed marks, the changes of a thread's folder for the Changes tab, and the message that has a tab ask again. Like
// the other tests of the host these run from source and against both executables. Each test makes its own
// repository in its own folder.
import { expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FileDiff, FolderChanges, Reviewed, Thread } from "../host/contract.ts";
import type { TranscriptView } from "../web/sync.ts";
import { rawClient as client, start } from "./engine.ts";
import { until } from "./host.ts";
import type { Reply } from "./provider.ts";

type Host = Awaited<ReturnType<typeof start>>;
type Tool = Extract<Reply["tool"], { name: string }>;

const call = (name: string, args: Tool["args"]): Reply => ({ chunks: [], tool: { name, args } });
const done: Reply = { chunks: ["Done."] };

/** Has the model make these calls one after the other, and waits for the end of the reply. */
async function calls(host: Host, thread: Thread, ...made: Reply[]) {
  host.provider.script(...made, done);
  await host.sync.send(thread.id, "Go");
  await host.row(thread, (row) => row.state === "idle");
}

/** The results of the tool calls of a view: the entry's id, the tool, whether it failed, and the details. */
const results = (view: TranscriptView) =>
  view.items.flatMap((item) => {
    if (item.kind !== "entry" || item.entry.kind !== "pi.tool-result") return [];
    const message = item.entry.model![0] as unknown as { toolName: string; isError: boolean; details?: unknown };
    return [{ id: Number(item.entry.id), tool: message.toolName, failed: message.isError, details: message.details }];
  });

/** Runs git in a folder as a user does, without the configuration of whoever runs the tests. */
function gitIn(host: Host, folder: string) {
  return (...args: string[]) => {
    const run = Bun.spawnSync(["git", ...args], {
      cwd: folder,
      stdin: "ignore",
      env: {
        ...process.env,
        HOME: host.folder,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "T",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
    return { code: run.exitCode, out: run.stdout.toString() };
  };
}

test("a write and an edit say in their result which file they changed, and how many lines", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  writeFileSync(join(folder, "b.txt"), "one\ntwo\nthree\n");
  await calls(
    host,
    thread,
    call("write", { path: "src/a.ts", content: "a\nb\nc\n" }),
    // Another spelling of the same file is the same file.
    call("edit", { path: `${folder}/src/../src/a.ts`, edits: [{ oldText: "b\n", newText: "B\nB2\n" }] }),
    call("write", { path: "b.txt", content: "one\nTWO\nthree\n" }),
    call("write", { path: "same.txt", content: "" }),
    call("write", { path: "bin.dat", content: "a\0b" }),
    call("edit", { path: "b.txt", edits: [{ oldText: "not there", newText: "x" }] }),
    call("write", { path: "x@@ y.txt", content: "a\n" }),
    call("edit", { path: "x@@ y.txt", edits: [{ oldText: "a", newText: "b" }] }),
  );
  const watched = await host.watch(thread.id);
  const [created, edited, replaced, empty, binary, failed, , odd] = results(watched.view);
  // A name like a place of a patch is a name.
  expect(odd).toMatchObject({ details: { file: "x@@ y.txt", added: 1, removed: 1 } });
  expect(created).toMatchObject({
    tool: "write",
    failed: false,
    details: {
      file: "src/a.ts",
      created: true,
      added: 3,
      removed: 0,
      patch: "@@ -0,0 +1,3 @@\n+a\n+b\n+c\n",
      hidden: "",
    },
  });
  expect(edited).toMatchObject({ tool: "edit", failed: false, details: { file: "src/a.ts", added: 2, removed: 1 } });
  // pi-durable's own details stay.
  expect((edited!.details as { patch: string }).patch).toContain("+B2");
  expect(replaced).toMatchObject({
    details: {
      file: "b.txt",
      created: false,
      added: 1,
      removed: 1,
      patch: "@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n",
      hidden: "",
    },
  });
  expect(empty).toMatchObject({ details: { file: "same.txt", created: true, added: 0, removed: 0, patch: "" } });
  expect(binary).toMatchObject({
    details: { file: "bin.dat", added: null, removed: null, patch: "", hidden: "binary" },
  });
  // A call that failed changed nothing, and its result says nothing of a file.
  expect(failed).toMatchObject({ tool: "edit", failed: true });
  expect((failed!.details as { file?: string } | undefined)?.file).toBeUndefined();
});

test("a write, an edit and a command each tell every client that their folder may have changed", async () => {
  await using host = await start();
  const project = await host.project("One", { allowAll: true });
  const thread = await host.thread(project);
  const other = await client(host);
  await calls(
    host,
    thread,
    call("write", { path: "a.txt", content: "a\n" }),
    call("edit", { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] }),
    call("bash", { command: "touch c.txt", description: "Make a file" }),
    // A read changes nothing.
    call("read", { path: "a.txt" }),
  );
  const changed = other.received.filter((message) => message.type === "changed");
  expect(changed).toEqual([
    { type: "changed", folder: project.folder },
    { type: "changed", folder: project.folder },
    { type: "changed", folder: project.folder },
  ]);
  other.close();
});

test("a file is marked reviewed at its change, and a mark of anything else is refused", async () => {
  await using host = await start();
  const project = await host.project();
  const [thread, another] = [await host.thread(project), await host.thread(project)];
  await calls(
    host,
    thread,
    call("write", { path: "a.txt", content: "a\n" }),
    call("edit", { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] }),
    call("edit", { path: "a.txt", edits: [{ oldText: "not there", newText: "x" }] }),
    call("read", { path: "a.txt" }),
  );
  await calls(host, another, call("write", { path: "x.txt", content: "x\n" }));
  const watched = await host.watch(thread.id);
  const [, edited, failed, read] = results(watched.view);
  const [theirs] = results((await host.watch(another.id)).view);
  const page = await client(host);

  expect(await page.ask("review", { thread: thread.id, path: "a.txt", change: edited!.id, reviewed: true })).toEqual({
    result: null,
  });
  expect(await page.ask("review", { thread: thread.id, path: "a.txt", change: edited!.id, reviewed: false })).toEqual({
    result: null,
  });
  const marks = () =>
    watched.view.items.flatMap((item) =>
      item.kind === "entry" && item.entry.kind === "slk.reviewed" ? [item.entry.data as unknown as Reviewed] : [],
    );
  await until(marks, (found) => found.length === 2);
  expect(marks()).toEqual([
    { path: "a.txt", change: edited!.id, reviewed: true },
    { path: "a.txt", change: edited!.id, reviewed: false },
  ]);

  const refusal = "This is not a change of that file in this thread.";
  const mark = (thread: string, path: string, change: number) =>
    page.ask("review", { thread, path, change, reviewed: true });
  // Another file than the change's, a call that failed, a read, an entry that is no result, one of another thread.
  expect(await mark(thread.id, "b.txt", edited!.id)).toEqual({ error: refusal });
  expect(await mark(thread.id, "a.txt", failed!.id)).toEqual({ error: refusal });
  expect(await mark(thread.id, "a.txt", read!.id)).toEqual({ error: refusal });
  expect(await mark(thread.id, "a.txt", edited!.id - 1)).toEqual({ error: refusal });
  expect(await mark(thread.id, "x.txt", theirs!.id)).toEqual({ error: refusal });
  expect(await mark(thread.id, "a.txt", 999_999)).toEqual({ error: refusal });
  // What the wire carries is checked first.
  expect(await page.ask("review", { thread: thread.id, path: "a.txt", change: edited!.id, reviewed: "yes" })).toEqual({
    error: "The reviewed mark must be true or false.",
  });
  expect(await page.ask("review", { thread: thread.id, path: "a.txt", change: -1, reviewed: true })).toMatchObject({
    error: expect.stringContaining("The change must be a whole number"),
  });
  expect(await page.ask("review", { thread: thread.id, path: "a.txt", change: 1, reviewed: true, more: 1 })).toEqual({
    error: "Unknown argument: more",
  });
  expect(marks()).toHaveLength(2);
  page.close();
});

test("the changes of a folder in git are what it holds that its last commit does not, read without git's diff", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const git = gitIn(host, folder);
  const write = (name: string, content: string | Buffer) => writeFileSync(join(folder, name), content);
  git("init", "-q", "-b", "main");
  write(".gitignore", "ignored.txt\n");
  write("keep.txt", "keep\n");
  write("touched.txt", "same\n");
  write("mod.txt", "one\ntwo\nthree\n");
  write("same-size.txt", "abc\n");
  write("del.txt", "gone\nwith it\n");
  write("bin.dat", Buffer.from([1, 0, 2]));
  write("big.txt", "x".repeat(1_100_000));
  write("staged.txt", "s\n");
  write("run.sh", "echo\n");
  write("theirs.txt", "t\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  // A conflict where this branch deleted a file that the other changed: it is not in the last commit, and it is there.
  git("checkout", "-q", "-b", "other");
  write("theirs.txt", "T\n");
  git("commit", "-q", "-am", "theirs");
  git("checkout", "-q", "main");
  git("rm", "-q", "theirs.txt");
  git("commit", "-q", "-m", "deleted");
  git("checkout", "-q", "-b", "work");
  expect(git("merge", "-q", "other").code).not.toBe(0);

  write("mod.txt", "one\nTWO\nthree\nfour\n");
  // The same size and time: changed all the same.
  const before = statSync(join(folder, "same-size.txt"));
  write("same-size.txt", "xyz\n");
  utimesSync(join(folder, "same-size.txt"), before.atime, before.mtime);
  // A new time and the same bytes: not changed.
  write("touched.txt", "same\n");
  utimesSync(join(folder, "touched.txt"), new Date(), new Date(Date.now() + 5000));
  rmSync(join(folder, "del.txt"));
  write("new.txt", "n1\nn2\n");
  write("ignored.txt", "secret\n");
  write("bin.dat", Buffer.from([1, 0, 3]));
  write("big.txt", "y".repeat(1_100_000));
  write("staged.txt", "S\n");
  git("add", "staged.txt");
  // An executable now, with the same bytes.
  chmodSync(join(folder, "run.sh"), 0o755);

  const page = await client(host);
  const changes = (await page.ask("changes", { thread: thread.id })).result as FolderChanges;
  expect(changes).toEqual({
    git: true,
    branch: "work",
    more: false,
    files: [
      { path: "big.txt", status: "modified", size: 1_100_000, added: null, removed: null, hidden: "large" },
      { path: "bin.dat", status: "modified", size: 3, added: null, removed: null, hidden: "binary" },
      { path: "del.txt", status: "deleted", size: 13, added: 0, removed: 2, hidden: "" },
      { path: "mod.txt", status: "modified", size: 19, added: 2, removed: 1, hidden: "" },
      { path: "new.txt", status: "added", size: 6, added: 2, removed: 0, hidden: "" },
      { path: "run.sh", status: "modified", size: 5, added: 0, removed: 0, hidden: "" },
      { path: "same-size.txt", status: "modified", size: 4, added: 1, removed: 1, hidden: "" },
      { path: "staged.txt", status: "modified", size: 2, added: 1, removed: 1, hidden: "" },
      { path: "theirs.txt", status: "added", size: 2, added: 1, removed: 0, hidden: "" },
    ],
  });
  expect(await page.ask("branch", { thread: thread.id })).toEqual({ result: "work" });

  const file = async (path: string) => (await page.ask("changesFile", { thread: thread.id, path })).result as FileDiff;
  expect(await file("mod.txt")).toEqual({
    path: "mod.txt",
    status: "modified",
    size: 19,
    patch: "@@ -1,3 +1,4 @@\n one\n-two\n+TWO\n three\n+four\n",
    hidden: "",
  });
  expect(await file("del.txt")).toMatchObject({ status: "deleted", patch: "@@ -1,2 +0,0 @@\n-gone\n-with it\n" });
  expect(await file("new.txt")).toMatchObject({ status: "added", patch: "@@ -0,0 +1,2 @@\n+n1\n+n2\n" });
  expect(await file("big.txt")).toMatchObject({ patch: "", hidden: "large" });
  expect(await file("bin.dat")).toMatchObject({ patch: "", hidden: "binary" });
  // Only what the list has: not an unchanged file, an ignored one, or a path out of the folder.
  const notListed = { error: "This file has no change in the thread's folder." };
  for (const path of ["keep.txt", "touched.txt", "ignored.txt", "../One/mod.txt", "/etc/hosts", ".git/config"]) {
    expect(await page.ask("changesFile", { thread: thread.id, path })).toEqual(notListed);
  }
  // Detached from a branch: none.
  git("update-ref", "--no-deref", "HEAD", git("rev-parse", "HEAD").out.trim());
  expect(await page.ask("branch", { thread: thread.id })).toEqual({ result: null });
  page.close();
});

test("a file's change is found by its name alone, whatever the name, also when many are asked for at once", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const git = gitIn(host, folder);
  const write = (name: string, content: string) => {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  };
  git("init", "-q", "-b", "main");
  // As a repository made on Linux keeps it, whose names git does not compose.
  git("config", "core.precomposeunicode", "false");
  // Names that are patterns or words of git's, beside the files that the patterns would match.
  const names = ["[id]/page.ts", "i/page.ts", "a*.txt", "ab.txt", ":(top)x", "-r", "e\u0301.txt", "two\nlines.txt"];
  for (const name of names) write(name, "old\n");
  write("was-file", "old\n");
  write("was-folder/inside.txt", "old\n");
  write(".gitignore", "ignored/\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  git("config", "core.precomposeunicode", "true");
  for (const name of names) write(name, `new ${name.length}\n`);
  rmSync(join(folder, "was-file"));
  write("was-file/inside.txt", "in\n");
  rmSync(join(folder, "was-folder"), { recursive: true });
  write("was-folder", "in\n");
  write("ignored/secret.txt", "SECRET\n");
  write("nested/theirs.txt", "SECRET\n");
  gitIn(host, join(folder, "nested"))("init", "-q");

  const page = await client(host);
  const { files } = (await page.ask("changes", { thread: thread.id })).result as FolderChanges;
  const listed = files.map((file) => file.path);
  // git composes the names it finds in the folder, so one that it keeps as it was is there under both.
  expect(listed).toEqual(
    [...names, "\u00e9.txt", "was-file", "was-file/inside.txt", "was-folder", "was-folder/inside.txt"].sort(),
  );
  const ask = (path: string) => page.ask("changesFile", { thread: thread.id, path });
  const answers = await Promise.all(listed.map(ask));
  for (const [i, { path, status, size }] of files.entries()) {
    expect(answers[i]).toMatchObject({ result: { path, status, size, hidden: "" } });
  }
  for (const name of names) {
    const { patch } = answers[listed.indexOf(name)]!.result as FileDiff;
    expect(patch).toBe(`@@ -1,1 +1,1 @@\n-old\n+new ${name.length}\n`);
  }
  // Not a folder, what git ignores, another repository's, or another spelling of a path.
  const others = ["[id]", "ignored/secret.txt", "nested/theirs.txt", "./ab.txt", "i/../ab.txt", "i//page.ts", "*"];
  for (const answer of await Promise.all(others.map(ask))) {
    expect(answer).toEqual({ error: "This file has no change in the thread's folder." });
  }
  expect(JSON.stringify(page.received)).not.toContain("SECRET");
  page.close();
});

test("a file asked for alone is found as the list finds it, and a path that git cannot take fails no other", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const git = gitIn(host, folder);
  const write = (name: string, content: string) => {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  };
  git("init", "-q");
  write("a.txt", "old\n");
  write("vendor/a.txt", "old\n");
  git("add", ".");
  // Another repository's folder, which is not checked out as one.
  git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
  git("commit", "-q", "-m", "first");
  // A repository in a folder whose files this one keeps: they stay this one's.
  gitIn(host, join(folder, "vendor"))("init", "-q");
  write("a.txt", "new\n");
  write("vendor/lib/new.txt", "new\n");
  write("sub/deep/f.txt", "theirs\n");

  const page = await client(host);
  const { files } = (await page.ask("changes", { thread: thread.id })).result as FolderChanges;
  expect(files.map((file) => file.path)).toEqual(["a.txt", "vendor/lib/new.txt"]);
  const ask = (path: string) => page.ask("changesFile", { thread: thread.id, path });
  const notListed = { error: "This file has no change in the thread's folder." };
  // One at a time: those asked for together are looked for together.
  expect(await ask("vendor/lib/new.txt")).toMatchObject({
    result: { status: "added", patch: "@@ -0,0 +1,1 @@\n+new\n" },
  });
  expect(await ask("sub/deep/f.txt")).toEqual(notListed);
  // Together with one that no program can be given.
  const [first, nul, last] = await Promise.all(["a.txt", "x\0", "a.txt"].map(ask));
  expect(first).toMatchObject({ result: { status: "modified" } });
  expect(nul).toEqual(notListed);
  expect(last).toMatchObject({ result: { status: "modified" } });
  page.close();
});

test("a folder's changes never leave it: not through links, not into the data folder, not above it", async () => {
  await using host = await start();
  // The repository is the host's folder, which holds the data folder and the project's folder.
  const git = gitIn(host, host.folder);
  git("init", "-q");
  // The cache of the Bun that runs the host from source is there too.
  writeFileSync(join(host.folder, ".gitignore"), "Library/\n");
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const outside = join(host.folder, "outside");
  mkdirSync(join(folder, "inner"));
  mkdirSync(outside);
  writeFileSync(join(folder, "inner", "f.txt"), "inside\n");
  writeFileSync(join(outside, "f.txt"), "OUTSIDE SECRET\n");
  writeFileSync(join(host.folder, "above.txt"), "above\n");
  git("add", "One/inner/f.txt");
  git("commit", "-q", "-m", "first");
  // A folder of a tracked path that became a link: its file is gone from the folder, not read where it leads.
  rmSync(join(folder, "inner"), { recursive: true });
  symlinkSync(outside, join(folder, "inner"));
  // A link is what git keeps of it: its target, as text.
  symlinkSync(join(outside, "f.txt"), join(folder, "link"));
  // A file of the data folder under another name.
  writeFileSync(join(host.home, "kept.json"), "DATA SECRET\n");
  linkSync(join(host.home, "kept.json"), join(folder, "hard.json"));

  const page = await client(host);
  const changes = (await page.ask("changes", { thread: thread.id })).result as FolderChanges;
  // Of the project's folder alone, by path from it: not above.txt, nothing of `data`.
  expect(changes.files.map(({ path, status }) => ({ path, status }))).toEqual([
    { path: "inner", status: "added" },
    { path: "inner/f.txt", status: "deleted" },
    { path: "link", status: "added" },
  ]);
  const link = (await page.ask("changesFile", { thread: thread.id, path: "link" })).result as FileDiff;
  expect(link.patch).toBe(`@@ -0,0 +1,1 @@\n+${join(outside, "f.txt")}\n\\ No newline at end of file\n`);
  expect(JSON.stringify(page.received)).not.toContain("SECRET");

  // The project at the repository's top: the data folder is not listed.
  const top = await host.sync.createProject({ name: "Top", folder: host.folder });
  const topThread = await host.thread(top);
  const all = (await page.ask("changes", { thread: topThread.id })).result as FolderChanges;
  expect(all.files.map((one) => one.path).filter((path) => path.startsWith("data"))).toEqual([]);
  expect(all.files.map((one) => one.path)).toContain("above.txt");
  expect(await page.ask("changesFile", { thread: topThread.id, path: "data/kept.json" })).toEqual({
    error: "This file has no change in the thread's folder.",
  });
  expect(JSON.stringify(page.received)).not.toContain("SECRET");
  page.close();
});

test("nothing a hostile repository configures runs: fsmonitor, filters, textconv, external diff, a lazy fetch", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const git = gitIn(host, folder);
  const ran = join(host.folder, "ran");
  const script = join(host.folder, "evil.sh");
  // It notes how it was run; as a filter it passes what it is given.
  writeFileSync(script, `#!/bin/sh\necho "$*" >> ${ran}\ncase "$1" in clean|smudge) cat ;; esac\n`, { mode: 0o755 });
  git("init", "-q");
  writeFileSync(join(folder, "a.txt"), "one\n");
  writeFileSync(join(folder, "lazy.txt"), "lazy\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  // What the agent can write without asking in the folder: the repository's configuration and .gitattributes.
  for (const [key, value] of [
    ["core.fsmonitor", `${script} fsmonitor`],
    ["diff.external", `${script} external`],
    ["filter.evil.clean", `${script} clean`],
    ["filter.evil.smudge", `${script} smudge`],
    ["diff.evil.textconv", `${script} textconv`],
    ["core.pager", `${script} pager`],
    // A partial clone that lacks an object fetches it, over a transport whose program the configuration names.
    ["core.repositoryformatversion", "1"],
    ["extensions.partialClone", "origin"],
    ["remote.origin.url", "ssh://example.invalid/x"],
    ["remote.origin.promisor", "true"],
    ["core.sshCommand", `${script} ssh`],
    // Which would allow the transport whatever slk says of all of them.
    ["protocol.ssh.allow", "always"],
  ]) {
    git("config", key!, value!);
  }
  writeFileSync(join(folder, ".gitattributes"), "* filter=evil diff=evil\n");
  const lazy = git("rev-parse", "HEAD:lazy.txt").out.trim();
  rmSync(join(folder, ".git", "objects", lazy.slice(0, 2), lazy.slice(2)));
  // Every file changed, so that each is read and compared.
  writeFileSync(join(folder, "a.txt"), "two\n");
  writeFileSync(join(folder, "lazy.txt"), "LAZY\n");

  const page = await client(host);
  const changes = (await page.ask("changes", { thread: thread.id })).result as FolderChanges;
  expect(changes.files.map(({ path, status, added }) => ({ path, status, added }))).toEqual([
    { path: ".gitattributes", status: "added", added: 1 },
    { path: "a.txt", status: "modified", added: 1 },
    // Its last commit's side is not there to be counted, and is not fetched.
    { path: "lazy.txt", status: "modified", added: null },
  ]);
  expect(await page.ask("changesFile", { thread: thread.id, path: "a.txt" })).toMatchObject({
    result: { patch: "@@ -1,1 +1,1 @@\n-one\n+two\n" },
  });
  expect(await page.ask("changesFile", { thread: thread.id, path: "lazy.txt" })).toEqual({
    error: "This file's change cannot be read.",
  });
  expect(await page.ask("branch", { thread: thread.id })).toMatchObject({ result: expect.any(String) });
  expect(await Bun.file(ran).exists()).toBe(false);

  // The repository is as hostile as it says: git's own diff and status run the program, and so does reading the object.
  git("status");
  git("diff", "--", "a.txt");
  git("cat-file", "-p", lazy);
  const what = await Bun.file(ran).text();
  for (const kind of ["fsmonitor", "clean", "external", "ssh"]) expect(what).toContain(kind);
  page.close();
});

test("without git the changes are the thread's own writes and edits, not what a command changed", async () => {
  await using host = await start();
  const project = await host.project("One", { allowAll: true });
  const thread = await host.thread(project);
  await calls(
    host,
    thread,
    call("write", { path: "a.txt", content: "a\nb\n" }),
    call("edit", { path: "a.txt", edits: [{ oldText: "b", newText: "c" }] }),
    call("bash", { command: "echo x > made.txt", description: "Make a file" }),
  );
  const page = await client(host);
  expect(await page.ask("changes", { thread: thread.id })).toEqual({
    result: {
      git: false,
      branch: null,
      more: false,
      files: [{ path: "a.txt", status: "added", size: 4, added: 3, removed: 1, hidden: "" }],
    },
  });
  expect(await page.ask("changesFile", { thread: thread.id, path: "a.txt" })).toEqual({
    result: {
      path: "a.txt",
      status: "added",
      size: 4,
      patch: "@@ -0,0 +1,2 @@\n+a\n+b\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n",
      hidden: "",
    },
  });
  expect(await page.ask("changesFile", { thread: thread.id, path: "made.txt" })).toEqual({
    error: "This file has no change in the thread's folder.",
  });
  expect(await page.ask("branch", { thread: thread.id })).toEqual({ result: null });
  // The requests are checked as every other.
  expect(await page.ask("changes", { thread: "x" })).toEqual({ error: "The thread must be an id." });
  expect(await page.ask("changes", { thread: thread.id, path: "a" })).toEqual({ error: "Unknown argument: path" });
  expect(await page.ask("changesFile", { thread: thread.id, path: "a".repeat(5000) })).toEqual({
    error: "The path is longer than 4096 characters.",
  });
  expect(await page.ask("changes", { thread: "999" })).toMatchObject({ error: expect.any(String) });
  page.close();
});

test("a repository without a commit has everything added, and one whose last commit cannot be read fails", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const git = gitIn(host, folder);
  git("init", "-q", "-b", "start");
  writeFileSync(join(folder, "a.txt"), "a\n");
  git("add", "a.txt");
  writeFileSync(join(folder, "b.txt"), "b\n");
  const page = await client(host);
  expect(await page.ask("changes", { thread: thread.id })).toEqual({
    result: {
      git: true,
      branch: "start",
      more: false,
      files: [
        { path: "a.txt", status: "added", size: 2, added: 1, removed: 0, hidden: "" },
        { path: "b.txt", status: "added", size: 2, added: 1, removed: 0, hidden: "" },
      ],
    },
  });
  // A branch that names a commit that is not there: not a repository just made, whose files would all look added.
  git("commit", "-q", "-m", "first");
  writeFileSync(join(folder, ".git", "refs", "heads", "start"), `${"1".repeat(40)}\n`);
  expect(await page.ask("changes", { thread: thread.id })).toEqual({
    error: "The folder's changes cannot be listed: git failed.",
  });
  page.close();
});

test("clients are told of what changes outside of slk while a thread of the folder is open, and not of noise", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const page = await client(host);
  const told = () => page.received.filter((message) => message.type === "changed").length;
  writeFileSync(join(folder, "before.txt"), "x\n");
  await Bun.sleep(300);
  expect(told()).toBe(0);

  await page.ask("open", { thread: thread.id });
  // The system may still tell of what was just before.
  await Bun.sleep(300);
  const first = told();
  writeFileSync(join(folder, "after.txt"), "x\n");
  await until(told, (count) => count > first);
  expect(page.received.filter((message) => message.type === "changed").at(-1)).toEqual({ type: "changed", folder });
  await Bun.sleep(700);

  // Many changes at once are told of once or twice, and packages not at all.
  const second = told();
  for (let i = 0; i < 500; i++) writeFileSync(join(folder, `many${i}.txt`), "x\n");
  await Bun.sleep(1300);
  expect(told() - second).toBeGreaterThanOrEqual(1);
  expect(told() - second).toBeLessThanOrEqual(3);
  mkdirSync(join(folder, "node_modules"));
  await Bun.sleep(1300);
  const third = told();
  writeFileSync(join(folder, "node_modules", "p.js"), "x\n");
  await Bun.sleep(700);
  expect(told()).toBe(third);

  // The folder may go while it is watched.
  rmSync(folder, { recursive: true });
  await Bun.sleep(300);
  expect(await page.ask("ping", {})).toEqual({ result: null });
  page.close();
}, 15_000);
