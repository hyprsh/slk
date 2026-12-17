// APNs for the slk app on iOS (docs/architecture.md): the host sends the notifications of web push to a fake
// APNs (test/apns-service.ts) as well, over HTTP/2 with a provider token, and the badge alone when it drops. Like the
// other tests of the host these run from source and against both executables.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Thread } from "../host/contract.ts";
import { apnsEnvironment, deviceToken, startApnsService, teamId } from "./apns-service.ts";
import { refused, start } from "./engine.ts";
import { newFolder, until } from "./host.ts";
import type { Reply } from "./provider.ts";
import { pushEnvironment, startPushService } from "./push-service.ts";

type Host = Awaited<ReturnType<typeof start>>;
type Service = ReturnType<typeof startApnsService>;

const bash: Reply = { chunks: [], tool: { name: "bash", args: { command: "echo hi", description: "Says hi." } } };
const question: Reply = {
  chunks: [],
  tool: { name: "ask_user", args: { question: "Which clock?", options: [{ title: "A" }, { title: "B" }] } },
};
const refusal: Reply = { chunks: [], fail: "The model refused to complete the request" };

/**
 * A host whose data folder has the APNs key and config of `service` (none with `installed: false`), which sends to
 * `service`, or to `sandbox` for a device of that environment, with a device of the app subscribed.
 */
