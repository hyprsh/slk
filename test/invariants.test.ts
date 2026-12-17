// Executable invariants and stateful model-based property tests (#76).
// 1. Stateful model: host/transport.ts + web/sync.ts + web/transcript.ts convergence under backpressure & reconnects.
// 2. Safe git inspection: allowlisted git subcommands + folderChanges/folderFile count/status parity.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffRevisions, encoder } from "@earendil-works/chord/delta";
import type { ConversationView } from "@earendil-works/pi-durable";
import fc from "fast-check";
import { counted, folderChanges, folderFile } from "../host/changes.ts";
import type { Project, Thread } from "../host/contract.ts";
import type { ThreadChange, ThreadWatch } from "../host/engine.ts";
import { createTransport } from "../host/transport.ts";
import { connect, type TranscriptItem, type TranscriptView } from "../web/sync.ts";
import { documentOf } from "../web/transcript.ts";

// --- 1. Stateful model: Transport + Sync + Transcript convergence ----------------------------------------------------

type Entry = {
  id: number;
  kind: string;
  model?: unknown[];
  data?: unknown;
};

type FakeServerSocket = {
  send(message: string): number;
  getBufferedAmount(): number;
  close(): void;
};

type Pair = {
  server: FakeServerSocket;
  client: {
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    send(data: string): void;
    close(): void;
  };
  backpressure: boolean;
  closed: boolean;
  drop(): void;
  drain(): void;
};

