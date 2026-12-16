// Stateful engine lifecycle model test (#76): drives a real host through randomized sequences of project/thread
// mutations, prompts, follow-ups, stops, resumes, and project deletions, checking inbox, sorting, and lifecycle invariants.
import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { inbox, needs } from "../host/inbox.ts";
import { queueOf } from "../web/sync.ts";
import { held, partial, start, transcript } from "./engine.ts";
import { until } from "./host.ts";

test("stateful invariant: real engine obeys inbox, ordering, archive, and project deletion invariants across random actions", async () => {
  await using host = await start();
  const baseFolder = host.folder;
  let folderSeq = 0;
  const makeFolder = () => {
    const dir = join(baseFolder, `proj-${++folderSeq}`);
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  type Action =
    | { kind: "createProject" }
    | { kind: "createThread"; projIdx: number }
    | { kind: "ask"; threadIdx: number; text: string }
    | { kind: "pin"; threadIdx: number; value: boolean }
    | { kind: "archive"; threadIdx: number; value: boolean }
    | { kind: "unread"; threadIdx: number; value: boolean }
    | { kind: "rename"; threadIdx: number; title: string }
    | { kind: "deleteProject"; projIdx: number };

  const actionArb: fc.Arbitrary<Action> = fc.oneof(
    fc.record({ kind: fc.constant("createProject" as const) }),
    fc.record({ kind: fc.constant("createThread" as const), projIdx: fc.nat(5) }),
    fc.record({
      kind: fc.constant("ask" as const),
      threadIdx: fc.nat(8),
      text: fc.stringMatching(/^[A-Za-z0-9 ]{2,20}$/),
    }),
    fc.record({ kind: fc.constant("pin" as const), threadIdx: fc.nat(8), value: fc.boolean() }),
    fc.record({ kind: fc.constant("archive" as const), threadIdx: fc.nat(8), value: fc.boolean() }),
    fc.record({ kind: fc.constant("unread" as const), threadIdx: fc.nat(8), value: fc.boolean() }),
    fc.record({
      kind: fc.constant("rename" as const),
      threadIdx: fc.nat(8),
      title: fc.stringMatching(/^[A-Za-z0-9 _-]{1,24}$/),
    }),
    fc.record({ kind: fc.constant("deleteProject" as const), projIdx: fc.nat(5) }),
  );

  const activeProjects = new Map<string, { id: string; name: string; folder: string }>();
  const deletedProjects = new Set<string>();
  const threadModel = new Map<string, { project: string; pinned: boolean; archived: boolean; unread: boolean }>();
  const allThreads = () => host.sync.threads.get();
  const rowOf = (id: string) => allThreads().find((t) => t.id === id)!;
  const waitRow = (id: string, done: (r: ReturnType<typeof rowOf>) => boolean) => host.row(rowOf(id), done);

  const checkInvariants = () => {
    const projects = host.projects();
    const threads = allThreads();

    // 1. Every active project has a unique name and folder; deleted projects are marked deleted.
    const liveProjects = projects.filter((p) => !p.deleted);
    expect(new Set(liveProjects.map((p) => p.name)).size).toBe(liveProjects.length);
    expect(new Set(liveProjects.map((p) => p.folder)).size).toBe(liveProjects.length);
    for (const id of deletedProjects) {
      expect(projects.find((p) => p.id === id)?.deleted).toBe(true);
    }

    // 2. Active threads come before archived threads; within each group, pinned come before unpinned.
    let seenArchived = false;
    let seenUnpinnedActive = false;
    let seenUnpinnedArchived = false;
    for (const t of threads) {
      if (t.archived) {
        seenArchived = true;
        if (!t.pinned) seenUnpinnedArchived = true;
        else expect(seenUnpinnedArchived).toBe(false);
      } else {
        expect(seenArchived).toBe(false);
        if (!t.pinned) seenUnpinnedActive = true;
        else expect(seenUnpinnedActive).toBe(false);
      }
      // Every thread of a deleted project is archived.
      if (deletedProjects.has(t.project)) expect(t.archived).toBe(true);
      // Model agreement on pinned/archived/unread.
      const m = threadModel.get(t.id);
      if (m) {
        expect(t.pinned).toBe(m.pinned);
        expect(t.archived).toBe(m.archived);
        expect(t.unread).toBe(m.unread);
      }
    }

    // 3. Inbox agreement invariant.
    const counts = inbox(threads);
    const expectedNeedsYou = threads.filter((t) => {
      const [first] = needs(t);
      return first !== undefined && first !== "unread";
    }).length;
    const expectedUnread = threads.filter((t) => needs(t)[0] === "unread").length;
    expect(counts).toEqual({ needsYou: expectedNeedsYou, unread: expectedUnread });
  };

  // Generate one deterministic-seed batch of 25 actions (runs fast across source, AOT, and no-AOT).
  const actions = fc.sample(actionArb, { seed: 0x51a7_2026, numRuns: 25 });
  // Ensure at least one project and one thread exist first.
  const firstProj = await host.sync.createProject({ name: `P${++folderSeq}`, folder: makeFolder() });
  activeProjects.set(firstProj.id, { id: firstProj.id, name: firstProj.name, folder: firstProj.folder });

  for (const action of actions) {
    const liveProjIds = [...activeProjects.keys()];
    const allThreadIds = [...threadModel.keys()];

    if (action.kind === "createProject") {
      const name = `P${folderSeq + 1}`;
      const folder = makeFolder();
      const created = await host.sync.createProject({ name, folder });
      activeProjects.set(created.id, { id: created.id, name: created.name, folder: created.folder });
      await until(
        () => host.projects().some((p) => p.id === created.id),
        (ok) => ok,
      );
    } else if (action.kind === "createThread" && liveProjIds.length > 0) {
      const projId = liveProjIds[action.projIdx % liveProjIds.length]!;
      const created = await host.sync.createThread({
        project: projId,
        model: { provider: "fake", id: "scripted" },
        effort: "medium",
      });
      threadModel.set(created.id, { project: projId, pinned: false, archived: false, unread: false });
      await until(
        () => allThreads().some((t) => t.id === created.id),
        (ok) => ok,
      );
    } else if (action.kind === "ask" && allThreadIds.length > 0) {
      const tid = allThreadIds[action.threadIdx % allThreadIds.length]!;
      const m = threadModel.get(tid)!;
      // Only ask on threads whose project still exists (non-deleted & non-missing) and is not archived.
      if (!deletedProjects.has(m.project) && !m.archived) {
        const row = rowOf(tid);
        await host.ask(row, action.text.trim() || "hello", "Ok.");
        m.unread = true;
        await waitRow(tid, (r) => r.state === "idle" && r.unread);
      }
    } else if (action.kind === "pin" && allThreadIds.length > 0) {
      const tid = allThreadIds[action.threadIdx % allThreadIds.length]!;
      await host.sync.updateThread(tid, { pinned: action.value });
      threadModel.get(tid)!.pinned = action.value;
      await waitRow(tid, (r) => r.pinned === action.value);
    } else if (action.kind === "archive" && allThreadIds.length > 0) {
      const tid = allThreadIds[action.threadIdx % allThreadIds.length]!;
      const m = threadModel.get(tid)!;
      // Cannot unarchive a thread of a deleted project (or test stays on active projects).
      if (!deletedProjects.has(m.project)) {
        await host.sync.updateThread(tid, { archived: action.value });
        m.archived = action.value;
        await waitRow(tid, (r) => r.archived === action.value);
      }
    } else if (action.kind === "unread" && allThreadIds.length > 0) {
      const tid = allThreadIds[action.threadIdx % allThreadIds.length]!;
      await host.sync.updateThread(tid, { unread: action.value });
      threadModel.get(tid)!.unread = action.value;
      await waitRow(tid, (r) => r.unread === action.value);
    } else if (action.kind === "rename" && allThreadIds.length > 0) {
      const tid = allThreadIds[action.threadIdx % allThreadIds.length]!;
      const title = action.title.trim() || "Renamed";
      await host.sync.updateThread(tid, { title });
      await waitRow(tid, (r) => r.title === title);
    } else if (action.kind === "deleteProject" && liveProjIds.length > 1) {
      const projId = liveProjIds[action.projIdx % liveProjIds.length]!;
      const freed = activeProjects.get(projId)!;
      await host.sync.deleteProject(projId);
      activeProjects.delete(projId);
      deletedProjects.add(projId);
      for (const m of threadModel.values()) {
        if (m.project === projId) m.archived = true;
      }
      await until(
        () => host.projects().find((p) => p.id === projId)?.deleted === true,
        (ok) => ok,
      );
      // Deleting frees the project name and folder immediately for reuse.
      const reused = await host.sync.createProject({ name: freed.name, folder: freed.folder });
      activeProjects.set(reused.id, { id: reused.id, name: reused.name, folder: reused.folder });
      await until(
        () => host.projects().some((p) => p.id === reused.id && !p.deleted),
        (ok) => ok,
      );
    }

    checkInvariants();
  }
});

test("stateful invariant: queued follow-ups survive stop, preserve order across random edit/remove, and run after resume", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await host.watch(thread.id);

  const open = held("Part one");
  host.provider.script(open.reply);
  await host.sync.send(thread.id, "First prompt");
  await until(
    () => partial(watched.view),
    (text) => text === "Part one",
  );

  // Queue initial follow-ups while working, then stop.
  const modelQueue: string[] = [];
  for (const text of ["Q1", "Q2", "Q3", "Q4"]) {
    await host.sync.send(thread.id, text);
    modelQueue.push(text);
  }
  await until(
    () => queueOf(watched.view).map((q) => q.text),
    (texts) => texts.length === modelQueue.length,
  );
  await host.sync.stopThread(thread.id);
  open.release();
  await host.row(thread, (r) => r.state === "stopped");
  expect(queueOf(watched.view).map((q) => q.text)).toEqual(modelQueue);

  // Apply randomized queue edits and removals while stopped.
  type QueueOp = { kind: "edit"; idx: number; text: string } | { kind: "remove"; idx: number };
  const qOpArb: fc.Arbitrary<QueueOp> = fc.oneof(
    fc.record({ kind: fc.constant("edit" as const), idx: fc.nat(5), text: fc.stringMatching(/^E[a-z0-9]{1,8}$/) }),
    fc.record({ kind: fc.constant("remove" as const), idx: fc.nat(5) }),
  );
  const qOps = fc.sample(qOpArb, { seed: 0x51a7_9001, numRuns: 10 });
  for (const op of qOps) {
    const current = queueOf(watched.view);
    if (op.kind === "edit" && current.length > 0) {
      const i = op.idx % current.length;
      await host.sync.editFollowUp(thread.id, current[i]!.id, op.text);
      modelQueue[i] = op.text;
    } else if (op.kind === "remove" && current.length > 1) {
      const i = op.idx % current.length;
      await host.sync.removeFollowUp(thread.id, current[i]!.id);
      modelQueue.splice(i, 1);
    }
    await until(
      () => queueOf(watched.view).map((q) => q.text),
      (texts) => texts.length === modelQueue.length && texts.every((t, idx) => t === modelQueue[idx]),
    );
  }

  // Resume finishes the stopped prompt FIRST, then drains every remaining follow-up in exact FIFO order.
  host.provider.script({ chunks: ["Resumed reply."] }, ...modelQueue.map((_, i) => ({ chunks: [`Reply ${i + 1}.`] })));
  await host.sync.resumeThread(thread.id);
  const lastReply = `Reply ${modelQueue.length}.`;
  await host.row(thread, (r) => r.state === "idle" && r.lastLine === lastReply);
  await until(
    () => transcript(watched.view).length,
    (len) => len === 3 + modelQueue.length * 2,
  );
  expect(transcript(watched.view)).toEqual([
    "First prompt",
    "Part one",
    "Resumed reply.",
    ...modelQueue.flatMap((q, i) => [q, `Reply ${i + 1}.`]),
  ]);
  expect(queueOf(watched.view)).toEqual([]);
});
