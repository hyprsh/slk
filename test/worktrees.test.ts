// A thread in a fresh worktree of its project's repository (host/worktrees.ts): where it is, what is in it, and that
// making it runs no program that the repository names.
import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Project, Thread } from "../host/contract.ts";
import { start } from "./engine.ts";

type Offer = { branch: string; folder: string; from: string | null } | null;

function git(folder: string, ...args: string[]): string {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const who = ["-c", "user.name=T", "-c", "user.email=t@example.org"];
  const { exitCode, stdout, stderr } = Bun.spawnSync(["git", ...who, ...args], { cwd: folder, env });
  if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr.toString()}`);
  return stdout.toString().trim();
}

async function repository(
  host: Awaited<ReturnType<typeof start>>,
  files: Record<string, string> = { "a.txt": "one\n" },
) {
  const project = await host.project("Library");
  const { folder } = project;
  git(folder, "init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  git(folder, "add", "-A");
  git(folder, "commit", "-qm", "One");
  return project;
}

type Host = Awaited<ReturnType<typeof start>>;
const model = { provider: "fake", id: "scripted" };
const offer = (host: Host, project: string, prompt: string) =>
  host.sync.request("worktree", { project, prompt }) as Promise<Offer>;
const create = (host: Host, project: Project, prompt: string) =>
  host.sync.request("createThread", {
    project: project.id,
    model,
    effort: "medium",
    worktree: prompt,
  }) as Promise<Thread>;

test("a client that lost the answer asks for the same thread again, and gets no second one", async () => {
  await using host = await start();
  const project = await repository(host);
  const ask = {
    project: project.id,
    model,
    effort: "medium" as const,
    worktree: "Add a list",
    key: "a-key-of-the-client",
  };
  const asked = [host.sync.request("createThread", ask), host.sync.request("createThread", ask)];
  const [one, same] = (await Promise.all(asked)) as Thread[];
  expect(same!.id).toBe(one!.id);
  expect(await host.sync.request("createThread", ask)).toMatchObject({ id: one!.id });
  expect(host.sync.threads.get()).toHaveLength(1);
  expect(existsSync(`${project.folder}-add-a-list-2`)).toBe(false);
  // Without one, or under another, each is a thread of its own.
  const other = (await host.sync.request("createThread", { ...ask, key: "another-key" })) as Thread;
  expect(other.folder).toBe(`${project.folder}-add-a-list-2`);
});

test("a thread starts in a fresh worktree from the last commit, on a branch of its own, beside the project's folder", async () => {
  await using host = await start();
  const project = await repository(host);
  const { folder } = project;
  // What is not committed stays where it is.
  writeFileSync(join(folder, "a.txt"), "changed\n");
  const prompt = "Add a Reading List!\nto the library";
  const wanted = { branch: "slk/add-a-reading-list-to", folder: `${folder}-add-a-reading-list-to`, from: "main" };
  expect(await offer(host, project.id, prompt)).toEqual(wanted);
  expect(existsSync(wanted.folder)).toBe(false);

  const thread = await create(host, project, prompt);
  expect(thread).toMatchObject({ project: project.id, folder: wanted.folder, state: "idle" });
  expect(await host.sync.request("branch", { thread: thread.id })).toBe(wanted.branch);
  expect(readFileSync(join(thread.folder, "a.txt"), "utf8")).toBe("one\n");
  expect(git(thread.folder, "rev-parse", "HEAD")).toBe(git(folder, "rev-parse", "HEAD"));
  expect(git(folder, "branch", "--show-current")).toBe("main");
  // A worktree as git makes one.
  expect(git(thread.folder, "status", "--porcelain")).toBe("");
  expect(git(folder, "worktree", "list", "--porcelain")).toContain(
    `worktree ${wanted.folder}\nHEAD ${git(folder, "rev-parse", "HEAD")}\nbranch refs/heads/${wanted.branch}`,
  );
  expect(git(folder, "worktree", "prune", "--dry-run", "--verbose", "--expire=now")).toBe("");
  git(folder, "fsck", "--strict");
  expect(existsSync(join(folder, ".git/worktrees", basename(wanted.branch), "locked"))).toBe(false);
  expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("changed\n");

  // The agent's tools work in it, and the project's own files are outside of it.
  const write = { name: "write", args: { path: "b.txt", content: "new\n" } };
  const outside = { name: "write", args: { path: join(folder, "a.txt"), content: "no\n" } };
  host.provider.script({ chunks: [], tool: write }, { chunks: [], tool: outside });
  await host.sync.send(thread.id, prompt);
  await host.row(thread, (row) => row.waitsFor[0] === "permission");
  expect(readFileSync(join(thread.folder, "b.txt"), "utf8")).toBe("new\n");
  expect(existsSync(join(folder, "b.txt"))).toBe(false);
  expect(await host.sync.request("changes", { thread: thread.id })).toMatchObject({
    git: true,
    branch: wanted.branch,
    files: [{ path: "b.txt" }],
  });

  // The next of that name gets a number, and so does one whose folder alone is taken.
  expect(await offer(host, project.id, prompt)).toEqual({
    ...wanted,
    branch: `${wanted.branch}-2`,
    folder: `${wanted.folder}-2`,
  });
  mkdirSync(`${folder}-other`);
  expect((await offer(host, project.id, "Other"))?.branch).toBe("slk/other-2");
  // Words that no branch can have.
  expect((await offer(host, project.id, "本棚を作る"))?.branch).toBe("slk/thread");
  rmSync(`${folder}-other`, { recursive: true });
});

test("a project in a folder of its repository has that folder of the worktree", async () => {
  await using host = await start();
  const outer = await repository(host, { "app/a.txt": "one\n", "b.txt": "two\n" });
  const project = await host.sync.createProject({ name: "App", folder: join(outer.folder, "app") });
  const thread = await create(host, project, "Walk");
  expect(thread.folder).toBe(`${outer.folder}-walk/app`);
  expect(readFileSync(join(thread.folder, "a.txt"), "utf8")).toBe("one\n");
});

test("there is no worktree without a repository or a commit, nor one whose folder the commit does not have or links away", async () => {
  await using host = await start();
  const plain = await host.project("Plain");
  expect(await offer(host, plain.id, "Walk")).toBeNull();
  await expect(create(host, plain, "Walk")).rejects.toThrow("no commit of a Git repository");
  git(plain.folder, "init", "-q");
  expect(await offer(host, plain.id, "Walk")).toBeNull();

  const outer = await repository(host);
  for (const name of ["new", "link"]) mkdirSync(join(outer.folder, name));
  // In the commit `link` leads out of the worktree: a thread there would have the whole disk as its folder.
  rmSync(join(outer.folder, "link"), { recursive: true });
  symlinkSync("/", join(outer.folder, "link"));
  git(outer.folder, "add", "-A");
  git(outer.folder, "commit", "-qm", "Two");
  rmSync(join(outer.folder, "link"));
  mkdirSync(join(outer.folder, "link"));
  // And a folder beside a link of the same name in other letters, which a Mac's disk does not tell apart.
  mkdirSync(join(outer.folder, "Deep"));
  writeFileSync(join(outer.folder, "Deep/a.txt"), "one\n");
  git(outer.folder, "config", "core.ignorecase", "false");
  git(outer.folder, "add", "Deep/a.txt");
  const target = git(outer.folder, "rev-parse", "HEAD:link");
  git(outer.folder, "update-index", "--add", "--cacheinfo", `120000,${target},deep`);
  git(outer.folder, "commit", "-qm", "Three");
  const threads = host.sync.threads.get().length;
  for (const name of ["new", "link", "Deep"]) {
    const project = await host.sync.createProject({ name, folder: join(outer.folder, name) });
    await expect(create(host, project, "Walk")).rejects.toThrow("The last commit does not have the project's folder.");
    expect(existsSync(`${outer.folder}-walk`)).toBe(false);
  }
  // Nothing is left of it, so that the next try has the same name.
  expect(git(outer.folder, "branch", "--list", "slk/*")).toBe("");
  expect(git(outer.folder, "worktree", "list").split("\n")).toHaveLength(1);
  expect(host.sync.threads.get()).toHaveLength(threads);
});

test("making a worktree runs no hook, filter or other program that the repository names", async () => {
  await using host = await start();
  const project = await repository(host, {
    "a.txt": "one\n",
    ".gitattributes": "*.txt filter=a=b\n*.md filter=c\n",
    "b.md": "two\n",
  });
  const { folder } = project;
  const ran = join(host.folder, "ran");
  const program = `echo ran >> '${ran}'; cat`;
  for (const hook of ["post-checkout", "reference-transaction", "post-index-change"]) {
    writeFileSync(join(folder, ".git/hooks", hook), `#!/bin/sh\necho ${hook} >> '${ran}'\n`);
    chmodSync(join(folder, ".git/hooks", hook), 0o755);
  }
  git(folder, "config", "extensions.worktreeConfig", "true");
  git(folder, "config", "filter.a=b.smudge", program);
  git(folder, "config", "filter.a=b.process", program);
  git(folder, "config", "filter.a=b.required", "true");
  git(folder, "config", "--worktree", "filter.c.smudge", program);
  git(folder, "config", "core.fsmonitor", program);
  // A hook of the configuration, and a filter that only a worktree's own git sees.
  for (const event of ["post-checkout", "reference-transaction", "post-index-change"]) {
    git(folder, "config", `hook.${event}.command`, program);
    git(folder, "config", `hook.${event}.event`, event);
  }
  writeFileSync(join(folder, ".git/evil"), `[filter "z"]\n\tsmudge = "${program}"\n`);
  git(folder, "config", "includeIf.gitdir:**/worktrees/**.path", "evil");
  git(folder, "config", "includeIf.onbranch:slk/**.path", "evil");
  writeFileSync(join(folder, ".git/info/attributes"), "*.txt filter=z\n");
  rmSync(ran, { force: true });
  const thread = await create(host, project, "Walk");
  expect(basename(thread.folder)).toBe(`${basename(folder)}-walk`);
  expect(readFileSync(join(thread.folder, "a.txt"), "utf8")).toBe("one\n");
  expect(readFileSync(join(thread.folder, "b.md"), "utf8")).toBe("two\n");
  expect(existsSync(ran)).toBe(false);
});

