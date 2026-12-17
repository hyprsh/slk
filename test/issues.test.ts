// A project's open issues, which the host asks its `gh` for. The `gh` here is a script of the test's own.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refused, start } from "./engine.ts";
import { newFolder } from "./host.ts";

type Host = Awaited<ReturnType<typeof start>>;
const issues = (host: Host, project: string) => host.sync.request("issues", { project });

/** A host whose `gh` does what the script says, or that has none, and one project. */
async function startWith(script?: string) {
  const bin = newFolder();
  if (script !== undefined) writeFileSync(join(bin, "gh"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const host = await start({ env: { PATH: `${bin}:/usr/bin:/bin` } });
  return { bin, host, project: await host.project() };
}

test("lists a project's open issues with the host's gh, which is asked in the project's folder", async () => {
  // As `gh` gives it, with more than slk asks to know.
  const comment = (n: number) => ({
    id: `c${n}`,
    author: { login: "lee" },
    createdAt: `2026-12-${n + 10}`,
    body: `${n}`,
  });
  const listed = {
    number: 7,
    title: "It’s <b>late</b>",
    url: "https://github.com/a/b/issues/7",
    updatedAt: "2026-12-17T10:00:00Z",
    author: { login: "kim", is_bot: false },
    body: "x".repeat(10_001),
    labels: [{ name: "bug", color: "ff0000" }],
    assignees: [{ login: "lee", name: "" }],
    blockedBy: {
      nodes: [
        { number: 3, state: "OPEN", title: "First", url: "https://github.com/a/b/issues/3", id: "I" },
        { number: 2, state: "CLOSED", title: "Done", url: "https://github.com/a/b/issues/2", id: "I" },
      ],
      totalCount: 2,
    },
    closedByPullRequestsReferences: [{ number: 9, url: "https://github.com/a/b/pull/9", repository: { name: "b" } }],
    comments: Array.from({ length: 12 }, (_, n) => comment(n)),
  };
  const issue = {
    number: 7,
    title: listed.title,
    url: listed.url,
    updatedAt: listed.updatedAt,
    author: "kim",
    body: `${"x".repeat(9999)}…`,
    labels: ["bug"],
    assignees: ["lee"],
    blockedBy: [{ number: 3, title: "First", url: "https://github.com/a/b/issues/3" }],
    pulls: [{ number: 9, url: "https://github.com/a/b/pull/9" }],
    commented: 12,
    comments: Array.from({ length: 10 }, (_, n) => ({ author: "lee", at: `2026-12-${n + 12}`, body: `${n + 2}` })),
  };
  const { bin, host, project } = await startWith(
    `cd -P . && pwd > "$(dirname "$0")/asked"; echo "$@" >> "$(dirname "$0")/asked"; echo "$GH_PROMPT_DISABLED" >> "$(dirname "$0")/asked"
echo 'A new release of gh is available' >&2
cat <<'END'
[${JSON.stringify(listed)}]
END`,
  );
  await using _ = host;
  expect(await issues(host, project.id)).toEqual([issue]);
  expect(readFileSync(join(bin, "asked"), "utf8").trim().split("\n")).toEqual([
    realpathSync(project.folder),
    "issue list --limit 100 --json number,title,url,updatedAt,author,body,labels,assignees,blockedBy,closedByPullRequestsReferences,comments",
    "1",
  ]);
  await refused(issues(host, "99"), "No such project.");
});

test("says why there are no issues to list, in the words of gh", async () => {
  const { host, project } = await startWith("echo '  no git remotes found' >&2; exit 1");
  await using _ = host;
  await refused(issues(host, project.id), "Couldn’t list the issues: no git remotes found");
  rmSync(project.folder, { recursive: true });
  await refused(issues(host, project.id), `This project's folder is missing: ${project.folder}`);
  mkdirSync(project.folder);
  await refused(issues(host, project.id), "Couldn’t list the issues: no git remotes found");
});

test("says that gh is missing", async () => {
  const { host, project } = await startWith();
  await using _ = host;
  await refused(issues(host, project.id), "Listing issues needs GitHub’s command line tool, gh, on your Mac.");
});

test("a thread says which issues its first prompt names, also after a restart", async () => {
  await using host = await start();
  const project = await host.project();
  const named = async (prompt: string) => {
    const thread = await host.thread(project);
    expect(thread.issues).toEqual([]);
    return (await host.ask(thread, prompt, "Done.")).issues;
  };
  // A link says which one is meant: the title of an issue may name others.
  expect(await named("Work on issue #44: As in #85\nhttps://github.com/a/b/issues/44")).toEqual([44]);
  expect(await named("Do #40, then #38 and #40 again")).toEqual([40, 38]);
  expect(await named("Use the color #123abc, C#7, &#39; and a#5")).toEqual([]);
  const thread = await host.thread(project);
  await host.ask(thread, "Go on with #12", "Done.");
  // Only the first prompt says what a thread is for.
  expect((await host.ask(thread, "And look at #13", "Done.")).issues).toEqual([12]);

  await host.stop({ keep: true });
  await using again = await start({ folder: host.folder });
  expect(again.threads().find((one) => one.id === thread.id)!.issues).toEqual([12]);
});
