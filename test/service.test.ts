// The host as a service: one host to a data folder, the link kept out of the log, a log that
// stays bounded, a stop that leaves no command behind, one `caffeinate` while a thread works, and the launchd agent
// that `bun run install-service` writes. Like the other tests of the host these run from source and against both
// executables. Nothing here touches launchd: the agent's file is read, not loaded.
import { expect, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plist, servicePaths, shellPath } from "../scripts/install-service.ts";
import { start } from "./engine.ts";
import { command, environment, newFolder, startHost, until } from "./host.ts";
import type { Reply } from "./provider.ts";

const mode = (path: string) => statSync(path).mode & 0o777;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = (pid: number) =>
  until(
    () => alive(pid),
    (there) => !there,
  );
const bash = (command: string): Reply => ({
  chunks: [],
  tool: { name: "bash", args: { command, description: "For the test." } },
});

/** The environment of a host in `folder` that `startHost` does not start. */
const hostEnv = (folder: string) => ({ ...environment(folder), SLK_PORT: "0" });

test("a second host on the same data folder ends at once, naming the first, and leaves its notes of commands alone", async () => {
  await using first = await start();
  const project = await first.project("One", { allowAll: true });
  const thread = await first.thread(project);
  first.provider.script(bash("echo $$ > shell.pid; sleep 60"));
  await first.sync.send(thread.id, "Go");
  const file = join(project.folder, "shell.pid");
  const shell = Number(
    await until(
      () => existsSync(file) && readFileSync(file, "utf8"),
      (pid) => Boolean(pid),
    ),
  );
  const notes = join(first.home, "running");
  await until(
    () => readdirSync(notes),
    (names) => names.length === 1,
  );

  const second = Bun.spawn(command, { cwd: first.folder, env: hostEnv(first.folder), stderr: "pipe" });
  expect(await second.exited).toBe(1);
  expect(await second.stdout.text()).toBe("");
  expect(await second.stderr.text()).toBe(
    `slk: another slk host uses the data folder ${first.home}: process ${first.pid}, at ${first.url}/. Stop it first.\n`,
  );
  // It touched nothing of the first's: the command runs, and its note is there.
  expect(readdirSync(notes)).toEqual([String(shell)]);
  expect(alive(shell)).toBe(true);
  expect((await first.row(thread, () => true)).state).toBe("working");
});

test("a host that was killed leaves no lock: the next one starts, and hosts of two folders both run", async () => {
  await using first = await startHost();
  await using other = await startHost();
  expect((await fetch(other.url)).status).toBe(200);
  expect(readFileSync(join(first.home, "lock"), "utf8")).toBe(`${first.pid} ${first.url}/\n`);
  expect(mode(join(first.home, "lock"))).toBe(0o600);
  expect((await first.stop({ keep: true, crash: true })).exitCode).not.toBe(0);

  await using second = await startHost({ folder: first.folder });
  expect(readFileSync(join(second.home, "lock"), "utf8")).toBe(`${second.pid} ${second.url}/\n`);
  expect((await fetch(second.url)).status).toBe(200);
  expect((await fetch(other.url)).status).toBe(200);
});