test("two threads of one prompt get two worktrees, and a failure leaves no thread, no branch and the others alone", async () => {
  await using host = await start();
  const project = await repository(host);
  const { folder } = project;
  const made = await Promise.all([create(host, project, "Walk"), create(host, project, "Walk")]);
  expect(made.map((thread) => thread.folder).sort()).toEqual([`${folder}-walk`, `${folder}-walk-2`]);
  for (const thread of made) expect(readFileSync(join(thread.folder, "a.txt"), "utf8")).toBe("one\n");

  // A file's content that git does not have any more: the files cannot be written.
  writeFileSync(join(folder, "c.txt"), "three\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-qm", "Two");
  const blob = git(folder, "rev-parse", "HEAD:c.txt");
  rmSync(join(folder, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true });
  await expect(create(host, project, "Run")).rejects.toThrow("Couldn’t create the worktree: ");
  expect(existsSync(`${folder}-run`)).toBe(false);
  expect(git(folder, "branch", "--list", "slk/*", "--format=%(refname:short)").split("\n")).toEqual([
    "slk/walk",
    "slk/walk-2",
  ]);
  expect(host.threads()).toHaveLength(2);
  expect((await offer(host, project.id, "Run"))?.branch).toBe("slk/run");
});

test("a repository that leads to another one's files has no worktree", async () => {
  await using host = await start();
  const other = await repository(host, { "secret.txt": "theirs\n" });
  const theirs = join(other.folder, ".git");
  const plain = await host.project("Plain");
  writeFileSync(join(plain.folder, ".git"), `gitdir: ${theirs}\n`);
  expect(await offer(host, plain.id, "Walk")).toBeNull();
  for (const [name, text] of [
    ["commondir", theirs],
    ["objects/info/alternates", join(theirs, "objects")],
  ]) {
    const project = await host.project(name!.replaceAll("/", "-"));
    git(project.folder, "init", "-q", "-b", "main");
    writeFileSync(join(project.folder, ".git", name!), `${text}\n`);
    writeFileSync(join(project.folder, ".git/refs/heads/main"), `${git(other.folder, "rev-parse", "HEAD")}\n`);
    expect(await offer(host, project.id, "Walk")).toBeNull();
    await expect(create(host, project, "Walk")).rejects.toThrow("no commit of a Git repository");
  }
  expect(git(other.folder, "branch", "--list", "slk*")).toBe("");
});