function makeHarness() {
  const entriesByThread = new Map<string, Entry[]>([
    ["1", []],
    ["2", []],
  ]);
  let nextEntryId = 1;
  let ts = 1_000_000;
  const projects: Project[] = [
    { id: "1", name: "App", folder: "/tmp/app", allowAll: false, allowed: [], deleted: false, folderMissing: false },
  ];
  let threads: Thread[] = [
    {
      id: "1",
      project: "1",
      folder: "/tmp/app",
      title: "First",
      model: { provider: "fake", id: "scripted" },
      effort: "medium",
      state: "idle",
      waitsFor: [],
      failure: null,
      pinned: false,
      issues: [],
      archived: false,
      unread: false,
      lastLine: "",
      activity: 1_700_000_000_000,
    },
    {
      id: "2",
      project: "1",
      folder: "/tmp/app",
      title: "Second",
      model: { provider: "fake", id: "scripted" },
      effort: "medium",
      state: "idle",
      waitsFor: [],
      failure: null,
      pinned: false,
      issues: [],
      archived: false,
      unread: false,
      lastLine: "",
      activity: 1_700_000_001_000,
    },
  ];

  const listListeners = new Set<() => void>();
  type WatchState = {
    thread: string;
    lastSent: ConversationView;
    wire: ReturnType<typeof encoder>;
    listener?: (change: ThreadChange) => Promise<void> | void;
    inFlight: Promise<void> | null;
    dirty: boolean;
    stopped: boolean;
  };
  const watches = new Set<WatchState>();

  const viewOf = (thread: string, from?: number): ConversationView => {
    const all = entriesByThread.get(thread) ?? [];
    const windowSize = 30;
    let slice: Entry[];
    let hasEarlier: boolean;
    if (from !== undefined) {
      const newer = all.filter((e) => e.id >= from);
      if (newer.length <= windowSize) {
        slice = newer;
        hasEarlier = all.length > newer.length;
      } else {
        slice = newer.slice(-windowSize);
        hasEarlier = true;
      }
    } else {
      hasEarlier = all.length > windowSize;
      slice = all.slice(-windowSize);
    }
    return {
      entries: structuredClone(slice),
      hasEarlier,
      docs: {},
    } as unknown as ConversationView;
  };

  const pumpWatch = (w: WatchState) => {
    if (w.stopped || !w.listener) return;
    if (w.inFlight) {
      w.dirty = true;
      return;
    }
    const nextView = viewOf(w.thread);
    const ops = diffRevisions(w.lastSent as never, nextView as never);
    if (ops.length === 0) return;
    w.lastSent = nextView;
    const wireOps = w.wire.encode(ops);
    const done = Promise.resolve(w.listener({ view: nextView, ops: wireOps })).finally(() => {
      w.inFlight = null;
      if (w.dirty && !w.stopped) {
        w.dirty = false;
        pumpWatch(w);
      }
    });
    w.inFlight = done;
  };

  const transport = createTransport(
    "build-1",
    {
      follow: () => {},
      publicKey: async () => "pub",
      known: () => true,
      subscribe: () => {},
      unsubscribe: () => {},
      subscribeApns: () => {},
    } as never,
    {
      offered: () => [],
      settings: () =>
        ({
          defaultModel: { provider: "fake", id: "scripted" },
          effort: "medium",
          titleModel: null,
          providers: [],
        }) as never,
      subscribe: () => () => {},
      catalog: () => [],
    } as never,
  );

  const engine = {
    projects: () => structuredClone(projects),
    threads: (opts?: { archived?: boolean }) =>
      structuredClone(threads.filter((t) => Boolean(t.archived) === Boolean(opts?.archived))),
    subscribe: (fn: () => void) => {
      listListeners.add(fn);
      return () => listListeners.delete(fn);
    },
    subscribeFolders: () => () => {},
    async watch(thread: string, options?: { from?: number }): Promise<ThreadWatch> {
      const initial = viewOf(thread, options?.from);
      const state: WatchState = {
        thread,
        lastSent: initial,
        wire: encoder(),
        inFlight: null,
        dirty: false,
        stopped: false,
      };
      watches.add(state);
      return {
        view: initial,
        start(listener) {
          state.listener = listener;
        },
        async stop() {
          state.stopped = true;
          watches.delete(state);
        },
      };
    },
    async entries(
      thread: string,
      query: { minEntryId?: number; maxEntryId?: number; order: "ascending" | "descending" },
      limit: number,
    ) {
      let list = entriesByThread.get(thread) ?? [];
      if (query.minEntryId !== undefined) list = list.filter((e) => e.id >= query.minEntryId!);
      if (query.maxEntryId !== undefined) list = list.filter((e) => e.id <= query.maxEntryId!);
      if (query.order === "descending") list = [...list].reverse();
      return { entries: structuredClone(list.slice(0, limit)), hasMore: list.length > limit };
    },
  };
  transport.start(engine as never);
  const wsHandlers = transport.websocket;

  const pairs: Pair[] = [];
  let activePair: Pair | undefined;

  const sync = connect({
    build: "build-1",
    socket() {
      const pair: Pair = {
        backpressure: false,
        closed: false,
        server: {
          send(message: string) {
            if (pair.closed) return 0;
            queueMicrotask(() => {
              if (!pair.closed) pair.client.onmessage?.({ data: message });
            });
            return pair.backpressure ? -1 : message.length;
          },
          getBufferedAmount: () => (pair.backpressure ? 1024 : 0),
          close() {
            pair.drop();
          },
        },
        client: {
          send(data: string) {
            if (pair.closed) return;
            queueMicrotask(() => {
              if (!pair.closed) void wsHandlers.message!(pair.server as never, data);
            });
          },
          close() {
            pair.drop();
          },
        },
        drop() {
          if (pair.closed) return;
          pair.closed = true;
          void wsHandlers.close!(pair.server as never, 1006, "");
          queueMicrotask(() => pair.client.onclose?.());
        },
        drain() {
          if (pair.closed) return;
          pair.backpressure = false;
          void wsHandlers.drain!(pair.server as never);
        },
      };
      pairs.push(pair);
      activePair = pair;
      queueMicrotask(() => {
        if (pair.closed) return;
        void wsHandlers.open!(pair.server as never);
        pair.client.onopen?.();
      });
      return pair.client as unknown as WebSocket;
    },
  });

  const flush = async () => {
    for (let i = 0; i < 8; i++) await Bun.sleep(0);
  };

  const append = (thread: string, kind: "prompt" | "assistant" | "stop" | "tick", text: string) => {
    const list = entriesByThread.get(thread)!;
    const id = nextEntryId++;
    ts += 250;
    if (kind === "prompt") {
      list.push({ id, kind: "pi.user", model: [{ role: "user", content: text, timestamp: ts }] });
    } else if (kind === "assistant") {
      list.push({
        id,
        kind: "pi.assistant",
        model: [
          { role: "assistant", content: [{ type: "text", text }], timestamp: ts, durationMs: 50, stopReason: "stop" },
        ],
      });
    } else if (kind === "stop") {
      list.push({ id, kind: "slk.stopped", data: { at: ts } });
    } else {
      const prompt = list.findLast((e) => e.kind === "pi.user");
      if (prompt) list.push({ id, kind: "slk.ticked", data: { reply: prompt.id, box: 0, ticked: id % 2 === 0 } });
    }
    for (const w of watches) if (w.thread === thread) pumpWatch(w);
  };

  const toggleUnread = (threadId: string) => {
    threads = threads.map((t) => (t.id === threadId ? { ...t, unread: !t.unread } : t));
    for (const fn of listListeners) fn();
  };

  const freshDoc = (thread: string) => {
    const entries = entriesByThread.get(thread) ?? [];
    const items: TranscriptItem[] = entries.map((entry) => ({ kind: "entry", entry }) as unknown as TranscriptItem);
    return documentOf({ items, docs: {} } as unknown as TranscriptView);
  };

  return {
    sync,
    append,
    toggleUnread,
    freshDoc,
    flush,
    get activePair() {
      return activePair;
    },
    injectRaw(raw: string) {
      if (activePair && !activePair.closed) void wsHandlers.message!(activePair.server as never, raw);
    },
    getThreads: () => threads,
    getProjects: () => projects,
  };
}

