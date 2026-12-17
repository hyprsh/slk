// The Live Activities of the slk app on iOS (host/live.ts): a thread that works for a while gets one on every device
// that gave a token to start it, its own token then gets what the thread does, and its end. Against the fake APNs.
import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { asks, onCard } from "../host/showable.ts";
import { apnsEnvironment, deviceToken, type LiveReceived, startApnsService } from "./apns-service.ts";
import { start } from "./engine.ts";
import { queueOf } from "../web/sync.ts";
import { newFolder, until } from "./host.ts";
import type { Reply } from "./provider.ts";

async function liveHost(times = "150,50") {
  const service = startApnsService();
  const folder = newFolder();
  service.install(join(folder, "data"));
  const env = { ...apnsEnvironment(service), SLK_TEST_LIVE: times };
  const host = await start({ folder, env });
  const give = (token: string, thread?: string, cookie = host.cookie) =>
    fetch(`${host.url}/api/live`, {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ token, environment: "production", thread }),
    });
  /** What APNs took for a token, as `event line`. */
  const told = (token: string) =>
    service.received
      .filter(({ device }) => device === token)
      .map(({ payload }) => (payload as unknown as LiveReceived).aps)
      .map((aps) => `${aps.event} ${aps["content-state"].line}`);
  const dispose = host[Symbol.asyncDispose];
  return Object.assign(host, {
    service,
    env,
    give,
    told,
    async [Symbol.asyncDispose]() {
      await dispose();
      await service.stop();
    },
  });
}