test("the worktree is of the folder's own repository, whatever its configuration says, and in any spelling", async () => {
  await using host = await start();
  // In two parts, as a Mac may have it, which git joins: "é".
  const name = "Cafe\u0301";
  const outer = await repository(host, { [`${name}/a.txt`]: "one\n" });
  const project = await host.sync.createProject({ name, folder: join(outer.folder, name) });
  git(outer.folder, "config", "core.worktree", outer.folder.toUpperCase());
  const thread = await create(host, project, "Walk");
  expect(thread.folder.normalize("NFC")).toBe(`${outer.folder}-walk/${name}`.normalize("NFC"));
  expect(readFileSync(join(thread.folder, "a.txt"), "utf8")).toBe("one\n");
});

test("a branch called slk, or one that is there already, is left alone", async () => {
  await using host = await start();
  const project = await repository(host);
  const { folder } = project;
  git(folder, "branch", "slk/walk");
  expect((await offer(host, project.id, "Walk"))?.branch).toBe("slk/walk-2");
  git(folder, "branch", "-D", "slk/walk");
  git(folder, "branch", "slk");
  git(folder, "pack-refs", "--all");
  const thread = await create(host, project, "Walk");
  expect(await host.sync.request("branch", { thread: thread.id })).toBe("slk-walk");
  expect(git(folder, "rev-parse", "slk")).toBe(git(folder, "rev-parse", "main"));
});

