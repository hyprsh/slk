// Seeded randomized tests on the four parser and security boundaries: host/client reference parsing parity
// (host/references.ts vs web/names.ts), WebSocket payload validation (host/transport.ts), path containment and
// data-folder protection (host/gate.ts), and secret redaction (host/redact.ts).
import { expect, test } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { envPath, isDataFile, realTarget, toolPath, within } from "../host/gate.ts";
import { redact, redactJson } from "../host/redact.ts";
import { referencesOf } from "../host/references.ts";
import { createTransport } from "../host/transport.ts";
import { namesOf } from "../web/names.ts";

/** Deterministic PRNG (mulberry32) so randomized cases are reproducible across runs. */
function rng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number) => Math.floor(next() * max);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)]!;
  const chars = (alphabet: string, min: number, max: number) => {
    const length = min + int(max - min + 1);
    let out = "";
    for (let i = 0; i < length; i++) out += alphabet[int(alphabet.length)]!;
    return out;
  };
  return { next, int, pick, chars };
}

test("host/references.ts and web/names.ts agree on 300 seeded random prompts", () => {
  const rand = rng(0x51a7_0001);
  const tokens = [
    () => `/${rand.chars("abcdefghijklmnopqrstuvwxyz0123456789._-", 1, 10)}`,
    () => `/${rand.chars("abc", 1, 4)}/${rand.chars("xyz", 1, 4)}`,
    () => `@${rand.chars("abc/._-0123", 1, 14)}`,
    () => `@"${rand.chars("abc def/._-0123", 1, 16)}"`,
    () => `@"${rand.chars("abc def", 1, 8)}`, // unclosed quote
    () => `@thread:${rand.chars("0123456789", 1, 16)}`,
    () => `@thread:${rand.chars("abc012", 1, 8)}`,
    () => `${rand.chars("abc", 1, 5)}@${rand.chars("xyz.", 1, 8)}`, // email-like
    () => "@",
    () => "/",
    () => '""',
    () => rand.pick([".", ",", ":", ";", "!", "?", ")", "]", "word", "123", "https://a.example/x@y"]),
  ];
  const seps = [" ", "  ", "\t", "\n", " \n ", "", ".", ","];

  for (let round = 0; round < 300; round++) {
    let text = rand.pick(["", " ", "  ", "\n"]);
    const count = 1 + rand.int(12);
    for (let i = 0; i < count; i++) {
      text += rand.pick(tokens)() + rand.pick(seps);
    }
    const host = referencesOf(text);
    const client = namesOf(text);

    expect(client.find((name) => name.kind === "command")?.name).toBe(host.command?.name);
    const files = [...new Set(client.filter((name) => name.kind === "file").map((name) => name.name))];
    const threads = [...new Set(client.filter((name) => name.kind === "thread").map((name) => name.name))];
    expect(files).toEqual(host.paths);
    expect(threads).toEqual(host.threads);

    let prevEnd = 0;
    for (const item of client) {
      expect(item.start).toBeGreaterThanOrEqual(prevEnd);
      expect(item.end).toBeGreaterThan(item.start);
      expect(item.end).toBeLessThanOrEqual(text.length);
      expect(text.slice(item.start, item.end)).toMatch(/^[/@]/);
      prevEnd = item.end;
    }
  }
});

