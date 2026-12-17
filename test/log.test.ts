// What the host's log says it did (host/log.ts): a line with its time for each event, and nothing of what a thread says.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { version } from "../package.json";
import { apnsEnvironment, deviceToken, startApnsService } from "./apns-service.ts";
import { start } from "./engine.ts";
import { newFolder, until } from "./host.ts";

const timed = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d slk: /;

test("the log says what the host did: its start and stop, threads, pushes, devices and clients, and no more", async () => {
  const service = startApnsService();
  const folder = newFolder();
  service.install(join(folder, "data"));
  try {
    await using host = await start({ folder, env: { ...apnsEnvironment(service), SLK_TEST_LIVE: "50,50" } });
    const [device, starter, activity] = [deviceToken(), deviceToken(), deviceToken()];
    const give = (token: string, thread?: string, cookie = host.cookie) =>
      fetch(`${host.url}/api/live`, {
        method: "POST",
        headers: { cookie },
        body: JSON.stringify({ token, environment: "production", thread }),
      });
    await host.sync.subscribeApns({ token: device, environment: "production" });
    await give(starter);
    expect((await give(deviceToken(), undefined, "")).status).toBe(401);
    expect((await give(deviceToken(), "999")).status).toBe(400);
    // A refusal that comes again and again is one line a minute.
    for (let i = 0; i < 3; i++) {
      await fetch(`${host.url}/api/signin`, { method: "POST", body: '{"token":"a wrong one"}' });
    }
    await fetch(`${host.url}/api/ws`, { headers: { upgrade: "websocket", connection: "upgrade" } });
    await fetch(`${host.url}/api/ws`, {
      headers: { upgrade: "websocket", connection: "upgrade", origin: "https://elsewhere.example" },
    });

    const thread = await host.thread(await host.project("Ridgeline"));
    const command = "sleep 0.3; echo the launch code";
    host.provider.script(
      { chunks: [], tool: { name: "bash", args: { command, description: "Says a secret." } } },
      { chunks: ["The secret reply."] },
    );
    await host.sync.send(thread.id, "The secret prompt");
    await host.printed(`thread ${thread.id}: waits for permission`);
    const { items } = (await host.sync.request("entries", {
      thread: thread.id,
      order: "descending",
      limit: 10,
    })) as { items: { id: number; kind: string }[] };
    await host.sync.decide(thread.id, items.find(({ kind }) => kind === "slk.permission")!.id, "once");
    await host.printed(`Live Activity start of thread ${thread.id}`);
    await give(activity, thread.id);
    await host.printed(`thread ${thread.id}: finished`);
    await host.printed(`Live Activity end of thread ${thread.id}`);
    await until(
      () => service.received.filter((one) => one.device === device).length,
      (count) => count >= 2,
    );

    const { stdout, stderr } = await host.stop();
    const [first, ...lines] = stdout.trimEnd().split("\n");
    expect(first).toBe(`slk listening on ${host.url}/`);
    for (const line of lines) expect(line).toMatch(timed);
    const said = lines.map((line) => line.replace(timed, ""));
    const short = (token: string) => `…${token.slice(-6)}`;
    expect(said[0]).toBe(`started ${version} at ${host.url}/`);
    for (const line of [
      "client connected, 1 now",
      "refused: GET /api/ws, not signed in",
      "refused: GET /api/ws, from another origin",
      "refused: POST /api/live, not signed in",
      "refused: POST /api/live, 400",
      "stops: SIGTERM",
      `push: the device ${short(device)} was added`,
      `push: the token ${short(starter)} to start Live Activities arrived`,
      `push: the token ${short(activity)} of the Live Activity of thread ${thread.id} arrived`,
      `push: notification of thread ${thread.id}: APNs took it for ${short(device)}`,
      `push: Live Activity start of thread ${thread.id}: APNs took it for ${short(starter)}`,
      `push: Live Activity end of thread ${thread.id}: APNs took it for ${short(activity)}`,
    ]) {
      expect(said).toContain(line);
    }
    expect(said.filter((line) => line.startsWith(`thread ${thread.id}: `))).toEqual(
      ["working", "waits for permission", "working", "finished"].map((state) => `thread ${thread.id}: ${state}`),
    );
    expect(said.filter((line) => line === "refused: POST /api/signin, wrong token")).toHaveLength(1);
    expect(stderr).toBe("");
    for (const secret of [device, starter, activity, host.token, "secret", "launch code", "Ridgeline", "elsewhere"]) {
      expect(stdout.split("\n").slice(1).join("\n")).not.toContain(secret);
    }
  } finally {
    await service.stop();
  }
}, 20_000);

test("the log says when a client left, and why a thread failed or that it was stopped", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  host.provider.script({ chunks: ["Let me"], fail: "prompt is too long: 213462 tokens > 200000 maximum" });
  await host.sync.send(thread.id, "Hello");
  await host.printed(`thread ${thread.id}: failed (context)`);
  const other = await host.thread(await host.project("Two"));
  host.provider.script({ chunks: ["Wait", new Promise(() => {})] });
  await host.sync.send(other.id, "Hello");
  await host.printed(`thread ${other.id}: working`);
  await host.sync.stopThread(other.id);
  await host.printed(`thread ${other.id}: stopped`);

  // One reply ends and the next prompt is there already: the thread works on. And a thread can wait for two things.
  const third = await host.thread(await host.project("Three"));
  host.provider.script({ chunks: ["One", "."], everyMs: 100 }, { chunks: ["Two."] });
  await host.sync.send(third.id, "First");
  await host.sync.send(third.id, "Second");
  await host.printed(`thread ${third.id}: finished, and works on`);
  await host.printed(`thread ${third.id}: finished\n`);
  const ask = { name: "ask_user", args: { question: "Which?", options: [{ title: "A" }, { title: "B" }] } };
  const bash = { name: "bash", args: { command: "true", description: "Nothing." } };
  host.provider.script({ chunks: [], tool: [bash, ask] });
  await host.sync.send(third.id, "Both");
  await host.printed(`thread ${third.id}: waits for permission and answer`);

  const second = host.client();
  await host.printed("client connected, 2 now");
  second.stop();
  await host.printed("client left, 1 now");
});
