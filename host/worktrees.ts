// A fresh worktree of git's for a thread, so that its changes stay apart from the project's folder and from other
// threads: beside the repository, on a branch of its own, from the last commit.
//
// The agent writes the repository's configuration without asking, and git runs programs that it names: hooks and filters,
// which it can also hide behind a condition. So `git worktree add` is not used. slk writes the few files that make a
// worktree itself (gitrepository-layout(5)), and git only unpacks the commit, from a repository of slk's own that has no
// configuration. A file of Git LFS is therefore its pointer, until `git lfs pull` is run there.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import type { NewWorktree } from "./contract.ts";
import { within } from "./gate.ts";
import { git, gitEnv, gitOptions, gitProgram } from "./references.ts";

/** How long git may take to write a worktree's files, in milliseconds. */
const unpackingMs = 120_000;

/** What git prints, without the line break at its end; nothing when it fails. */
async function says(folder: string, ...args: string[]): Promise<string | undefined> {
  const run = await git(folder, ["rev-parse", "--quiet", ...args], 64 * 1024);
  return run && !run.over && run.code === 0 ? run.out.toString("utf8").trim() : undefined;
}

/** What is at a path itself, not where a link leads. */
const at = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** The folders of `.git` that slk writes in or has git read, in which none may stand in for another. */
const own = ["objects", "refs", "refs/heads", "worktrees"];

/**
 * The folder of the repository that `folder` is in: the nearest with a `.git`. Only one whose `.git` is a folder with
 * all of its own: a `.git` file, `commondir`, `alternates` and links lead to another repository's files, which the agent
 * could so have copied to where it reads them without asking. A linked worktree and a submodule are left out by it too.
 */
function repositoryOf(folder: string): string | undefined {
  for (let top = folder; ; top = dirname(top)) {
    const kept = join(top, ".git");
    const found = at(kept);
    if (found) {
      const whole =
        found.isDirectory() &&
        own.every((name) => at(join(kept, name))?.isDirectory() ?? name === "worktrees") &&
        !at(join(kept, "refs/heads/slk"))?.isSymbolicLink() &&
        !at(join(kept, "commondir")) &&
        !at(join(kept, "objects/info/alternates"));
      return whole ? top : undefined;
    }
    if (top === dirname(top)) return undefined;
  }
}

/** The first words of a prompt as a branch and a folder can have them. */
function nameOf(prompt: string): string {
  const words = prompt.slice(0, 1000).normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase();
  const name = (words.match(/[a-z0-9]+/g) ?? []).slice(0, 5).join("-");
  return name.slice(0, 40).replace(/-$/, "") || "thread";
}

/** The folders that the repository has a worktree in, or had: git takes a second one of a folder for a mistake. */
function registered(top: string): Set<string> {
  const notes = join(top, ".git/worktrees");
  if (!at(notes)) return new Set();
  return new Set(
    readdirSync(notes).flatMap((name) => {
      const file = join(notes, name, "gitdir");
      return existsSync(file) ? [dirname(resolve(notes, name, readFileSync(file, "utf8").trim()))] : [];
    }),
  );
}

/** A worktree's place: `notes` is what `.git` keeps of it, and `ref` the file of its branch. */
type Place = NewWorktree & { commit: string; top: string; notes: string; ref: string };

/** The worktree that a thread of `folder` would get; nothing when it is in no repository, or in one without a commit. */
async function place(folder: string, prompt: string): Promise<Place | null> {
  const top = repositoryOf(folder);
  if (!top) return null;
  const [commit, from, refs, old] = await Promise.all([
    says(top, "--verify", "HEAD^{commit}"),
    says(top, "--abbrev-ref", "HEAD"),
    says(top, "--show-ref-format"),
    says(top, "--verify", "refs/heads/slk"),
  ]);
  // The usual kinds of hash and of refs: slk writes no others.
  if (!commit || commit.length !== 40 || refs !== "files") return null;
  const besides = old || at(join(top, ".git/refs/heads/slk"))?.isFile();
  const used = registered(top);
  const name = nameOf(prompt);
  for (let n = 1; ; n++) {
    const numbered = n === 1 ? name : `${name}-${n}`;
    // Beside a branch called `slk` there can be none under it.
    const branch = `${besides ? "slk-" : "slk/"}${numbered}`;
    const beside = `${top}-${numbered}`;
    const notes = join(top, ".git/worktrees", numbered);
    const ref = join(top, ".git/refs/heads", branch);
    if (used.has(beside) || at(beside) || at(notes) || at(ref)) continue;
    if (await says(top, "--verify", `refs/heads/${branch}`)) continue;
    return { branch, folder: beside, from: from && from !== "HEAD" ? from : null, commit, top, notes, ref };
  }
}