async function apnsHost(
  options: {
    installed?: boolean;
    sandbox?: (production: Service) => Service;
    env?: Record<string, string>;
    more?: { stop(): Promise<void> | void }[];
  } = {},
) {
  const service = startApnsService();
  const sandbox = options.sandbox?.(service);
  const folder = newFolder();
  if (options.installed !== false) service.install(join(folder, "data"));
  const host = await start({ folder, env: { ...apnsEnvironment(service, sandbox), ...options.env } });
  const device = deviceToken();
  await host.sync.subscribeApns({ token: device, environment: "production" });
  const dispose = host[Symbol.asyncDispose];
  return Object.assign(host, {
    service,
    sandbox,
    device,
    async [Symbol.asyncDispose]() {
      await dispose();
      await service.stop();
      await sandbox?.stop();
      for (const one of options.more ?? []) await one.stop();
    },
  });
}
/** The devices the host keeps, from its data folder. */
const kept = (host: Host): { token: string; environment: string; added: number }[] => {
  const file = join(host.home, "apns-devices.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
};
async function run(host: Host, thread: Thread, ...replies: Reply[]) {
  host.provider.script(...replies);
  await host.sync.send(thread.id, "Go on");
  return host.row(thread, (row) => row.state !== "working");
}
const read = (host: Host, thread: Thread) => host.sync.updateThread(thread.id, { unread: false });

test("a notification for each need as it starts, once, with the thread to open, and the badge alone when it drops", async () => {
  const web = startPushService();
  await using host = await apnsHost({ env: pushEnvironment(web), more: [web] });
  const { service, device } = host;
  // A device of web push beside it gets the same, as before.
  const { endpoint, p256dh, auth } = web.subscription();
  await host.sync.subscribePush({ endpoint, p256dh, auth, origin: "https://slk.example.ts.net", device: "Pixel" });
  const project = await host.project("Ridgeline");
  const one = await host.thread(project);

  host.provider.script({ chunks: ["The covers are on staging."] });
  await host.sync.send(one.id, "Publish the covers");
  const [finished] = await service.until(1);
  expect(finished).toMatchObject({
    device,
    header: { alg: "ES256", kid: service.keyId },
    claims: { iss: teamId },
    pushType: "alert",
    priority: "10",
    collapseId: one.id,
  });
  expect(finished!.payload).toEqual({
    aps: {
      alert: { title: "Ridgeline · Publish the covers", body: "Finished" },
      badge: 1,
      sound: "default",
      "thread-id": one.id,
      // It wakes the app too, which ends the thread's Live Activity.
      "content-available": 1,
    },
    thread: one.id,
  });
  expect(Math.abs(finished!.claims.iat - Date.now() / 1000)).toBeLessThan(60);
  expect(Number(finished!.expiration) - Date.now() / 1000).toBeGreaterThan(23 * 3600);
  await web.until(1);

  // Another reply while it is unread is no new need; a second one after it was read replaces the first (its collapse
  // id). Reading it sends the badge alone, at 0.
  await run(host, one, { chunks: ["And the index."] });
  await read(host, one);
  const [, cleared] = await service.until(2);
  expect(cleared).toMatchObject({ pushType: "alert", priority: "5", expiration: "0", collapseId: null });
  expect(cleared!.payload).toEqual({ aps: { badge: 0 } });
  await run(host, one, { chunks: ["Done."] });
  const [, , again] = await service.until(3);
  expect(again).toMatchObject({ collapseId: one.id, payload: { aps: { badge: 1 } } });

  // A permission in another thread: the badge counts both.
  const two = await host.thread(project);
  const watched = await host.watch(two.id);
  await run(host, two, bash);
  const asked = (await service.until(4))[3]!;
  expect(asked.payload.aps).toMatchObject({
    alert: { body: "Wants to run a command\necho hi" },
    badge: 2,
    "thread-id": two.id,
  });
  // Its Live Activity goes on: the app is not woken.
  expect(asked.payload.aps).not.toHaveProperty("content-available");
  expect(asked.collapseId).toBe(two.id);

  // The permission is answered: the thread works, and the badge drops to 1, alone. It asks a question then: the
  // thread waits again, for another reason.
  const permission = await until(
    () => watched.view.items.find((item) => item.kind === "entry" && item.entry.kind === "slk.permission"),
    (item) => item !== undefined,
  );
  host.provider.script(question);
  await host.sync.decide(two.id, Number(permission!.kind === "entry" && permission!.entry.id), "once");
  const answer = (await service.until(6))[5]!;
  expect(answer.payload.aps).toMatchObject({
    alert: { body: "Asks you a question\nWhich clock?\n1. A\n2. B" },
    badge: 2,
  });

  // A failure.
  const three = await host.thread(project);
  await run(host, three, refusal);
  const failed = (await service.until(7))[6]!;
  expect(failed.payload).toMatchObject({
    aps: { alert: { body: "Failed: The model refused the request" }, badge: 3 },
    thread: three.id,
  });

  // The badge drops as the threads are dealt with, one push of it alone each time.
  await host.sync.stopThread(two.id);
  await service.until(8);
  await read(host, one);
  await service.until(9);
  await web.until(5);
  await Bun.sleep(200);
  expect(
    service.received.map(({ payload }) => payload.aps.alert?.body.split("\n")[0] ?? `badge ${payload.aps.badge}`),
  ).toEqual([
    "Finished",
    "badge 0",
    "Finished",
    "Wants to run a command",
    "badge 1",
    "Asks you a question",
    "Failed: The model refused the request",
    "badge 2",
    "badge 1",
  ]);
  // One provider token for all of them.
  expect(new Set(service.received.map(({ jwt }) => jwt)).size).toBe(1);
  expect(service.refused).toEqual([]);
  expect(web.received.map((push) => push.payload.notification.body)).toEqual([
    "Finished",
    "Finished",
    "Wants to run a command",
    "Asks you a question",
    "Failed: The model refused the request",
  ]);
}, 20_000);

/** Answers from a notification, as the app does (ios/): a request of its own, with the cookie of its web view. */
const answer = (host: Host, body: object, cookie = host.cookie) =>
  fetch(`${host.url}/api/answer`, { method: "POST", headers: { cookie }, body: JSON.stringify(body) });
const command = (text: string): Reply => ({
  chunks: [],
  tool: { name: "bash", args: { command: text, description: "Does it." } },
});

test("a permission and a question are answered from their notification, each once, and what still waits is told", async () => {
  await using host = await apnsHost();
  const { service } = host;
  const thread = await host.thread(await host.project("Ridgeline"));
  host.provider.script(
    {
      chunks: [],
      tool: [
        { name: "bash", args: { command: "echo one > one.txt", description: "One." } },
        { name: "bash", args: { command: "echo two > two.txt", description: "Two." } },
      ],
    },
    question,
    { chunks: ["It is clock B."] },
  );
  await host.sync.send(thread.id, "Go on");
  const first = (await service.until(1))[0]!.payload;
  expect(first.aps.category).toBe("permission");
  expect(first.ask).toBeNumber();
  const shown = first.aps.alert!.body;
  expect(shown).toMatch(/^Wants to run a command\necho (one|two) > \1\.txt$/);

  // Nobody else's, and nothing of the thread changes for an answer that does not fit.
  const allow = { thread: thread.id, permission: first.ask, decision: "once" };
  expect((await answer(host, allow, "slk=wrong")).status).toBe(401);
  expect((await answer(host, { ...allow, decision: "yes" })).status).toBe(400);
  expect((await answer(host, { ...allow, permission: first.ask! + 1000 })).status).toBe(400);
  expect((await answer(host, allow)).status).toBe(204);
  // Once: the need is no longer the one the notification was of.
  const late = await answer(host, allow);
  expect([late.status, await late.text()]).toEqual([400, "This permission is not waiting for an answer."]);

  // The other one still waits: it gets a notification of its own.
  const second = (await service.until(2))[1]!.payload;
  expect(second.aps.category).toBe("permission");
  expect(second.ask).not.toBe(first.ask);
  expect(second.aps.alert!.body).not.toBe(shown);
  expect((await answer(host, { thread: thread.id, permission: second.ask, decision: "decline" })).status).toBe(204);

  const asked = await until(
    async () => service.received.at(-1)!.payload,
    (payload) => payload.aps.category?.startsWith("question") === true,
  );
  expect(asked.aps).toMatchObject({
    category: "question-2",
    alert: { body: "Asks you a question\nWhich clock?\n1. A\n2. B" },
  });
  expect((await answer(host, { thread: thread.id, question: asked.ask, option: 2 })).status).toBe(400);
  expect((await answer(host, { thread: thread.id, question: asked.ask, option: 1 })).status).toBe(204);
  await host.row(thread, (row) => row.state === "idle");
  const allowed = shown.includes("one") ? "one.txt" : "two.txt";
  expect(existsSync(join(thread.folder, allowed))).toBe(true);
  expect(existsSync(join(thread.folder, allowed === "one.txt" ? "two.txt" : "one.txt"))).toBe(false);
}, 20_000);

const choice = (options: { title: string; description?: string }[]): Reply => ({
  chunks: [],
  tool: { name: "ask_user", args: { question: "What now?", options } },
});

test("a notification offers to allow only what it shows whole: not a long command, one with a secret or hidden characters, or a file's change", async () => {
  await using host = await apnsHost();
  const { service } = host;
  const project = await host.project("Ridgeline");
  const outside = join(newFolder(), "notes.md");
  for (const [reply, body, category] of [
    [command(`echo ${"x".repeat(600)}`), "Wants to run a command", "decline"],
    [
      command("curl -H 'Authorization: Bearer abcdefghijklmnop' https://example.com"),
      "Wants to run a command",
      "decline",
    ],
    [command("echo safe \u202e txt.exe"), "Wants to run a command", "decline"],
    [command("rm -rf a\u00a0b"), "Wants to run a command", "decline"],
    [command("ls \u2028\u2028; rm -rf b"), "Wants to run a command", "decline"],
    [command("echo a\ufe01\ufe02"), "Wants to run a command", "decline"],
    [command(`ls${" ".repeat(400)}; rm -rf b`), "Wants to run a command", "decline"],
    [command("mysql --password hunter2secret"), "Wants to run a command", "decline"],
    [command("curl -u admin:hunter2secret https://example.com"), "Wants to run a command", "decline"],
    [
      choice([{ title: "Clean up", description: "Also deletes the old database" }, { title: "Stop" }]),
      "Asks you a question\nWhat now?\n1. Clean up: Also deletes the old database\n2. Stop",
      "question-2",
    ],
    [choice([{ title: "A\n2. B" }, { title: "C" }]), "Asks you a question", undefined],
    [
      { chunks: [], tool: { name: "write", args: { path: outside, content: "Hi" } } },
      expect.stringMatching(/^Wants to write a file\n\/.*notes\.md$/),
      "decline",
    ],
    [
      { chunks: [], tool: { name: "read", args: { path: outside } } },
      expect.stringMatching(/^Wants to read a file\n\/.*notes\.md$/),
      "permission",
    ],
  ] as [Reply, string, string | undefined][]) {
    const before = service.received.length;
    await run(host, await host.thread(project), reply);
    const { payload } = (await service.until(before + 1))[before]!;
    expect([payload.aps.alert!.body, payload.aps.category]).toEqual([body, category]);
  }
}, 20_000);

test("a device is kept once, the owner's alone; one that APNs says is gone is removed, and nothing secret is logged", async () => {
  await using host = await apnsHost();
  const { service, device } = host;
  const file = join(host.home, "apns-devices.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  // Given again, as the page does on every connection: kept once. Upper case is the same token.
  await host.sync.subscribeApns({ token: device.toUpperCase(), environment: "production" });
  const second = deviceToken();
  const third = deviceToken();
  await host.sync.subscribeApns({ token: second, environment: "production" });
  await host.sync.subscribeApns({ token: third, environment: "production" });
  expect(kept(host).map(({ token }) => token)).toEqual([device, second, third]);

  service.answer(device, { status: 410, reason: "Unregistered" });
  service.answer(second, { status: 400, reason: "BadDeviceToken" });
  service.answer(third, { status: 500, reason: "InternalServerError" });
  const thread = await host.thread(await host.project());
  await run(host, thread, { chunks: ["Done."] });
  await service.until(3);
  await until(
    () => kept(host),
    (list) => list.length === 1,
  );
  expect(kept(host)).toEqual([{ token: third, environment: "production", added: expect.any(Number) }]);

  // The next notification goes to the one that is left.
  await read(host, thread);
  await service.until(4);
  expect(service.received[3]!.device).toBe(third);

  const { stdout, stderr } = await host.stop({ keep: true });
  const log = stdout.split("\n").slice(1).join("\n") + stderr;
  const what = `slk: push: notification of thread ${thread.id}: APNs answered`;
  expect(log).toContain(`${what} 410 Unregistered for …${device.slice(-6)}: the device is removed`);
  expect(log).toContain(`APNs answered 400 BadDeviceToken for …${second.slice(-6)}: the device is removed`);
  expect(log).toContain(`APNs answered 500 InternalServerError for …${third.slice(-6)}\n`);
  const pem = readFileSync(join(host.home, "apns", `AuthKey_${service.keyId}.p8`), "utf8");
  const key = pem.split("\n").slice(1, -2).join("");
  for (const secret of [device, second, third, service.received[0]!.jwt, key, ...key.match(/.{16}/g)!]) {
    expect(log).not.toContain(secret);
    expect(JSON.stringify(host.sync.messages)).not.toContain(secret);
  }
});

test("a device of the sandbox is sent to the sandbox, with the same key", async () => {
  await using host = await apnsHost({ sandbox: (production) => startApnsService(production) });
  const sandbox = host.sandbox!;
  const device = deviceToken();
  await host.sync.subscribeApns({ token: device, environment: "sandbox" });
  await run(host, await host.thread(await host.project()), { chunks: ["Done."] });
  await host.service.until(1);
  await sandbox.until(1);
  expect(host.service.received.map((one) => one.device)).toEqual([host.device]);
  expect(sandbox.received.map((one) => one.device)).toEqual([device]);
  expect(sandbox.received[0]!.jwt).toBe(host.service.received[0]!.jwt);
  expect(kept(host).map((one) => one.environment)).toEqual(["production", "sandbox"]);
});

test("without the key and the config APNs is off, and says so once", async () => {
  await using host = await apnsHost({ installed: false });
  const thread = await host.thread(await host.project());
  await run(host, thread, { chunks: ["Done."] });
  await read(host, thread);
  await run(host, thread, { chunks: ["Done."] });
  await Bun.sleep(200);
  expect(host.service.received).toEqual([]);
  // The device is kept: the owner may add the key, and start slk again.
  expect(kept(host)).toHaveLength(1);
  const { stderr } = await host.stop({ keep: true });
  expect(stderr.match(/APNs is off/g)).toEqual(["APNs is off"]);
  expect(stderr).toContain(`slk: push: APNs is off: there is no ${join(host.home, "apns", "config.json")}`);
});

test("the host takes a device token in hex alone, for one of the two environments", async () => {
  await using host = await apnsHost();
  const notToken = "The device token must be 32 to 100 bytes in hex.";
  for (const token of ["", "ab", "a".repeat(63), "a".repeat(202), "g".repeat(64), `${"a".repeat(64)} `, 7]) {
    await refused(host.sync.subscribeApns({ token, environment: "production" } as never), notToken);
  }
  await refused(
    host.sync.subscribeApns({ token: deviceToken(), environment: "development" } as never),
    "The environment must be sandbox or production.",
  );
  await refused(
    host.sync.subscribeApns({ token: deviceToken(), environment: "production", extra: 1 } as never),
    "Unknown argument: extra",
  );
  expect(kept(host)).toEqual([{ token: host.device, environment: "production", added: expect.any(Number) }]);
});