test("stateful invariant: transport + web/sync + web/transcript converge under backpressure, drops, and malformed frames", async () => {
  type Op =
    | { kind: "append"; thread: "1" | "2"; entryKind: "prompt" | "assistant" | "stop" | "tick"; text: string }
    | { kind: "open"; thread: "1" | "2" }
    | { kind: "close"; thread: "1" | "2" }
    | { kind: "backpressure"; on: boolean }
    | { kind: "drop" }
    | { kind: "toggleUnread"; thread: "1" | "2" }
    | { kind: "malformed" };

  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      kind: fc.constant("append" as const),
      thread: fc.constantFrom("1" as const, "2" as const),
      entryKind: fc.constantFrom("prompt" as const, "assistant" as const, "stop" as const, "tick" as const),
      text: fc.stringMatching(/^[a-z0-9 ]{1,12}$/),
    }),
    fc.record({ kind: fc.constant("open" as const), thread: fc.constantFrom("1" as const, "2" as const) }),
    fc.record({ kind: fc.constant("close" as const), thread: fc.constantFrom("1" as const, "2" as const) }),
    fc.record({ kind: fc.constant("backpressure" as const), on: fc.boolean() }),
    fc.record({ kind: fc.constant("drop" as const) }),
    fc.record({ kind: fc.constant("toggleUnread" as const), thread: fc.constantFrom("1" as const, "2" as const) }),
    fc.record({ kind: fc.constant("malformed" as const) }),
  );

  const origError = console.error;
  console.error = () => {};
  try {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 5, maxLength: 20 }), async (ops) => {
        const h = makeHarness();
        const openThreads = new Map<string, ReturnType<typeof h.sync.open>>();
        try {
          await h.flush();
          for (const op of ops) {
            if (op.kind === "append") {
              h.append(op.thread, op.entryKind, op.text);
            } else if (op.kind === "open") {
              openThreads.set(op.thread, h.sync.open(op.thread));
            } else if (op.kind === "close") {
              h.sync.close(op.thread);
              openThreads.delete(op.thread);
            } else if (op.kind === "backpressure") {
              if (h.activePair) {
                if (op.on) h.activePair.backpressure = true;
                else h.activePair.drain();
              }
            } else if (op.kind === "drop") {
              h.activePair?.drop();
              await h.flush();
              // Wake immediately instead of waiting for backoff timer so tests stay fast.
              h.sync.wake();
            } else if (op.kind === "toggleUnread") {
              h.toggleUnread(op.thread);
            } else if (op.kind === "malformed") {
              h.injectRaw("{not json");
            }
            await h.flush();
          }

          // Release any remaining backpressure, ensure connected, and settle.
          if (h.activePair) h.activePair.drain();
          if (h.sync.status.get() === "connecting") h.sync.wake();
          await h.flush();

          // Lists converge identically.
          expect(h.sync.status.get()).toBe("connected");
          expect(h.sync.projects.get()).toEqual(h.getProjects());
          expect(h.sync.threads.get()).toEqual(h.getThreads());

          // Every open thread's document converges identically to a fresh load from the server.
          for (const [id, open] of openThreads) {
            let view = open.get().view;
            expect(view).toBeDefined();
            // Fill any gap or earlier items if reconnect spanned >30 entries.
            while (view && view.items.some((item) => item.kind === "gap")) {
              const gap = view.items.find((item) => item.kind === "gap")!;
              await open.fillGap(gap);
              view = open.get().view;
            }
            while (view && view.items.some((item) => item.kind === "earlier")) {
              await open.loadEarlier();
              view = open.get().view;
            }
            expect(documentOf(view!)).toEqual(h.freshDoc(id));
          }
        } finally {
          h.sync.stop();
        }
      }),
      { numRuns: 40 },
    );
  } finally {
    console.error = origError;
  }
});