test("in a terminal the host prints the link that signs in", async () => {
  const folder = newFolder();
  try {
    // `script` gives the host a terminal. It needs no input, and echoes the end of its own (`^D`) first.
    const proc = Bun.spawn(["script", "-q", "/dev/null", ...command], {
      cwd: folder,
      env: hostEnv(folder),
      stdin: "ignore",
      stdout: "pipe",
    });
    let printed = "";
    for await (const text of proc.stdout.pipeThrough(new TextDecoderStream())) {
      printed += text;
      if (printed.includes("\n")) break;
    }
    const [pid] = readFileSync(join(folder, "data/lock"), "utf8").split(" ");
    process.kill(Number(pid), "SIGTERM");
    await proc.exited;
    const token = readFileSync(join(folder, "data/token"), "utf8");
    const line = printed.slice(0, printed.indexOf("\n") + 1);
    expect(line).toMatch(new RegExp(`(^|\\x08)slk listening on http://127\\.0\\.0\\.1:\\d+/#token=${token}\\r\\n$`));
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("the service's log is the owner's alone, has no token, and is moved aside when it is over 10 MB", async () => {
  const folder = newFolder();
  try {
    // As install-service leaves it, but readable by others, and as launchd opens it: appending.
    const logs = join(folder, "data/logs");
    mkdirSync(logs, { recursive: true });
    const log = join(logs, "slk.log");
    const old = `${"an old line\n".repeat(1_000_000)}`;
    writeFileSync(log, old);
    chmodSync(log, 0o644);
    const out = openSync(log, "a");
    const proc = Bun.spawn(command, { cwd: folder, env: hostEnv(folder), stdout: out, stderr: out });
    closeSync(out);
    try {
      const written = await until(
        () => readFileSync(log, "utf8"),
        (text) => text.startsWith("slk listening on"),
      );
      const [, url] =
        /^slk listening on (http:\/\/127\.0\.0\.1:\d+\/)\n$/.exec(written.slice(0, written.indexOf("\n") + 1)) ?? [];
      expect(url).toBeDefined();
      expect(mode(log)).toBe(0o600);
      expect(readFileSync(`${log}.1`, "utf8")).toBe(old);
      expect(mode(`${log}.1`)).toBe(0o600);
      // The link is in the data folder alone.
      const token = readFileSync(join(folder, "data/token"), "utf8");
      expect(readFileSync(join(folder, "data/link"), "utf8")).toBe(`${url}#token=${token}\n`);
    } finally {
      proc.kill();
      expect(await proc.exited).toBe(0);
    }
    expect(readFileSync(log, "utf8")).not.toContain(readFileSync(join(folder, "data/token"), "utf8"));
  } finally {
    rmSync(folder, { recursive: true });
  }
});

/**
 * A `caffeinate` for the host's PATH that notes each start, its process id and its arguments, in `started` beside it,
 * and runs until it is killed or the process that `-w` names has ended, as the real one does.
 */
function fakeCaffeinate() {
  const folder = mkdtempSync(join(tmpdir(), "slk-caffeinate-"));
  writeFileSync(
    join(folder, "caffeinate"),
    `#!/bin/sh\necho "$$ $*" >> "${folder}/started"\nwhile kill -0 "$3" 2>/dev/null; do sleep 0.02; done\n`,
    { mode: 0o755 },
  );
  // The lines it has written whole.
  const started = () =>
    existsSync(join(folder, "started"))
      ? readFileSync(join(folder, "started"), "utf8")
          .split("\n")
          .slice(0, -1)
          .map((line) => line.split(" "))
      : [];
  return {
    env: { PATH: `${folder}:${process.env.PATH}` },
    /** The starts so far: the process id and the arguments of each. */
    started,
    /** Waits for the `count`-th start, and returns its process id. */
    nth: async (count: number) => Number((await until(started, (all) => all.length >= count))[count - 1]![0]),
    [Symbol.dispose]: () => rmSync(folder, { recursive: true }),
  };
}

test("one caffeinate runs while threads work, for two threads at once too, and none when they are done", async () => {
  using caffeinate = fakeCaffeinate();
  await using host = await start({ env: caffeinate.env });
  const project = await host.project();
  const [one, two] = [await host.thread(project), await host.thread(project)];
  expect(caffeinate.started()).toEqual([]);

  const first = Promise.withResolvers<void>();
  host.provider.script({ chunks: ["One", first.promise] });
  await host.sync.send(one.id, "Go");
  const pid = await caffeinate.nth(1);
  expect(caffeinate.started()).toEqual([[String(pid), "-i", "-w", String(host.pid)]]);
  expect(alive(pid)).toBe(true);
  first.resolve();
  await host.row(one, (row) => row.state === "idle");
  await gone(pid);

  const [a, b] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  host.provider.script({ chunks: ["A", a.promise] }, { chunks: ["B", b.promise] });
  await host.sync.send(one.id, "Again");
  await host.sync.send(two.id, "Go");
  await host.row(two, (row) => row.state === "working");
  const again = await caffeinate.nth(2);
  a.resolve();
  await until(
    () => host.threads().filter((row) => row.state === "idle").length,
    (idle) => idle === 1,
  );
  expect(alive(again)).toBe(true);
  b.resolve();
  await host.row(two, (row) => row.state === "idle");
  await host.row(one, (row) => row.state === "idle");
  await gone(again);
  // Never more than one.
  expect(caffeinate.started().length).toBe(2);
});

test("a stop ends the commands that run and caffeinate, and exits 0 within a few seconds; a crash ends caffeinate", async () => {
  using caffeinate = fakeCaffeinate();
  await using first = await start({ env: caffeinate.env });
  const project = await first.project("One", { allowAll: true });
  const thread = await first.thread(project);
  // A shell that starts a child of its group, which would outlive the shell.
  first.provider.script(bash("sleep 60 & echo $! > child.pid; sleep 60"));
  await first.sync.send(thread.id, "Go");
  const file = join(project.folder, "child.pid");
  const child = Number(
    await until(
      () => existsSync(file) && readFileSync(file, "utf8"),
      (pid) => Boolean(pid),
    ),
  );
  const [group] = readdirSync(join(first.home, "running"));
  const pid = await caffeinate.nth(1);
  const stopping = performance.now();
  expect(await first.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
  expect(performance.now() - stopping).toBeLessThan(3000);
  // The whole process group is gone, and caffeinate with it.
  await gone(-Number(group));
  await gone(child);
  await gone(pid);

  // The next start goes on with the work, so the thread works again, and a host that is killed then takes its
  // caffeinate with it.
  const endless: Reply = { chunks: ["Working", new Promise(() => {})] };
  await using second = await start({ folder: first.folder, env: caffeinate.env, replies: [endless] });
  const next = await caffeinate.nth(2);
  expect(caffeinate.started()[1]).toEqual([String(next), "-i", "-w", String(second.pid)]);
  expect((await second.stop({ keep: true, crash: true })).exitCode).not.toBe(0);
  await gone(next);
});

test("the launchd agent starts slk at login and after a crash, not after a clean stop, and logs to the data folder", async () => {
  const paths = servicePaths({ HOME: "/Users/someone" });
  expect(paths).toMatchObject({
    label: "sh.hypr.slk",
    binary: "/Users/someone/.local/bin/slk",
    plist: "/Users/someone/Library/LaunchAgents/sh.hypr.slk.plist",
    log: "/Users/someone/.slk/logs/slk.log",
  });
  const path = shellPath(
    "/private/tmp/bun-node-501-ab8007bad:/repo/node_modules/.bin:/node_modules/.bin:/opt/b:bin:/usr/bin",
  );
  expect(path).toBe("/opt/b:/usr/bin");
  // As launchd reads it.
  const parsed = Bun.spawnSync(["plutil", "-convert", "json", "-o", "-", "-"], {
    stdin: Buffer.from(plist(paths, path)),
  });
  expect(parsed.exitCode).toBe(0);
  expect(JSON.parse(parsed.stdout.toString())).toEqual({
    Label: "sh.hypr.slk",
    ProgramArguments: ["/Users/someone/.local/bin/slk"],
    EnvironmentVariables: { PATH: "/opt/b:/usr/bin", SLK_HOME: "/Users/someone/.slk", SLK_PORT: "7718" },
    RunAtLoad: true,
    KeepAlive: { SuccessfulExit: false },
    ThrottleInterval: 10,
    ProcessType: "Interactive",
    StandardOutPath: "/Users/someone/.slk/logs/slk.log",
    StandardErrorPath: "/Users/someone/.slk/logs/slk.log",
  });
  // The environment chooses the rest, for a trial in a temporary folder.
  expect(
    servicePaths({ HOME: "/tmp/x", SLK_SERVICE_LABEL: "sh.hypr.slk.trial", SLK_HOME: "/tmp/d", SLK_PORT: "7799" }),
  ).toMatchObject({
    label: "sh.hypr.slk.trial",
    binary: "/tmp/x/.local/bin/sh.hypr.slk.trial",
    plist: "/tmp/x/Library/LaunchAgents/sh.hypr.slk.trial.plist",
    log: "/tmp/d/logs/slk.log",
    port: "7799",
  });
});
