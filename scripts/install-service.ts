// `bun run install-service`: builds slk, installs the executable to ~/.local/bin/slk, writes the launchd agent
// ~/Library/LaunchAgents/sh.hypr.slk.plist, (re)starts it and prints the link that signs a browser in.
// Running it again installs the new build and restarts the service: that is how slk is
// updated. The paths follow HOME, the data folder SLK_HOME and the port SLK_PORT, and the agent's label
// SLK_SERVICE_LABEL, so that it can be tried in a temporary folder under a label of its own.
import {
  chmodSync,
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

/** Where the service's files are, from the environment. */
export function servicePaths(env: Record<string, string | undefined> = process.env) {
  const home = env.HOME || homedir();
  const label = env.SLK_SERVICE_LABEL || "sh.hypr.slk";
  const data = resolve(env.SLK_HOME || join(home, ".slk"));
  return {
    label,
    // Another label has an executable of its own, so that trying it does not replace or remove slk's.
    binary: join(home, ".local/bin", label === "sh.hypr.slk" ? "slk" : label),
    plist: join(home, "Library/LaunchAgents", `${label}.plist`),
    data,
    log: join(data, "logs/slk.log"),
    port: env.SLK_PORT || "7718",
    domain: `gui/${process.getuid!()}`,
  };
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/**
 * The agent. It starts at login (RunAtLoad) and again when slk ended by a crash or a signal it did not handle, but not
 * after a clean stop, which exits 0 (KeepAlive with SuccessfulExit false); no sooner than 10 s after the last start.
 * Its commands get the PATH of the shell it was installed from, without what `bun run` adds; no key or secret is in it.
 * stdout and stderr are the log in the data folder, which slk keeps bounded. Interactive: launchd does not slow down
 * the work of a background job's commands.
 */
export function plist(paths: ReturnType<typeof servicePaths>, path: string): string {
  const variables = { PATH: path, SLK_HOME: paths.data, SLK_PORT: paths.port };
  const entries = Object.entries(variables)
    .map(([key, value]) => `    <key>${key}</key><string>${escape(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${escape(paths.label)}</string>
  <key>ProgramArguments</key><array><string>${escape(paths.binary)}</string></array>
  <key>EnvironmentVariables</key>
  <dict>
${entries}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${escape(paths.log)}</string>
  <key>StandardErrorPath</key><string>${escape(paths.log)}</string>
</dict>
</plist>
`;
}

/**
 * The PATH of the shell this runs from, without the folders that `bun run` puts before it, and without relative ones,
 * which would mean another folder under launchd.
 */
export const shellPath = (path: string) =>
  path
    .split(":")
    .filter(
      (folder) => isAbsolute(folder) && !folder.endsWith("/node_modules/.bin") && !/\/bun-node-[^/]*$/.test(folder),
    )
    .join(":");

/** Runs `command`, and fails with its output unless it ends with 0 or one of `allowed`. Returns its exit code. */
export function run(command: string[], allowed: number[] = []): number {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command);
  if (exitCode !== 0 && !allowed.includes(exitCode)) {
    throw new Error(`${command.join(" ")} failed with ${exitCode}: ${stdout.toString()}${stderr.toString()}`);
  }
  return exitCode;
}

/** Stops and unloads the agent, if it is loaded, and returns once launchd has let go of it. */
export async function unload(paths: ReturnType<typeof servicePaths>) {
  const service = `${paths.domain}/${paths.label}`;
  // 3 and 113: it is not loaded.
  run(["launchctl", "bootout", service], [3, 113]);
  const until = Date.now() + 30_000;
  while (run(["launchctl", "print", service], [113]) === 0) {
    if (Date.now() > until) throw new Error(`launchd still has ${service} 30 s after it was unloaded`);
    await Bun.sleep(100);
  }
}

if (import.meta.main) {
  const paths = servicePaths();
  const root = resolve(import.meta.dir, "..");

  const built = Bun.spawnSync([process.execPath, "run", "build"], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (built.exitCode !== 0) process.exit(1);

  // Beside it and then renamed over it: a running slk keeps the file it was started from, and macOS kills a program
  // whose signed file was changed in place.
  mkdirSync(dirname(paths.binary), { recursive: true });
  copyFileSync(join(root, "dist/slk"), `${paths.binary}.new`);
  chmodSync(`${paths.binary}.new`, 0o755);
  renameSync(`${paths.binary}.new`, paths.binary);

  // The log's folder and file before launchd opens it, readable by the owner alone. A data folder that is made here is
  // too; one that is there is left as it is.
  mkdirSync(dirname(paths.log), { recursive: true, mode: 0o700 });
  chmodSync(dirname(paths.log), 0o700);
  closeSync(openSync(paths.log, "a", 0o600));
  chmodSync(paths.log, 0o600);

  mkdirSync(dirname(paths.plist), { recursive: true });
  writeFileSync(`${paths.plist}.new`, plist(paths, shellPath(process.env.PATH ?? "")));
  renameSync(`${paths.plist}.new`, paths.plist);

  // A loaded agent is unloaded first, which stops slk (SIGTERM), so that launchd reads the new file and starts the new
  // executable.
  await unload(paths);
  // slk writes the link when it listens: the new one, once the file has changed.
  const link = join(paths.data, "link");
  const before = statSync(link, { throwIfNoEntry: false })?.mtimeMs;
  const started = Date.now();
  run(["launchctl", "bootstrap", paths.domain, paths.plist]);
  for (;;) {
    const written = statSync(link, { throwIfNoEntry: false });
    const text = written && written.mtimeMs !== before ? readFileSync(link, "utf8").trim() : "";
    if (/^http:\/\/\S+\/#token=[\w-]+$/.test(text)) {
      // The link holds the token: on a terminal only, as slk itself prints it.
      const open = process.stdout.isTTY ? text : `the link in ${link}`;
      console.log(`slk runs as ${paths.label}, from ${paths.binary}. Open:\n${open}`);
      break;
    }
    if (Date.now() - started > 15_000) {
      const log = readFileSync(paths.log, "utf8").split("\n").slice(-20).join("\n");
      console.error(`slk did not start within 15 s. The end of ${paths.log}:\n${log}`);
      process.exit(1);
    }
    await Bun.sleep(100);
  }
}
