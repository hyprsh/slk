// Push: the one rule of who needs the user, and the host sending Web Push to a
// fake push service (test/push-service.ts) when a thread starts needing its user. Like the other tests of the host
// these run from source and against both executables.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Thread } from "../host/contract.ts";
import { inbox, needs } from "../host/inbox.ts";
import { refused, start } from "./engine.ts";
import { startHost, until, when } from "./host.ts";
import type { Reply } from "./provider.ts";
import { pushEnvironment, startPushService } from "./push-service.ts";

type Host = Awaited<ReturnType<typeof start>>;
type Service = ReturnType<typeof startPushService>;

const call = (name: string, args: Record<string, unknown>): Reply => ({ chunks: [], tool: { name, args } });
const bash = call("bash", { command: "echo hi", description: "Says hi." });
const question = call("ask_user", {
  question: "Which clock?",
  options: [{ title: "The reader's" }, { title: "The trail's" }],
});
const refusal: Reply = { chunks: [], fail: "The model refused to complete the request" };

/** A host that sends push to `services`, the first of them its own, with a device subscribed at the first. */
async function pushing(...more: Service[]) {
  const service = startPushService();
  const services = [service, ...more];
  const host = await start({ env: pushEnvironment(...services) });
  const device = await subscribe(host, service);
  const dispose = host[Symbol.asyncDispose];
  return Object.assign(host, {
    service,
    device,
    async [Symbol.asyncDispose]() {
      await dispose();
      for (const one of services) await one.stop();
    },
  });
}
/** Subscribes a device of the host's client at `service`, as a page does. */
async function subscribe(host: Host, service: Service, origin = "https://slk.example.ts.net:8443") {
  const { endpoint, p256dh, auth } = service.subscription();
  await host.sync.subscribePush({ endpoint, p256dh, auth, origin, device: "iPhone" });
  return { endpoint, p256dh, auth, origin };
}
/** The subscriptions the host keeps, from its data folder. */
const kept = (host: Host): { endpoint: string; accepted: boolean; added: number }[] => {
  const file = join(host.home, "push-subscriptions.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
};
/** Sends a prompt that the provider answers with `replies`, and waits until the thread works no longer. */
async function run(host: Host, thread: Thread, ...replies: Reply[]) {
  host.provider.script(...replies);
  await host.sync.send(thread.id, "Go on");
  return host.row(thread, (row) => row.state !== "working");
}
const read = (host: Host, thread: Thread) => host.sync.updateThread(thread.id, { unread: false });

test("the one rule: what waits, then a failure, then a reply not read; an archived thread's unread reply is not counted", () => {
  const row = (change: Partial<Thread>) =>
    ({ state: "idle", waitsFor: [], unread: false, archived: false, ...change }) as Thread;
  expect(needs(row({}))).toEqual([]);
  expect(needs(row({ state: "working" }))).toEqual([]);
  expect(needs(row({ state: "waiting", waitsFor: ["permission"] }))).toEqual(["permission"]);
  expect(needs(row({ state: "waiting", waitsFor: ["permission", "answer"], unread: true }))).toEqual([
    "permission",
    "answer",
    "unread",
  ]);
  expect(needs(row({ state: "failed", unread: true }))).toEqual(["failed", "unread"]);
  expect(needs(row({ unread: true }))).toEqual(["unread"]);
  expect(needs(row({ state: "working", unread: true }))).toEqual(["unread"]);
  expect(needs(row({ unread: true, archived: true }))).toEqual([]);
  // A thread that waits or failed needs its user wherever it is listed.
  expect(needs(row({ state: "failed", archived: true }))).toEqual(["failed"]);
  expect(needs(row({ state: "waiting", waitsFor: ["answer"], archived: true }))).toEqual(["answer"]);
  // A thread counts once, by what it needs most: the badge is the two counts together.
  const rows = [
    row({ state: "waiting", waitsFor: ["answer"], unread: true }),
    row({ state: "failed" }),
    row({ unread: true }),
    row({ unread: true, archived: true }),
    row({ state: "stopped" }),
  ];
  expect(inbox(rows)).toEqual({ needsYou: 2, unread: 1 });
});

test("a push for each need as it starts, once: a reply that finished, a permission, a question and a failure", async () => {
  await using host = await pushing();
  const { service, device } = host;
  const project = await host.project("Ridgeline");
  const one = await host.thread(project);
  const key = await host.sync.pushKey();

  // A reply that finished: the thread is unread.
  host.provider.script({ chunks: ["The covers are on staging."] });
  await host.sync.send(one.id, "Publish the covers");
  const [finished] = await service.until(1);
  expect(finished!.payload).toEqual({
    web_push: 8030,
    notification: {
      title: "Ridgeline · Publish the covers",
      body: "Finished",
      navigate: `${device.origin}/thread/${one.id}`,
      tag: `thread-${one.id}`,
      renotify: true,
    },
    app_badge: 1,
  });
  expect(finished).toMatchObject({
    endpoint: device.endpoint,
    ttl: "86400",
    urgency: "high",
    topic: `thread-${one.id}`,
  });
  expect(finished!.key).toBe(key);
  expect(finished!.claims).toMatchObject({ aud: service.origin, sub: "https://github.com/hyprsh/slk" });
  expect(finished!.claims.exp * 1000).toBeGreaterThan(Date.now() + 11 * 3600_000);

  // Another reply while it is still unread is no new need.
  await run(host, one, { chunks: ["And the index."] });
  // Read, and finished again: a need again.
  await read(host, one);
  await run(host, one, { chunks: ["Done."] });
  await service.until(2);

  // A permission, in a thread of its own: the badge counts the other thread, which is unread.
  const two = await host.thread(project);
  const watched = await host.watch(two.id);
  expect((await run(host, two, bash)).waitsFor).toEqual(["permission"]);
  const [, , asked] = await service.until(3);
  expect(asked!.payload.notification).toMatchObject({ body: "Wants to run a command", tag: `thread-${two.id}` });
  expect(asked!.payload.app_badge).toBe(2);

  // A question after the permission is answered: the thread waits again, for another reason.
  const permission = await until(
    () => watched.view.items.find((item) => item.kind === "entry" && item.entry.kind === "slk.permission"),
    (item) => item !== undefined,
  );
  host.provider.script(question);
  await host.sync.decide(two.id, Number(permission!.kind === "entry" && permission!.entry.id), "once");
  await host.row(two, (row) => row.waitsFor.includes("answer"));
  const [, , , answer] = await service.until(4);
  expect(answer!.payload.notification.body).toBe("Asks you a question");

  // A failure.
  const three = await host.thread(project);
  await run(host, three, refusal);
  const [, , , , failed] = await service.until(5);
  expect(failed!.payload.notification).toMatchObject({
    body: "Failed: The model refused the request",
    navigate: `${device.origin}/thread/${three.id}`,
  });
  expect(failed!.payload.app_badge).toBe(3);

  // Nothing more for needs that stay: one push for each.
  await Bun.sleep(200);
  expect(service.received.map((push) => push.payload.notification.body)).toEqual([
    "Finished",
    "Finished",
    "Wants to run a command",
    "Asks you a question",
    "Failed: The model refused the request",
  ]);
  expect(service.refused).toEqual([]);
});

test("a thread restored from the archive with a reply not read is no new need", async () => {
  await using host = await pushing();
  const thread = await host.thread(await host.project());
  await run(host, thread, { chunks: ["Done."] });
  await host.service.until(1);
  await host.sync.updateThread(thread.id, { archived: true });
  await host.sync.updateThread(thread.id, { archived: false });
  // A need of another thread comes after: nothing was sent between.
  await run(host, await host.thread(host.projects()[0]!), refusal);
  await host.service.until(2);
  expect(host.service.received.map((push) => push.payload.notification.body)).toEqual([
    "Finished",
    "Failed: The model refused the request",
  ]);
});

test("no push for a thread that a visible page shows, and one when the page is hidden or shows another", async () => {
  await using host = await pushing();
  const { service } = host;
  const project = await host.project();
  const [shown, other] = [await host.thread(project), await host.thread(project)];

  // Shown on a visible page: nothing, and the finished reply would be marked read there.
  host.sync.present(shown.id, true);
  await run(host, shown, { chunks: ["Seen."] });
  await run(host, other, { chunks: ["Not seen."] });
  await service.until(1);
  await Bun.sleep(100);
  expect(service.received.map((push) => push.payload.notification.tag)).toEqual([`thread-${other.id}`]);
  await read(host, shown);
  await read(host, other);

  // Another client's page, hidden, shows it too: the visible one counts.
  const second = host.client();
  await when(second.status, (status) => status === "connected");
  second.present(shown.id, false);
  await run(host, shown, { chunks: ["Seen again."] });
  await read(host, shown);
  await Bun.sleep(100);
  expect(service.received).toHaveLength(1);

  // Hidden.
  host.sync.present(shown.id, false);
  await run(host, shown, { chunks: ["Missed."] });
  await service.until(2);
  await read(host, shown);
  // Visible, on another thread.
  host.sync.present(other.id, true);
  await run(host, shown, { chunks: ["Missed again."] });
  await service.until(3);
  await read(host, shown);
  // Visible on it again, and then gone: a client that has left shows nothing.
  host.sync.present(shown.id, true);
  await run(host, shown, { chunks: ["Seen."] });
  await read(host, shown);
  host.sync.stop();
  await Bun.sleep(100);
  const after = host.client();
  await when(after.status, (status) => status === "connected");
  after.present(null, true);
  host.provider.script({ chunks: ["Missed at last."] });
  await after.send(shown.id, "Once more");
  await service.until(4);
  expect(service.received.map((push) => push.payload.notification.tag)).toEqual([
    `thread-${other.id}`,
    `thread-${shown.id}`,
    `thread-${shown.id}`,
    `thread-${shown.id}`,
  ]);
});

test("a subscription the service says is gone is kept while new, and removed once it took a push", async () => {
  await using host = await pushing();
  const { service, device } = host;
  const thread = await host.thread(await host.project());
  const finish = async (count: number) => {
    await run(host, thread, { chunks: ["Done."] });
    await service.until(count);
    await read(host, thread);
  };
  // Google can answer 410 for a subscription made seconds ago.
  service.answer(device.endpoint, 410);
  await finish(1);
  await until(
    () => kept(host),
    (list) => list.length === 1 && !list[0]!.accepted,
  );
  // Another error is logged, and the next push tries again.
  service.answer(device.endpoint, 500);
  await finish(2);
  await finish(3);
  await until(
    () => kept(host),
    (list) => list[0]?.accepted === true,
  );
  // Posted again on start, as a page does: it keeps what it was.
  await host.sync.subscribePush({ ...device, device: "iPhone" });
  expect(kept(host)[0]!.accepted).toBe(true);
  service.answer(device.endpoint, 404);
  await finish(4);
  await until(
    () => kept(host),
    (list) => list.length === 0,
  );
  await run(host, thread, { chunks: ["Done."] });
  await Bun.sleep(200);
  expect(service.received).toHaveLength(4);
  const { stderr } = await host.stop({ keep: true });
  expect(stderr).toContain(
    `slk: push: notification of thread ${thread.id}: 127.0.0.1:${service.origin.split(":")[2]} answered 410 Unregistered for a new subscription, which is kept`,
  );
  expect(stderr).toContain("answered 500 Other\n");
  expect(stderr).toContain("answered 404 Other: the subscription is removed");
});

test("a subscription that is some minutes old is removed at its first 410", async () => {
  const service = startPushService();
  try {
    const first = await start({ env: pushEnvironment(service) });
    const { endpoint } = await subscribe(first, service);
    // Stopped with its folder kept for the next host.
    await first.stop({ keep: true });
    await first.provider.stop();
    // Made ten minutes ago, and never took a push.
    const file = join(first.home, "push-subscriptions.json");
    const [stored] = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify([{ ...stored, added: Date.now() - 10 * 60_000 }]));
    await using host = await start({ folder: first.folder, env: pushEnvironment(service) });
    service.answer(endpoint, 410);
    await run(host, await host.thread(await host.project()), { chunks: ["Done."] });
    await service.until(1);
    await until(
      () => kept(host),
      (list) => list.length === 0,
    );
  } finally {
    await service.stop();
  }
});