// --- 2. Safe git inspection invariants (host/changes.ts & host/references.ts) ----------------------------------------

test("static invariant: host/ only invokes allowlisted safe git subcommands and disables unsafe config", () => {
  const allowedSubcommands = new Set(["rev-parse", "symbolic-ref", "ls-tree", "ls-files", "cat-file"]);
  const hostDir = join(import.meta.dir, "..", "host");
  let checked = 0;
  for (const name of new Bun.Glob("*.ts").scanSync(hostDir)) {
    const src = readFileSync(join(hostDir, name), "utf8");
    for (const match of src.matchAll(/\b(?:git|listed)\(\s*\w+\s*,\s*\[([^\]]+)\]/g)) {
      const firstArg = /["']([^"']+)["']/.exec(match[1]!)?.[1];
      expect(firstArg).toBeDefined();
      expect(allowedSubcommands.has(firstArg!)).toBe(true);
      checked += 1;
    }
  }
  // Ensure the scan actually checked all git invocations and cannot pass vacuously.
  expect(checked).toBeGreaterThanOrEqual(8);
  const refs = readFileSync(join(hostDir, "references.ts"), "utf8");
  expect(refs).toContain("core.fsmonitor=false");
  expect(refs).toContain('GIT_NO_LAZY_FETCH: "1"');
  expect(refs).toContain('GIT_ALLOW_PROTOCOL: ""');
  // git is started in one other place, to unpack a commit: `read-tree` runs the filters of the configuration, so there it
  // reads none, neither the repository's (`GIT_DIR` is another) nor the user's.
  const starts = [...new Bun.Glob("*.ts").scanSync(hostDir)]
    .filter((name) => /\bgitProgram\(\)/.test(readFileSync(join(hostDir, name), "utf8")))
    .sort();
  expect(starts).toEqual(["references.ts", "worktrees.ts"]);
  // By its name only to learn where it is.
  const named = [...new Bun.Glob("*.ts").scanSync(hostDir)].flatMap(
    (name) => readFileSync(join(hostDir, name), "utf8").match(/\[\s*["'`]git["'`][^\]]*\]/g) ?? [],
  );
  expect(named).toEqual(['["git", "--exec-path"]']);
  const unpack = readFileSync(join(hostDir, "worktrees.ts"), "utf8");
  expect(unpack.match(/\[gitProgram\(\)[^\]]*\]/g)).toEqual([
    '[gitProgram(), ...gitOptions, "read-tree", "--reset", "-u", commit]',
  ]);
  for (const line of [
    "env.GIT_DIR = empty;",
    'env.GIT_CONFIG_GLOBAL = "/dev/null";',
    'env.GIT_CONFIG_NOSYSTEM = "1";',
  ]) {
    expect(unpack).toContain(line);
  }
});

test("property: folderChanges summary counts and statuses always agree with folderFile diffs on real git repos", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "slk-inv-git-")));
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });

  const runGit = (...args: string[]) => {
    const res = Bun.spawnSync(["git", ...args], {
      cwd: repo,
      env: {
        ...process.env,
        HOME: root,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    });
    if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
  };

  try {
    runGit("init", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "line1\nline2\n");
    writeFileSync(join(repo, "b.txt"), "alpha\nbeta");
    writeFileSync(join(repo, "c.txt"), "stay\n");
    runGit("add", ".");
    runGit("commit", "-m", "init");

    type EditOp =
      | { kind: "write"; file: "a.txt" | "b.txt" | "new1.txt" | "new2.txt"; content: string }
      | { kind: "delete"; file: "a.txt" | "b.txt" | "new1.txt" | "new2.txt" }
      | { kind: "binary"; file: "bin.dat" }
      | { kind: "symlink"; file: "link.txt"; target: string };

    const opArb: fc.Arbitrary<EditOp> = fc.oneof(
      fc.record({
        kind: fc.constant("write" as const),
        file: fc.constantFrom("a.txt" as const, "b.txt" as const, "new1.txt" as const, "new2.txt" as const),
        content: fc
          .tuple(
            fc.array(fc.constantFrom("line1", "line2", "alpha", "gamma", "+plus", "-minus", ""), { maxLength: 6 }),
            fc.boolean(),
          )
          .map(([lines, nl]) => (lines.length === 0 ? "" : lines.join("\n") + (nl ? "\n" : ""))),
      }),
      fc.record({
        kind: fc.constant("delete" as const),
        file: fc.constantFrom("a.txt" as const, "b.txt" as const, "new1.txt" as const, "new2.txt" as const),
      }),
      fc.record({ kind: fc.constant("binary" as const), file: fc.constant("bin.dat" as const) }),
      fc.record({
        kind: fc.constant("symlink" as const),
        file: fc.constant("link.txt" as const),
        target: fc.constantFrom("a.txt", "missing.txt"),
      }),
    );

    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 8 }), async (ops) => {
        // Reset working tree to HEAD before each sequence.
        runGit("checkout", "--", ".");
        for (const extra of ["new1.txt", "new2.txt", "bin.dat", "link.txt"]) {
          rmSync(join(repo, extra), { force: true });
        }

        for (const op of ops) {
          const target = join(repo, op.file);
          if (op.kind === "write") writeFileSync(target, op.content);
          else if (op.kind === "delete") rmSync(target, { force: true });
          else if (op.kind === "binary") writeFileSync(target, Buffer.from([0, 1, 2, 255]));
          else if (op.kind === "symlink") {
            rmSync(target, { force: true });
            symlinkSync(op.target, target);
          }
        }

        const summary = await folderChanges(repo, home, async () => []);
        expect(summary.git).toBe(true);
        expect(summary.branch).toBe("main");

        // Paths are strictly sorted and unique.
        for (let i = 1; i < summary.files.length; i++) {
          expect(summary.files[i - 1]!.path < summary.files[i]!.path).toBe(true);
        }

        // Every listed file agrees with folderFile on status, size, hidden, and patch line counts.
        for (const file of summary.files) {
          const detail = await folderFile(repo, home, file.path, () => Promise.resolve([]));
          expect(detail.path).toBe(file.path);
          expect(detail.status).toBe(file.status);
          expect(detail.size).toBe(file.size);
          if (detail.hidden === "" && file.added !== null && file.removed !== null) {
            expect(counted(detail.patch)).toEqual({ added: file.added, removed: file.removed });
          } else if (detail.hidden !== "") {
            expect(file.added).toBeNull();
            expect(file.removed).toBeNull();
          }
        }
      }),
      { numRuns: 15 },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