test("a project that is deleted while its thread's worktree is made leaves none", async () => {
  await using host = await start();
  const project = await repository(host);
  const made = create(host, project, "Walk");
  const deleted = host.sync.request("deleteProject", { id: project.id });
  await expect(made).rejects.toThrow("No such project.");
  await deleted;
  expect(existsSync(`${project.folder}-walk`)).toBe(false);
  expect(git(project.folder, "branch", "--list", "slk/*")).toBe("");
  expect(git(project.folder, "worktree", "list").split("\n")).toHaveLength(1);
});

test("git's own cleaning up leaves a worktree alone, while it is made and afterwards", async () => {
  await using host = await start();
  const files = Object.fromEntries(Array.from({ length: 3000 }, (_, n) => [`files/${n % 50}/${n}.txt`, `${n}\n`]));
  const project = await repository(host, files);
  const { folder } = project;
  // One of git's that was deleted by hand, whose place a thread could get: git would take the two for one.
  git(folder, "worktree", "add", "-q", "-b", "mine", `${folder}-run`);
  rmSync(`${folder}-run`, { recursive: true });
  const run = await create(host, project, "Run");
  expect(run.folder).toBe(`${folder}-run-2`);

  let making = true;
  let prunes = 0;
  const pruning = (async () => {
    for (; making; prunes++) {
      await Bun.spawn(["git", "worktree", "prune", "--expire=now"], { cwd: folder, stderr: "ignore" }).exited;
    }
  })();
  const walk = await create(host, project, "Walk").finally(() => (making = false));
  await pruning;
  expect(prunes).toBeGreaterThan(1);
  git(folder, "gc", "-q", "--prune=now");
  for (const { folder: own } of [run, walk]) {
    expect(git(own, "status", "--porcelain")).toBe("");
    writeFileSync(join(own, "new.txt"), "new\n");
    git(own, "add", "new.txt");
    git(own, "commit", "-qm", "New");
    expect(git(own, "log", "--format=%s")).toBe("New\nOne");
  }
  expect(git(folder, "log", "--format=%s")).toBe("One");
}, 20_000);

test("what stands in .git where a folder belongs ends in no worktree, and nothing is written past a link", async () => {
  await using host = await start();
  const elsewhere = join(host.folder, "elsewhere");
  mkdirSync(elsewhere);
  for (const name of ["worktrees", "refs/heads/slk", "objects"]) {
    const project = await host.project(name.replaceAll("/", "-"));
    const { folder } = project;
    git(folder, "init", "-q", "-b", "main");
    writeFileSync(join(folder, "a.txt"), "one\n");
    git(folder, "add", "-A");
    git(folder, "commit", "-qm", "One");
    const path = join(folder, ".git", name);
    if (existsSync(path)) renameSync(path, `${path}.was`);
    symlinkSync(existsSync(`${path}.was`) ? `${path}.was` : elsewhere, path);
    await expect(create(host, project, "Walk")).rejects.toThrow("no commit of a Git repository");
    rmSync(path);
    // A link that leads nowhere, and a file of nonsense.
    symlinkSync(join(host.folder, "nowhere"), path);
    expect(await offer(host, project.id, "Walk")).toBeNull();
    rmSync(path);
    writeFileSync(path, "nonsense\n");
    const offered = await offer(host, project.id, "Walk");
    expect(offered?.branch ?? null).toBe(name === "refs/heads/slk" ? "slk-walk" : null);
  }
  expect(readdirSync(elsewhere)).toEqual([]);
});