test("one VAPID token for each push service, made for its origin", async () => {
  const other = startPushService();
  await using host = await pushing(other);
  const second = await subscribe(host, other);
  const thread = await host.thread(await host.project());
  for (let count = 2; count <= 6; count += 2) {
    await run(host, thread, { chunks: ["Done."] });
    await until(
      () => host.service.received.length + other.received.length,
      (received) => received >= count,
    );
    await read(host, thread);
  }
  const tokens = (service: Service) => new Set(service.received.map((push) => push.token));
  expect(host.service.received).toHaveLength(3);
  expect(other.received).toHaveLength(3);
  expect(other.received[0]!.endpoint).toBe(second.endpoint);
  expect(tokens(host.service).size).toBe(1);
  expect(tokens(other).size).toBe(1);
  expect(other.received[0]!.claims.aud).toBe(other.origin);
  expect(host.service.received[0]!.token).not.toBe(other.received[0]!.token);
});

test("the host takes subscriptions at the push services it knows alone, and nothing that is not a subscription", async () => {
  const service = startPushService();
  try {
    await using host = await start({ env: pushEnvironment(service) });
    const { p256dh, auth } = service.subscription();
    const device = { p256dh, auth, origin: "https://slk.example.ts.net", device: "Mac" };
    const notOne = "The address is not one of a push service slk sends to.";
    for (const endpoint of [
      "http://web.push.apple.com/abc",
      "https://example.com/push",
      "https://fcm.googleapis.com.example.com/push",
      "https://evilpush.apple.com/abc",
      "https://web.push.apple.com:8443/abc",
      "https://user:pass@web.push.apple.com/abc",
      "https://127.0.0.1:1/push",
      service.origin.replace("https:", "http:"),
      "not an address",
    ]) {
      await refused(host.sync.subscribePush({ ...device, endpoint }), notOne);
    }
    await refused(
      host.sync.subscribePush({ ...device, endpoint: `${service.origin}/x`, p256dh: auth }),
      "The public key is not a key.",
    );
    await refused(
      host.sync.subscribePush({ ...device, endpoint: `${service.origin}/x`, auth: "x" }),
      "The secret is not a key.",
    );
    await refused(
      host.sync.subscribePush({ ...device, endpoint: `${service.origin}/x`, origin: "javascript:alert(1)" }),
      "The origin must be one of a page.",
    );
    await refused(
      host.sync.subscribePush({ ...device, endpoint: `${service.origin}/x`, extra: 1 } as never),
      "Unknown argument: extra",
    );
    expect(kept(host)).toEqual([]);
    // The services slk sends to. Nothing is sent to them here: no thread needs anyone.
    for (const endpoint of [
      "https://web.push.apple.com/QGx",
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ]) {
      await host.sync.subscribePush({ ...device, endpoint });
      await host.sync.unsubscribePush(endpoint);
    }
    expect(kept(host)).toEqual([]);
  } finally {
    await service.stop();
  }
});

