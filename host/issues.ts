// A project's open issues on GitHub, as the host's `gh` lists them, for the user to start a thread on one. The thread's
// agent reads the issue itself, and opens the pull request, with `gh` as a command that asks.
import type { Issue } from "./contract.ts";
import { gitEnv } from "./references.ts";

/** How long `gh` may take, in milliseconds. */
const listingMs = 20_000;

/**
 * The newest open issues of the repository that `folder` is in, at most 100. `gh` finds it by the repository's remotes,
 * which the agent writes without asking. So what `gh` starts with them must run nothing of theirs: `git remote -v` and
 * `git config --get-regexp` read only, and `ssh -G <host>` gets the host as its one argument, so one that is an option
 * (`-F<file>`) leaves it without a host, and it stops. Throws what `gh` says when it cannot list them.
 */
export async function issuesOf(folder: string): Promise<Issue[]> {
  const gh = Bun.which("gh");
  if (gh === null) throw new Error("Listing issues needs GitHub’s command line tool, gh, on your Mac.");
  const env = gitEnv();
  env.GH_PROMPT_DISABLED = "1";
  const run = Bun.spawn([gh, "issue", "list", "--limit", "100", "--json", "number,title,url,updatedAt"], {
    cwd: folder,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: listingMs,
  });
  const [out, said, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  if (code !== 0) {
    throw new Error(`Couldn’t list the issues: ${run.signalCode ? "it took too long" : said.trim().slice(0, 500)}`);
  }
  return JSON.parse(out) as Issue[];
}