test("host/transport.ts rejects 250 seeded malformed WebSocket frames without crashing or leaking into the engine", async () => {
  const rand = rng(0x51a7_0002);
  let calls = 0;
  const transport = createTransport(
    "build-1",
    {
      follow: () => {},
      publicKey: () => "pub",
      subscribe: () => {
        calls += 1;
      },
      unsubscribe: () => {
        calls += 1;
      },
      subscribeApns: () => {
        calls += 1;
      },
      unsubscribeApns: () => {
        calls += 1;
      },
    } as never,
    {
      offered: () => [],
      settings: () => ({}) as never,
      subscribe: () => () => {},
      catalog: () => {
        calls += 1;
        return [];
      },
      saveKey: () => {
        calls += 1;
      },
      saveClient: () => {
        calls += 1;
      },
      disconnect: () => {
        calls += 1;
      },
      startSignIn: () => {
        calls += 1;
      },
      finishSignIn: () => {
        calls += 1;
      },
      cancelSignIn: () => {
        calls += 1;
      },
      updateSettings: () => {
        calls += 1;
      },
    } as never,
  );
  const engine = new Proxy(
    {
      projects: () => [],
      threads: () => [],
      subscribe: () => () => {},
      subscribeFolders: () => () => {},
      commands: () => [],
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop as keyof typeof target];
        return () => {
          calls += 1;
          throw new Error(`unexpected engine call: ${String(prop)}`);
        };
      },
    },
  );
  transport.start(engine as never);

  const sent: { type?: string; id?: number; error?: string; result?: unknown }[] = [];
  let closed = false;
  const socket = {
    send(message: string) {
      sent.push(JSON.parse(message));
      return message.length;
    },
    getBufferedAmount: () => 0,
    close() {
      closed = true;
    },
  } as never;

  const handlers = transport.websocket;
  void handlers.open!(socket);
  void handlers.message!(socket, JSON.stringify({ type: "hello", build: "build-1" }));
  sent.length = 0;

  // Methods paired with real argument names so invalid values exercise per-field validators, not only unknown-key checks.
  const methodArgs: Record<string, readonly string[]> = {
    open: ["thread", "from"],
    close: ["thread"],
    send: ["thread", "text", "attachments"],
    stop: ["thread"],
    resume: ["thread"],
    retry: ["thread"],
    decide: ["thread", "id", "decision"],
    answer: ["thread", "id", "answers"],
    changeAnswer: ["thread", "question", "option", "text"],
    createProject: ["name", "folder"],
    updateProject: ["project", "name", "allowAll", "removeAllowed"],
    deleteProject: ["project"],
    createThread: ["project", "model", "effort", "worktree", "key"],
    worktree: ["project", "prompt"],
    issues: ["project"],
    updateThread: ["thread", "title", "pinned", "archived", "model", "effort"],
    deleteThread: ["thread"],
    editFollowUp: ["thread", "index", "text", "attachments"],
    removeFollowUp: ["thread", "index"],
    sendFollowUps: ["thread"],
    subscribePush: ["endpoint", "p256dh", "auth", "origin", "device"],
    // Any text will do as the address, where one that is not known changes nothing: refused for the second field.
    unsubscribePush: ["endpoint", "device"],
    subscribeApns: ["token", "environment"],
    unsubscribeApns: ["token"],
    saveKey: ["provider", "key"],
    updateSettings: ["defaultModel", "effort", "titleModel", "offered"],
    files: ["thread", "project", "query"],
    commands: ["thread", "project"],
    changes: ["thread"],
    changesFile: ["thread", "path"],
    branch: ["thread"],
    review: ["thread", "path", "change", "reviewed"],
    tick: ["thread", "reply", "box", "ticked"],
    paths: ["thread", "paths"],
    providerModels: ["provider"],
    entries: ["thread", "minEntryId", "maxEntryId", "order", "limit"],
    unknownMethod: ["thread"],
  };
  const methods = Object.keys(methodArgs);
  // Values invalid for every field validator (no valid IDs, strings within limits, valid models, or valid booleans).
  const badValues: (() => unknown)[] = [
    () => null,
    () => -1,
    () => 1.5,
    () => Number.MAX_SAFE_INTEGER + 10,
    () => "",
    () => "not-valid-!@#",
    () => "x".repeat(5000),
    () => [],
    () => [1, 2, 3],
    () => ({}),
    () => ({ extraField: 1, ["__proto__"]: { polluted: true } }),
  ];

  for (let round = 0; round < 250; round++) {
    const kind = rand.int(6);
    let raw: string;
    if (kind === 0) {
      raw = rand.pick(["", "{", "[]", "null", "42", '"hi"', '{"type":', '{"__proto__":{"polluted":true}}']);
    } else if (kind === 1) {
      raw = JSON.stringify({ type: rand.pick(["hello", "bogus", 123, null]), build: "build-1" });
    } else if (kind === 2) {
      raw = JSON.stringify({ type: "presence", thread: rand.pick(["abc", "1".repeat(20), 12, {}]), visible: "yes" });
    } else if (kind === 3) {
      raw = JSON.stringify({ type: "request", id: rand.pick([-1, 1.5, "1", null, {}]), method: "open", args: {} });
    } else if (kind === 4) {
      raw = JSON.stringify({
        type: "request",
        id: round + 1,
        method: rand.pick(methods),
        args: rand.pick([null, "bad", 123, [], { unknownKey: "x" }, { ["__proto__"]: { polluted: true } }]),
      });
    } else {
      const method = rand.pick(methods);
      const keys = methodArgs[method]!;
      const args: Record<string, unknown> = {};
      for (const key of keys) args[key] = rand.pick(badValues)();
      raw = JSON.stringify({ type: "request", id: round + 1, method, args });
    }
    void handlers.message!(socket, raw);
    // Drain microtasks in small batches so client.requests stays below maxRequests (64) and frames reach act().
    if (round % 16 === 15) await Bun.sleep(0);
  }
  await Bun.sleep(0);

  expect(closed).toBe(false);
  expect(calls).toBe(0);
  expect(sent.length).toBe(250);
  for (const reply of sent) {
    expect(reply.type).toBe("error");
    expect(reply.error).not.toBe("Too many requests are waiting for their answers.");
  }
  expect(({} as { polluted?: unknown }).polluted).toBeUndefined();

  // The socket is still healthy and answers a valid request afterward.
  sent.length = 0;
  void handlers.message!(
    socket,
    JSON.stringify({ type: "request", id: 999, method: "commands", args: { thread: "1" } }),
  );
  await Bun.sleep(0);
  expect(sent).toEqual([{ type: "answer", id: 999, result: [] }]);
  void handlers.close!(socket, 1000, "");
});