test("the tests' push service is known to a host under SLK_TEST alone", async () => {
  const service = startPushService();
  try {
    await using host = await startHost({ env: pushEnvironment(service) });
    const sync = host.client();
    await when(sync.status, (status) => status === "connected");
    const { endpoint, p256dh, auth } = service.subscription();
    const subscribing = sync.subscribePush({ endpoint, p256dh, auth, origin: "https://a.example", device: "" });
    await refused(subscribing, "The address is not one of a push service slk sends to.");
  } finally {
    await service.stop();
  }
});

test("push reads nothing as the host starts; the keys and the subscriptions are the owner's alone; no secret leaves", async () => {
  const service = startPushService();
  try {
    await using host = await start({ env: pushEnvironment(service) });
    const project = await host.project();
    const thread = await host.thread(project);
    const keys = join(host.home, "push-keys.json");
    const subscriptions = join(host.home, "push-subscriptions.json");
    // A need without a subscription makes no keys.
    await run(host, thread, { chunks: ["Nobody is told."] });
    expect(existsSync(keys)).toBe(false);
    expect(existsSync(subscriptions)).toBe(false);
    await read(host, thread);

    const publicKey = await host.sync.pushKey();
    expect(statSync(keys).mode & 0o777).toBe(0o600);
    const device = await subscribe(host, service);
    expect(statSync(subscriptions).mode & 0o777).toBe(0o600);
    const secret = "The launch code is 0000";
    await run(host, thread, { chunks: [`I found it.\n\n${secret}`] });
    const [push] = await service.until(1);
    // The same key after a restart of the host would be the same file: it is kept.
    expect(publicKey).toBe(JSON.parse(readFileSync(keys, "utf8")).publicKey);

    const { stdout, stderr } = await host.stop({ keep: true });
    const { privateKey } = JSON.parse(readFileSync(keys, "utf8"));
    const secrets = [privateKey, host.token, device.p256dh, device.auth, device.endpoint, push!.token];
    const answered = JSON.stringify(host.sync.messages);
    // The link the host prints is the one place the token is, by design.
    const log = stdout.split("\n").slice(1).join("\n") + stderr;
    for (const value of secrets) {
      expect(answered).not.toContain(value);
      expect(log).not.toContain(value);
      expect(push!.text).not.toContain(value);
    }
    expect(answered).toContain(publicKey);
    // What a push says of a thread is its title and why, and not what the reply said.
    expect(push!.text).not.toContain("launch code");
    expect(push!.text).not.toContain("I found it");
  } finally {
    await service.stop();
  }
});

test("the service worker is served at /sw.js, asked for again every time", async () => {
  await using host = await startHost();
  const response = await fetch(`${host.url}/sw.js`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-cache");
  expect(response.headers.get("content-type")).toContain("javascript");
  const code = await response.text();
  expect(code).toContain("notificationclick");
  // It keeps the app too. And it is one plain script.
  expect(code).toContain('addEventListener("fetch"');
  expect(code).not.toMatch(/\bimport\b|\bexport\b/);
});
