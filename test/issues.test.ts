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
  const issue = {
    number: 7,
    title: "It’s <b>late</b>",
    url: "https://github.com/a/b/issues/7",
    updatedAt: "2026-12-17T10:00:00Z",
  };
  const { bin, host, project } = await startWith(
    `cd -P . && pwd > "$(dirname "$0")/asked"; echo "$@" >> "$(dirname "$0")/asked"; echo "$GH_PROMPT_DISABLED" >> "$(dirname "$0")/asked"
echo 'A new release of gh is available' >&2
cat <<'END'
[${JSON.stringify(issue)}]
END`,
  );
  await using _ = host;
  expect(await issues(host, project.id)).toEqual([issue]);
  expect(readFileSync(join(bin, "asked"), "utf8").trim().split("\n")).toEqual([
    realpathSync(project.folder),
    "issue list --limit 100 --json number,title,url,updatedAt",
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