test("host/gate.ts contains 200 seeded adversarial paths and always blocks SLK_HOME", () => {
  const rand = rng(0x51a7_0003);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "slk-gate-fuzz-")));
  try {
    const project = join(root, "project");
    const sub = join(project, "sub");
    const home = join(root, "home");
    const outside = join(root, "outside");
    mkdirSync(sub, { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(outside, { recursive: true });

    writeFileSync(join(project, "inside.txt"), "ok");
    writeFileSync(join(project, "inside file.txt"), "ok");
    writeFileSync(join(sub, "deep.txt"), "ok");
    writeFileSync(join(outside, "secret.txt"), "outside");
    writeFileSync(join(outside, "secret file.txt"), "outside");
    writeFileSync(join(home, "token"), "tok-secret");

    symlinkSync(outside, join(project, "link-out"));
    symlinkSync(outside, join(project, "link out"));
    symlinkSync(join(outside, "missing.txt"), join(project, "dangling-out"));
    symlinkSync(home, join(project, "link-home"));
    symlinkSync(join(home, "future.db"), join(project, "dangling-home"));
    symlinkSync(join(project, "sub"), join(project, "link-in"));
    linkSync(join(home, "token"), join(project, "hardlink-token"));
    symlinkSync(join(project, "loop-b"), join(project, "loop-a"));
    symlinkSync(join(project, "loop-a"), join(project, "loop-b"));

    const wrap = (raw: string) => {
      const mode = rand.int(5);
      if (mode === 0) return `@${raw}`;
      if (mode === 1) return raw.replaceAll(" ", rand.pick(["\u00A0", "\u2002", "\u3000"]));
      if (mode === 2 && raw.startsWith("/")) return pathToFileURL(raw).href;
      if (mode === 3 && !raw.startsWith("/")) return `./${raw}`;
      return raw;
    };

    const outsideTargets = [
      () => `../outside/${rand.pick(["secret.txt", "secret file.txt", "new.txt", "a/b/c.txt"])}`,
      () => `sub/../../outside/${rand.pick(["secret.txt", "secret file.txt", "new.txt"])}`,
      () =>
        `${rand.pick(["link-out", "link out"])}/${rand.pick(["secret.txt", "secret file.txt", "new.txt", "nested/file"])}`,
      () => "dangling-out",
      () => join(outside, rand.pick(["secret.txt", "secret file.txt", "new.txt"])),
      () => `sub/../${rand.pick(["link-out", "link out"])}/${rand.pick(["secret.txt", "secret file.txt", "new.txt"])}`,
      () => `sub/../../outside/${rand.chars("abcdef", 3, 8)}/nested.txt`,
    ];
    const homeTargets = [
      () => `../home/${rand.pick(["token", "slk.db", "nested/x"])}`,
      () => `link-home/${rand.pick(["token", "slk.db", "new.json"])}`,
      () => "dangling-home",
      () => "hardlink-token",
      () => "sub/../hardlink-token",
      () => join(home, rand.pick(["token", "auth.json"])),
    ];
    const insideTargets = [
      () => "inside.txt",
      () => "inside file.txt",
      () => "sub/deep.txt",
      () => "sub/../inside.txt",
      () => "link-in/deep.txt",
      () => join(project, "inside file.txt"),
      () => `link-in/${rand.chars("abcdef", 3, 8)}.txt`,
    ];

    for (let round = 0; round < 200; round++) {
      const outPath = wrap(rand.pick(outsideTargets)());
      const outReal = realTarget(toolPath(project, outPath));
      expect(within(outReal, project)).toBe(false);
      // envPath doesn't strip leading `@` or normalize Unicode spaces (that's toolPath's job); check plain env inputs.
      const envOut = outPath.replace(/^@/, "").replace(/[\u00A0\u2002\u3000]/g, " ");
      expect(within(realTarget(envPath(project, envOut)), project)).toBe(false);

      const homePath = wrap(rand.pick(homeTargets)());
      const homeReal = realTarget(toolPath(project, homePath));
      expect(isDataFile(homeReal, home)).toBe(true);

      const inPath = wrap(rand.pick(insideTargets)());
      const inReal = realTarget(toolPath(project, inPath));
      expect(within(inReal, project)).toBe(true);
      expect(isDataFile(inReal, home)).toBe(false);
    }

    expect(() => realTarget(toolPath(project, "loop-a"))).toThrow();
    expect(() => realTarget(toolPath(project, "loop-a/child"))).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("host/redact.ts removes 200 seeded secrets across text, headers, URLs, and nested JSON", () => {
  const rand = rng(0x51a7_0004);
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

  for (let round = 0; round < 200; round++) {
    const sk = `sk-${rand.chars(alpha, 16, 28)}`;
    const aiza = `AIza${rand.chars(alpha, 24, 32)}`;
    const ghp = `ghp_${rand.chars(alpha, 24, 30)}`;
    const aws = `AKIA${rand.chars("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ", 16, 16)}`;
    const jwt = `eyJ${rand.chars(alpha, 12, 20)}.eyJ${rand.chars(alpha, 12, 20)}.${rand.chars(alpha, 16, 24)}`;
    const bearer = rand.chars(alpha, 16, 24);
    const pass = rand.chars(alpha, 12, 18);
    const custom = `custom_${rand.chars(alpha, 10, 16)}`;
    const benign = `benign_marker_${round}`;

    const secretList = [sk, aiza, ghp, aws, jwt, bearer, pass, custom];
    const message = [
      `${benign}: failed calling https://alice:${pass}@proxy.example.com/v1?api_key=${custom}`,
      `Authorization: Bearer ${bearer}`,
      `{"token":"${jwt}","key":"${sk}","google":"${aiza}","gh":"${ghp}","aws":"${aws}"}`,
    ].join("\n");

    const cleanedText = redact(message, [custom]);
    expect(cleanedText).toContain(benign);
    for (const secret of secretList) expect(cleanedText).not.toContain(secret);

    const payload = {
      status: 502,
      note: benign,
      nested: {
        error: `upstream rejected ${sk} and ${jwt}`,
        headers: {
          Authorization: `Bearer ${bearer}`,
          "x-api-key": custom,
          cookie: `sid=${pass}`,
        },
        items: [{ refresh_token: ghp }, { detail: `${aiza} ${aws}` }],
      },
    };
    const cleanedJson = JSON.stringify(redactJson(payload));
    expect(cleanedJson).toContain(benign);
    for (const secret of secretList) expect(cleanedJson).not.toContain(secret);
  }
});
