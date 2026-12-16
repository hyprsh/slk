// The rich content's host half: a reply's ticked boxes, kept as entries of the thread that the
// model never gets, and which paths a reply names are files of the thread's folder. Like the other tests of the host
// these run from source and against both executables.
import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Ticked } from "../host/contract.ts";
import { refused, start } from "./engine.ts";
import { until } from "./host.ts";

type Host = Awaited<ReturnType<typeof start>>;

/** The ids of a view's entries of a kind. */
async function idsOf(host: Host, thread: string, kind: string) {
  const { view } = await host.watch(thread);
  return view.items.flatMap((item) =>
    item.kind === "entry" && item.entry.kind === kind ? [Number(item.entry.id)] : [],
  );
}

test("a box of a reply is ticked and unticked by entries the model never gets, and only of a reply that is written", async () => {
  await using host = await start();
  const project = await host.project();
  const [thread, other] = [await host.thread(project), await host.thread(project)];
  await host.ask(thread, "Plan it", "- [ ] one\n- [x] two");
  await host.ask(other, "Plan another", "- [ ] three");
  const [prompt] = await idsOf(host, thread.id, "pi.user");
  const [answer] = await idsOf(host, thread.id, "pi.assistant");
  const [theirs] = await idsOf(host, other.id, "pi.user");

  await host.sync.tick(thread.id, prompt!, 0, true);
  await host.sync.tick(thread.id, prompt!, 1, false);
  await host.sync.tick(thread.id, prompt!, 0, false);
  const watched = await host.watch(thread.id);
  const ticks = () =>
    watched.view.items.flatMap((item) =>
      item.kind === "entry" && item.entry.kind === "slk.ticked" ? [item.entry.data as unknown as Ticked] : [],
    );
  await until(ticks, (found) => found.length === 3);
  expect(ticks()).toEqual([
    { reply: prompt!, box: 0, ticked: true },
    { reply: prompt!, box: 1, ticked: false },
    { reply: prompt!, box: 0, ticked: false },
  ]);

  // An answer, a prompt of another thread, an entry that is not there: no reply of this thread.
  const notReply = "This is not a reply of this thread.";
  await refused(host.sync.tick(thread.id, answer!, 0, true), notReply);
  await refused(host.sync.tick(thread.id, theirs!, 0, true), notReply);
  await refused(host.sync.tick(thread.id, 999_999, 0, true), notReply);
  // What the wire carries is checked first.
  await refused(host.sync.tick(thread.id, prompt!, -1, true), "The box must be a whole number from 0 to 9999.");
  await refused(host.sync.tick(thread.id, prompt!, 10_000, true), "The box must be a whole number from 0 to 9999.");
  await refused(host.sync.tick(thread.id, prompt!, 0, "yes" as never), "The tick must be true or false.");

  // A reply that is being written cannot be ticked; the ones before it can.
  const gate = Promise.withResolvers<void>();
  host.provider.script({ chunks: ["- [ ] four", gate.promise, "\n- [ ] five"] });
  await host.sync.send(thread.id, "Plan more");
  await host.row(thread, (row) => row.state === "working");
  const [, writing] = await idsOf(host, thread.id, "pi.user");
  await refused(host.sync.tick(thread.id, writing!, 0, true), "A reply that is being written cannot be ticked.");
  await host.sync.tick(thread.id, prompt!, 1, true);
  gate.resolve();
  await host.row(thread, (row) => row.state === "idle");
  await host.sync.tick(thread.id, writing!, 0, true);
  await until(ticks, (found) => found.length === 5);

  // The next request has the prompts and the replies, and nothing of the ticks.
  await host.ask(thread, "And now?", "Done.");
  const sent = JSON.stringify(host.conversations().at(-1));
  expect(sent).toContain("Plan more");
  expect(sent).not.toContain("ticked");
  expect(sent).not.toContain("slk.");
});

test("of the paths a reply names, the files of the thread's folder are known, judged as a tool's path", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  mkdirSync(join(project.folder, "src"));
  writeFileSync(join(project.folder, "src/scene.ts"), "");
  writeFileSync(join(project.folder, "notes.md"), "");
  writeFileSync(join(host.folder, "outside.md"), "");
  symlinkSync(join(host.folder, "outside.md"), join(project.folder, "out.md"));
  symlinkSync(join(project.folder, "notes.md"), join(project.folder, "in.md"));
  expect(
    await host.sync.paths(thread.id, [
      "src/scene.ts",
      "./notes.md",
      join(project.folder, "notes.md"),
      "in.md",
      "src",
      "missing.ts",
      "out.md",
      "../outside.md",
      join(host.home, "slk.db"),
      "e.g",
    ]),
  ).toEqual(["src/scene.ts", "./notes.md", join(project.folder, "notes.md"), "in.md"]);
  await refused(host.sync.paths(thread.id, Array(201).fill("a.ts")), "The paths must be a list of at most 200.");
  await refused(host.sync.paths(thread.id, [1 as never]), "The path must be a text.");
});
