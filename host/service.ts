// What makes the host a service that runs every day: one host to a data folder, a log that
// stays bounded, and the Mac kept awake while a thread works.
import type { Subprocess } from "bun";
import {
  constants,
  copyFileSync,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { Engine } from "./engine.ts";

/**
 * macOS's `open` flags (open(2)) that take the file's exclusive lock, as `flock` does, in the same call, and keep the
 * file from any program the host starts. `node:fs` has neither name, and passes them on.
 */
const O_EXLOCK = 0x20;
const O_CLOEXEC = 0x1000000;

/**
 * Takes the data folder for this host, or ends it: another host that has the folder is named, with its process id and
 * its address, and this one exits with 1. The lock is the system's lock of the file `lock`, which the system lets go
 * when the process ends however it ends, `kill -9` too, so nothing is left to guess about. It is not passed to a child
 * process: a command that outlives a killed host does not keep the next one from starting. Returns what writes the
 * address into the file, for the message, once the host listens.
 */
export function lockHome(home: string): (address: string) => void {
  const path = join(home, "lock");
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK | O_CLOEXEC, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
    // The other host writes its process id the moment it has the lock, and its address once it listens.
    const [pid, address] = readFileSync(path, "utf8").trim().split(" ");
    console.error(
      `slk: another slk host uses the data folder ${home}: process ${pid || "unknown"}, ${address ? `at ${address}` : "not listening yet"}. Stop it first.`,
    );
    process.exit(1);
  }
  const write = (text: string) => {
    ftruncateSync(fd, 0);
    writeSync(fd, text, 0);
  };
  write(`${process.pid}\n`);
  return (address) => write(`${process.pid} ${address}\n`);
}

/** How large the log may grow before it is moved to `slk.log.1`, which replaces the one before. */
const logLimit = 10 * 1024 * 1024;

/**
 * Keeps the log bounded when the host writes to it: under launchd, stdout and stderr are `logs/slk.log` in the data
 * folder (scripts/install-service.ts), which launchd opens and appends to. Readable by its owner alone. When it is over
 * the limit, at the start and then every 10 minutes, it is copied to `slk.log.1` and emptied: the host keeps writing to
 * the file launchd opened. Anything else stdout may be is left alone.
 */
export function keepLog(home: string) {
  const path = join(home, "logs", "slk.log");
  const out = fstatSync(1);
  if (!out.isFile()) return;
  const file = statSync(path, { throwIfNoEntry: false });
  if (file?.ino !== out.ino || file.dev !== out.dev) return;
  fchmodSync(1, 0o600);
  const rotate = () => {
    if (fstatSync(1).size <= logLimit) return;
    copyFileSync(path, `${path}.1`);
    ftruncateSync(1, 0);
  };
  rotate();
  setInterval(rotate, 600_000).unref();
}

/**
 * Keeps the Mac awake while any thread works: one `caffeinate -i -w <this host>` while a thread's state is
 * `working`, which a running command is part of, and none while every thread is idle, waits, was stopped or failed.
 * `-w` ends it with the host, also one that is killed. Returns what lets it go, for a host that stops.
 */
export function keepAwake(engine: Engine): () => void {
  let caffeinate: Subprocess | undefined;
  const follow = () => {
    const working = [...engine.threads(), ...engine.threads({ archived: true })].some(
      ({ state }) => state === "working",
    );
    if (working && !caffeinate) {
      // By its name, from the PATH, so that the tests can put their own in its place. One that ends by itself is
      // started again at the next change.
      const started = Bun.spawn(["caffeinate", "-i", "-w", String(process.pid)], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        onExit: () => {
          if (caffeinate === started) caffeinate = undefined;
        },
      });
      caffeinate = started;
    } else if (!working && caffeinate) {
      caffeinate.kill();
      caffeinate = undefined;
    }
  };
  const end = engine.subscribe(follow);
  follow();
  return () => {
    end();
    caffeinate?.kill();
    caffeinate = undefined;
  };
}
