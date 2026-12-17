// A project's open issues on GitHub, as the host's `gh` lists them, for the user to start a thread on one. The thread's
// agent reads the issue itself, and opens the pull request, with `gh` as a command that asks.
import type { Issue } from "./contract.ts";
import { gitEnv } from "./references.ts";

/** How long `gh` may take, in milliseconds. */
const listingMs = 20_000;

/** What `gh` is asked for of each issue, and what it answers, as far as it is read. */
const asked =
  "number,title,url,updatedAt,author,body,labels,assignees,blockedBy,closedByPullRequestsReferences,comments";
type Listed = Pick<Issue, "number" | "title" | "url" | "updatedAt" | "body"> & {
  author: { login: string };
  labels: { name: string }[];
  assignees: { login: string }[];
  blockedBy: { nodes: { number: number; title: string; url: string; state: string }[] };
  closedByPullRequestsReferences: { number: number; url: string }[];
  comments: { author: { login: string }; createdAt: string; body: string }[];
};

const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

/** The numbers of the issues that a first prompt names (`Thread.issues`). */
export function issuesIn(prompt: string): number[] {
  const links = [...prompt.matchAll(/\/issues\/(\d{1,9})\b/g)];
  const named = links.length > 0 ? links : [...prompt.matchAll(/(?<![\w&#/])#(\d{1,9})\b/g)];
  return [...new Set(named.map((one) => Number(one[1])))].slice(0, 10);
}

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
  const run = Bun.spawn([gh, "issue", "list", "--limit", "100", "--json", asked], {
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
  return (JSON.parse(out) as Listed[]).map((issue) => ({
    number: issue.number,
    title: issue.title,
    url: issue.url,
    updatedAt: issue.updatedAt,
    author: issue.author.login,
    body: cut(issue.body, 10_000),
    labels: issue.labels.map((label) => label.name),
    assignees: issue.assignees.map((user) => user.login),
    blockedBy: issue.blockedBy.nodes
      .filter((one) => one.state === "OPEN")
      .map((one) => ({ number: one.number, title: one.title, url: one.url })),
    pulls: issue.closedByPullRequestsReferences.map((pull) => ({ number: pull.number, url: pull.url })),
    commented: issue.comments.length,
    comments: issue.comments
      .slice(-10)
      .map((one) => ({ author: one.author.login, at: one.createdAt, body: cut(one.body, 4000) })),
  }));
}