export async function newWorktree(folder: string, prompt: string): Promise<NewWorktree | null> {
  const found = await place(folder, prompt);
  return found && { branch: found.branch, folder: found.folder, from: found.from };
}

/** Has git write the files of a commit into a worktree, and its index, without reading the repository's configuration. */
async function unpack({ commit, folder, top, notes }: Place) {
  const empty = mkdtempSync(join(tmpdir(), "slk-git-"));
  try {
    mkdirSync(join(empty, "refs"));
    writeFileSync(join(empty, "HEAD"), "ref: refs/heads/none\n");
    const env = gitEnv();
    env.GIT_DIR = empty;
    env.GIT_WORK_TREE = folder;
    env.GIT_OBJECT_DIRECTORY = join(top, ".git/objects");
    env.GIT_INDEX_FILE = join(notes, "index");
    // The user's own filters would look for the repository.
    env.GIT_CONFIG_GLOBAL = "/dev/null";
    env.GIT_CONFIG_NOSYSTEM = "1";
    const run = Bun.spawn([gitProgram(), ...gitOptions, "read-tree", "--reset", "-u", commit], {
      cwd: folder,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      env,
      timeout: unpackingMs,
    });
    const said = await run.stderr.text();
    if ((await run.exited) === 0) return;
    throw new Error(`Couldn’t create the worktree: ${run.signalCode ? "it took too long" : said.trim().slice(0, 500)}`);
  } finally {
    rmSync(empty, { recursive: true });
  }
}

/** Does something with the file of a branch while it is slk's alone, as git does: no git changes a ref that has a lock. */
function locked(ref: string, change: (lock: string) => void) {
  const lock = `${ref}.lock`;
  writeFileSync(lock, "", { flag: "wx" });
  try {
    change(lock);
  } finally {
    rmSync(lock, { force: true });
  }
}

/** A worktree that was made: the folder its thread works in, and what removes it when there is to be no such thread. */
type Made = { folder: string; remove(): Promise<void> };

/**
 * Makes a worktree for a thread of a project in `folder`. The thread works in the folder of the worktree that `folder`
 * is in the repository.
 */
export async function makeWorktree(folder: string, prompt: string, tries = 5): Promise<Made> {
  const found = await place(folder, prompt);
  if (!found)
    throw new Error("The project's folder is in no commit of a Git repository that slk can make worktrees of.");
  const { commit, notes, ref } = found;
  // Each is made new or not at all, so that what is removed is only what was made here.
  const made: string[] = [];
  const remove = async () => {
    for (const path of made) await rm(path, { recursive: true, force: true });
  };
  try {
    mkdirSync(found.folder);
    made.push(found.folder);
    mkdirSync(dirname(notes), { recursive: true });
    mkdirSync(notes);
    made.push(notes);
    // First, as git does: else its cleaning up takes a worktree without its files for one that is gone.
    writeFileSync(join(notes, "locked"), "slk is making it\n");
    writeFileSync(join(notes, "commondir"), "../..\n");
    writeFileSync(join(notes, "gitdir"), `${join(found.folder, ".git")}\n`);
    writeFileSync(join(notes, "HEAD"), `ref: refs/heads/${found.branch}\n`);
    await unpack(found);
    const inside = join(found.folder, relative(found.top, folder));
    // Where it really is: the commit may have a link there, and the tools take all in a thread's folder as allowed.
    const real = existsSync(inside) ? realpathSync(inside) : "";
    if (!real || !statSync(real).isDirectory() || !within(real, found.folder)) {
      throw new Error("The last commit does not have the project's folder.");
    }
    writeFileSync(join(found.folder, ".git"), `gitdir: ${notes}\n`, { flag: "wx" });
    mkdirSync(dirname(ref), { recursive: true });
    locked(ref, (lock) => {
      if (at(ref)) throw Object.assign(new Error("The branch is there already."), { code: "EEXIST" });
      writeFileSync(lock, `${commit}\n`);
      renameSync(lock, ref);
    });
    rmSync(join(notes, "locked"));
    return {
      folder: real,
      async remove() {
        await remove();
        locked(ref, () => {
          if (at(ref) && readFileSync(ref, "utf8") === `${commit}\n`) rmSync(ref);
        });
      },
    };
  } catch (error) {
    await remove();
    // Another got the name meanwhile: the next one is looked for.
    if ((error as NodeJS.ErrnoException).code === "EEXIST" && tries > 1) return makeWorktree(folder, prompt, tries - 1);
    throw error;
  }
}