test("a thread that works for a while has a Live Activity: started, told what it does and that it waits, and ended", async () => {
  await using host = await liveHost();
  const { service, told, give } = host;
  const [phone, duo] = [deviceToken(), deviceToken()];
  expect((await give(phone, undefined, "")).status).toBe(401);
  expect((await give("xyz")).status).toBe(400);
  expect((await give(phone)).status).toBe(204);
  expect((await give(duo)).status).toBe(204);
  const project = await host.project("Ridgeline");
  await host.sync.updateProject(project.id, { allowAll: true });
  const thread = await host.thread(project);
  host.provider.script(
    { chunks: [], tool: { name: "bash", args: { command: "sleep 2", description: "Waits." } } },
    {
      chunks: [],
      tool: { name: "ask_user", args: { question: "Which clock?", options: [{ title: "A" }, { title: "B" }] } },
    },
    { chunks: ["It is clock B."] },
  );
  await host.sync.send(thread.id, "Plan the walk");
  await service.until(2);
  expect([told(phone), told(duo)]).toEqual([["start Running sleep 2"], ["start Running sleep 2"]]);
  const [first] = service.received;
  expect(first).toMatchObject({ pushType: "liveactivity", priority: "10" });
  const { aps } = first!.payload as unknown as LiveReceived;
  expect(aps).toMatchObject({
    "attributes-type": "ThreadAttributes",
    attributes: { thread: thread.id, project: "Ridgeline" },
    "content-state": { title: "Plan the walk", waits: false },
    alert: { title: "Ridgeline · Plan the walk", body: "Running sleep 2" },
    "input-push-token": 1,
  });
  expect(Math.abs(aps.attributes!.began - Date.now() / 1000)).toBeLessThan(10);
  expect(aps["stale-date"] - aps.timestamp).toBe(900);

  // The app gives the activity's own token, which gets what is so by then, and every change.
  const activity = deviceToken();
  expect((await give(activity, thread.id)).status).toBe(204);
  await until(
    () => told(activity),
    (list) => list.at(-1) === "update Asks you a question",
  );
  expect(told(activity)[0]).toBe("update Running sleep 2");
  const waiting = service.received.findLast(({ device }) => device === activity)!;
  expect(waiting.priority).toBe("10");

  await host.sync.stopThread(thread.id);
  await until(
    () => told(activity),
    (list) => list.at(-1) === "end Stopped",
  );
  const last = service.received.findLast(({ device }) => device === activity)!.payload as unknown as LiveReceived;
  expect(last.aps["dismissal-date"]).toBe(last.aps.timestamp);
  // Nothing more to it, and the devices keep the tokens that start the next one.
  const file = join(host.home, "apns-live.json");
  expect(JSON.parse(readFileSync(file, "utf8")).map(({ token }: { token: string }) => token)).toEqual([phone, duo]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  // The token of one that has ended meanwhile gets the end.
  const late = deviceToken();
  await give(late, thread.id);
  await until(
    () => told(late),
    (list) => list.length === 1,
  );
  expect(told(late)).toEqual(["end Stopped"]);
  expect(service.refused).toEqual([]);
}, 20_000);

test("a short reply has no Live Activity, nor has a thread that a visible page shows; a token that is gone is forgotten", async () => {
  await using host = await liveHost("400,50");
  const { service, told, give } = host;
  const phone = deviceToken();
  await give(phone);
  const project = await host.project("Ridgeline");
  await host.sync.updateProject(project.id, { allowAll: true });
  await host.ask(await host.thread(project), "Hello", "Hi.");
  await Bun.sleep(600);
  expect(told(phone)).toEqual([]);

  const thread = await host.thread(project);
  host.sync.present(thread.id, true);
  host.provider.script(
    {
      chunks: [],
      tool: { name: "bash", args: { command: "echo --password hunter2secret; sleep 3", description: "Waits." } },
    },
    { chunks: ["Done."] },
  );
  await host.sync.send(thread.id, "Wait");
  await Bun.sleep(900);
  expect(told(phone)).toEqual([]);
  // The page is hidden: the thread still works, and has one then.
  service.answer(phone, { status: 410, reason: "Unregistered" });
  host.sync.present(thread.id, false);
  await service.until(1);
  expect(told(phone)).toEqual(["start Running a command"]);
  await until(
    () => readFileSync(join(host.home, "apns-live.json"), "utf8"),
    (text) => text === "[]",
  );
}, 20_000);

test("an activity outlives the host: the next one ends it", async () => {
  await using first = await liveHost();
  const { service, told, give } = first;
  await give(deviceToken());
  const project = await first.project("Ridgeline");
  await first.sync.updateProject(project.id, { allowAll: true });
  const thread = await first.thread(project);
  first.provider.script({ chunks: [], tool: { name: "bash", args: { command: "sleep 30", description: "Waits." } } });
  await first.sync.send(thread.id, "Wait");
  await service.until(1);
  const activity = deviceToken();
  await give(activity, thread.id);
  await service.until(2);
  await first.stop({ keep: true });
  await using second = await start({
    folder: first.folder,
    env: first.env,
    replies: [{ chunks: ["It was interrupted."] }],
  });
  await until(
    () => told(activity),
    (list) => list.at(-1) === "end Finished",
  );
  expect((await second.row(thread, (row) => row.state === "idle")).lastLine).toBe("It was interrupted.");
}, 20_000);

/** A reply that runs a command which names itself, for `seconds`. */
const runs = (command: string): Reply => ({
  chunks: [],
  tool: { name: "bash", args: { command, description: "Waits." } },
});

test("the token of an earlier run's activity ends that one, and the next run still has one of its own", async () => {
  await using host = await liveHost("400,50");
  const { service, told, give } = host;
  const phone = deviceToken();
  await give(phone);
  const project = await host.project("Ridgeline");
  await host.sync.updateProject(project.id, { allowAll: true });
  const thread = await host.thread(project);
  host.provider.script(runs("sleep 1"), { chunks: ["One."] });
  await host.sync.send(thread.id, "First");
  await service.until(1);
  await host.row(thread, (row) => row.state === "idle");
  // The device is gone with its last token, and gives a new one: the next run starts again.
  service.answer(phone, { status: 410, reason: "Unregistered" });
  host.provider.script(runs("sleep 3"), { chunks: ["Two."] });
  await host.sync.send(thread.id, "Second");
  const late = deviceToken();
  expect((await give(late, thread.id)).status).toBe(204);
  await until(
    () => told(late),
    (list) => list.length === 1,
  );
  expect(told(late)[0]).toStartWith("end ");
  await service.until(3);
  expect(told(phone)).toEqual(["start Running sleep 1", "start Running sleep 3"]);
  await host.row(thread, (row) => row.state === "idle");
  const again = deviceToken();
  await give(again);
  host.provider.script(runs("sleep 1"), { chunks: ["Three."] });
  await host.sync.send(thread.id, "Third");
  await until(
    () => told(again),
    (list) => list.length === 1,
  );
  expect(told(late)).toHaveLength(1);
  expect((await give(deviceToken(), "999")).status).toBe(400);
}, 20_000);

test("a second device's token does not take an update from the first", async () => {
  await using host = await liveHost("150,1500");
  const { told, give, service } = host;
  await give(deviceToken());
  const project = await host.project("Ridgeline");
  await host.sync.updateProject(project.id, { allowAll: true });
  const thread = await host.thread(project);
  host.provider.script(runs("sleep 1"), runs("sleep 4"), { chunks: ["Done."] });
  await host.sync.send(thread.id, "Walk");
  await service.until(1);
  const [phone, duo] = [deviceToken(), deviceToken()];
  await give(phone, thread.id);
  // The next command runs, and the phone's update of it waits for its turn.
  await Bun.sleep(1200);
  await give(duo, thread.id);
  await until(
    () => [told(phone).at(-1), told(duo).at(-1)],
    (last) => last.every((one) => one === "update Running sleep 4"),
  );
}, 20_000);

test("a thread that ends wakes the app where its activity gave no token, which asks what still works", async () => {
  await using host = await liveHost();
  const { give, service } = host;
  const [phone, device] = [deviceToken(), deviceToken()];
  await host.sync.subscribeApns({ token: device, environment: "production" });
  await give(phone);
  const working = async (cookie = host.cookie) => fetch(`${host.url}/api/live`, { headers: { cookie } });
  const wakes = () => service.received.filter(({ pushType }) => pushType === "background");
  expect((await working("")).status).toBe(401);
  const project = await host.project("Ridgeline");
  await host.sync.updateProject(project.id, { allowAll: true });
  const thread = await host.thread(project);
  // On screen on the Mac when it ends: no notification would wake the app.
  const ends = async (token?: string) => {
    host.provider.script(runs("sleep 2"), { chunks: ["Done."] });
    const before = host.told(phone).length;
    await host.sync.send(thread.id, "Walk");
    await until(
      () => host.told(phone),
      (list) => list.length > before,
    );
    if (token) await give(token, thread.id);
    expect(await (await working()).json()).toEqual([thread.id]);
    host.sync.present(thread.id, true);
    await host.row(thread, (row) => row.state === "idle");
    host.sync.present(thread.id, false);
    expect(await (await working()).json()).toEqual([]);
  };
  await ends();
  await until(wakes, (list) => list.length === 1);
  // Not kept for a device APNs cannot reach, where it would take the place of a notification.
  expect(wakes()[0]).toMatchObject({ device, priority: "5", expiration: "0" });
  expect(wakes()[0]!.payload).toEqual({ aps: { "content-available": 1 } } as never);
  // One whose token the host has is ended by it.
  const activity = deviceToken();
  await ends(activity);
  await until(
    () => host.told(activity),
    (list) => list.at(-1) === "end Finished",
  );
  await Bun.sleep(200);
  expect(wakes()).toHaveLength(1);
  await host.printed(`slk: push: wake-up for the end of thread ${thread.id}: APNs took it for …${device.slice(-6)}`);
  expect(service.refused).toEqual([]);
}, 20_000);

test("the activity of a thread that waits for a permission has what is asked, which goes with each answer", async () => {
  await using host = await liveHost();
  const { give, service } = host;
  const phone = deviceToken();
  await give(phone);
  const project = await host.project("Ridgeline");
  const thread = await host.thread(project);
  const bash = (command: string) => ({ name: "bash", args: { command, description: "Waits." } });
  // The first is allowed for good, so that the thread works long enough for an activity.
  host.provider.script({ chunks: [], tool: bash("sleep 1") }, { chunks: ["Done."] });
  await host.sync.send(thread.id, "Walk");
  const watched = await host.watch(thread.id);
  /** The entries that ask for a permission, newest first, once there are `count`. */
  const asked = (count: number) =>
    until(
      () =>
        watched.view.items
          .flatMap((item) => (item.kind === "entry" && item.entry.kind === "slk.permission" ? [item.entry] : []))
          .reverse(),
      (list) => list.length === count,
    );
  const decide = (permission: number, decision: "once" | "always" | "decline") =>
    host.sync.decide(thread.id, permission, decision);
  await decide((await asked(1))[0]!.id, "always");
  await host.row(thread, (row) => row.state === "idle");

  host.provider.script(
    { chunks: [], tool: bash("sleep 1") },
    { chunks: [], tool: [bash("echo one"), bash("echo two")] },
    { chunks: [], tool: bash("echo --password hunter2secret") },
    { chunks: ["Done."] },
  );
  const before = host.told(phone).length;
  await host.sync.send(thread.id, "Again");
  await until(
    () => host.told(phone),
    (list) => list.length > before,
  );
  const activity = deviceToken();
  await give(activity, thread.id);
  /** What the activity was last sent of the permission that waits. */
  const ask = () =>
    (service.received.findLast(({ device }) => device === activity)?.payload as unknown as LiveReceived | undefined)
      ?.aps["content-state"].ask;
  const [two, one] = await asked(3);
  await until(ask, (now) => now?.id === two!.id);
  expect(ask()).toEqual({ id: two!.id, text: "echo two", whole: true });
  // The thread waits as before, for the other one.
  await decide(two!.id, "once");
  await until(ask, (now) => now?.id === one!.id);
  expect(ask()).toEqual({ id: one!.id, text: "echo one", whole: true });
  expect(service.received.findLast(({ device }) => device === activity)!.priority).toBe("10");
  expect(host.told(activity).at(-1)).toBe("update Wants to run a command");
  await decide(one!.id, "decline");
  // One with a secret is not sent, and cannot be allowed there.
  const [secret] = await asked(4);
  await until(ask, (now) => now?.id === secret!.id);
  expect(ask()).toEqual({ id: secret!.id, text: "", whole: false });
  await decide(secret!.id, "once");
  await until(
    () => host.told(activity),
    (list) => list.at(-1) === "end Finished",
  );
  expect(ask()).toBeUndefined();
  expect(JSON.stringify(service.received)).not.toContain("hunter2secret");
}, 20_000);

test("a permission can be allowed on a Live Activity only when all of it fits there, in plain characters", () => {
  const ask = (command: string) => onCard({ call: "1", tool: "bash", command });
  expect(ask("x".repeat(60))).toEqual({ text: "x".repeat(60), whole: true });
  expect(ask("x".repeat(61)).whole).toBe(false);
  // Wider than they count, or drawn in another order than they run in.
  for (const command of [
    `echo ${"\u2e3b".repeat(38)};sh ./x.sh`,
    `echo ${"\u1100".repeat(50)};sh`,
    "mv ~/\u05d0 ~/\u05d3",
  ]) {
    expect(ask(command).whole).toBe(false);
  }
  expect(ask("echo one\necho two").whole).toBe(false);
  expect(ask("echo --password hunter2secret")).toEqual({ text: "", whole: false });
  expect(onCard({ call: "1", tool: "read", path: "/etc/hosts" })).toEqual({ text: "/etc/hosts", whole: true });
  expect(onCard({ call: "1", tool: "write", path: "/etc/hosts" }).whole).toBe(false);
  // A notification has the room, but not for letters that are written from right to left.
  expect(asks({ call: "1", tool: "bash", command: "x".repeat(61) }).whole).toBe(true);
  expect(asks({ call: "1", tool: "bash", command: "mv ~/\u05d0 ~/\u05d3" }).whole).toBe(false);
});

test("an activity says the step of the plan that is under way, until the reply ends", async () => {
  await using host = await liveHost("400,50");
  const { service, told, give } = host;
  const phone = deviceToken();
  await give(phone);
  const project = await host.project("Ridgeline");
  await host.sync.updateProject(project.id, { allowAll: true });
  const thread = await host.thread(project);
  const secret = "postgres://admin:hunter2secret@db.example.com";
  const long = `Build the view ${"of the list ".repeat(10)}`;
  const plan = (...steps: [title: string, state: string][]): Reply => ({
    chunks: [],
    tool: { name: "plan", args: { steps: steps.map(([title, state]) => ({ title, state })) } },
  });
  host.provider.script(
    plan(["Read the notes", "active"], ["Build the view", "open"]),
    runs("sleep 1.5"),
    // Not what would be a secret on its way to Apple, nor the beginning of one, where a long title is cut.
    plan(["Read the notes", "done"], [`Connect it to the old database at ${secret}`, "active"]),
    runs("sleep 1.4"),
    plan([long, "active"]),
    runs("sleep 1.3"),
    { chunks: ["Built."] },
    runs("sleep 1.2"),
    { chunks: ["Done."] },
  );
  await host.sync.send(thread.id, "Build it");
  await service.until(1);
  expect(told(phone)).toEqual(["start Read the notes"]);
  // A prompt taken back from the queue ends no reply, and the step stays.
  await host.sync.send(thread.id, "Not this");
  const watched = await host.watch(thread.id);
  const [queued] = await until(
    () => queueOf(watched.view),
    (items) => items.length === 1,
  );
  await host.sync.removeFollowUp(thread.id, queued!.id);
  await host.sync.send(thread.id, "And then");
  const activity = deviceToken();
  await give(activity, thread.id);
  await until(
    () => told(activity),
    (list) => list.at(-1) === "end Finished",
  );
  const lines = told(activity).filter((line) => line !== "update Thinking…");
  expect(lines.filter((line, index) => line !== lines[index - 1])).toEqual([
    "update Read the notes",
    "update Running sleep 1.4",
    `update ${long.slice(0, 59).trimEnd()}…`,
    "update Running sleep 1.2",
    "end Finished",
  ]);
}, 20_000);
