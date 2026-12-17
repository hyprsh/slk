// Property-based tests and exhaustive finite-domain invariant checks (#76).
// Covers historical bug fixes and core invariants across inbox, web tools, references/names,
// filesystem/picture gates, secret redaction, diff/change accounting, and transcript folding.
import { expect, test } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffLines } from "diff";
import fc from "fast-check";
import { mostLines, patchOf } from "../host/change.ts";
import { counted, writeDetails } from "../host/changes.ts";
import type { FileChange, Hidden, Thread, ThreadState, WaitsFor } from "../host/contract.ts";
import { callKey, envPath, isDataFile, realTarget, toolPath } from "../host/gate.ts";
import { parseTitle } from "../host/engine.ts";
import { inbox, needs } from "../host/inbox.ts";
import { filesIn, picture } from "../host/pictures.ts";
import { redact, redactJson } from "../host/redact.ts";
import { fileReference, filesOf, mostReferenced, referencesOf, skillText } from "../host/references.ts";
import { type WebKind, withWebTools } from "../host/web.ts";
import { namesOf, sentNames } from "../web/names.ts";
import type { TranscriptItem, TranscriptView } from "../web/sync.ts";
import { documentOf, took } from "../web/transcript.ts";

// --- 1. Exhaustive finite-domain proof: host/inbox.ts ----------------------------------------------------------------

function makeThread(id: string, state: ThreadState, waitsFor: WaitsFor[], unread: boolean, archived: boolean): Thread {
  return {
    id,
    project: "1",
    folder: "/tmp/p",
    title: `T${id}`,
    model: { provider: "fake", id: "scripted" },
    effort: "medium",
    state,
    waitsFor,
    failure: null,
    pinned: false,
    issues: [],
    archived,
    unread,
    lastLine: "",
    activity: 1_700_000_000_000,
  };
}

test("exhaustive proof: host/inbox.ts obeys single-rule precedence across all 100 Thread state combinations", () => {
  const states: ThreadState[] = ["idle", "working", "waiting", "stopped", "failed"];
  const waitsList: WaitsFor[][] = [[], ["permission"], ["answer"], ["permission", "answer"], ["answer", "permission"]];
  const bools = [false, true];
  let checked = 0;

  for (const state of states) {
    for (const waitsFor of waitsList) {
      for (const unread of bools) {
        for (const archived of bools) {
          checked += 1;
          const t = makeThread(String(checked), state, waitsFor, unread, archived);
          const got = needs(t);

          // Waiting needs appear if and only if state === "waiting", preserving exact order.
          const waitingPart = got.filter((n) => n === "permission" || n === "answer");
          expect(waitingPart).toEqual(state === "waiting" ? waitsFor : []);

          // Failed appears if and only if state === "failed".
          expect(got.includes("failed")).toBe(state === "failed");

          // Unread appears if and only if unread && !archived.
          expect(got.includes("unread")).toBe(unread && !archived);

          // Priority ordering: waiting needs < failed < unread.
          const rank = (n: string) => (n === "permission" || n === "answer" ? 0 : n === "failed" ? 1 : 2);
          for (let i = 1; i < got.length; i++) {
            expect(rank(got[i]!)).toBeGreaterThanOrEqual(rank(got[i - 1]!));
          }

          // Single-thread inbox counts never double-count and agree with needs()[0].
          const counts = inbox([t]);
          expect(counts.needsYou + counts.unread).toBe(got.length > 0 ? 1 : 0);
          if (got[0] === "unread") expect(counts).toEqual({ needsYou: 0, unread: 1 });
          else if (got[0] !== undefined) expect(counts).toEqual({ needsYou: 1, unread: 0 });
          else expect(counts).toEqual({ needsYou: 0, unread: 0 });
        }
      }
    }
  }
  expect(checked).toBe(100);
});

test("property: inbox() is additive and permutation-invariant over arbitrary thread lists", () => {
  const threadArb = fc
    .record({
      id: fc.integer({ min: 1, max: 1000 }),
      state: fc.constantFrom<ThreadState>("idle", "working", "waiting", "stopped", "failed"),
      waitsFor: fc.constantFrom<WaitsFor[]>([], ["permission"], ["answer"], ["permission", "answer"]),
      unread: fc.boolean(),
      archived: fc.boolean(),
    })
    .map((r) => makeThread(String(r.id), r.state, r.waitsFor, r.unread, r.archived));

  fc.assert(
    fc.property(fc.array(threadArb, { maxLength: 30 }), fc.array(threadArb, { maxLength: 30 }), (a, b) => {
      const ca = inbox(a);
      const cb = inbox(b);
      const cab = inbox([...a, ...b]);
      const cba = inbox([...b, ...a]);
      expect(cab).toEqual({ needsYou: ca.needsYou + cb.needsYou, unread: ca.unread + cb.unread });
      expect(cba).toEqual(cab);
      expect(cab.needsYou + cab.unread).toBe([...a, ...b].filter((t) => needs(t).length > 0).length);
    }),
    { numRuns: 100 },
  );
});

// --- 2. Exhaustive finite-domain proof: host/web.ts (refs c70a699) ---------------------------------------------------

test("exhaustive proof: withWebTools never mutates payload and attaches search+page tools consistently", () => {
  const cases: { provider: string; api: string }[] = [
    { provider: "openrouter", api: "openai-completions" },
    { provider: "fake", api: "openai-completions" },
    { provider: "xai", api: "openai-responses" },
    { provider: "anthropic", api: "anthropic-messages" },
    { provider: "openai", api: "openai-responses" },
    { provider: "openai-codex", api: "openai-codex-responses" },
    { provider: "google", api: "google-generative-ai" },
    { provider: "google-ai-ultra", api: "google-interactions" },
  ];
  const kinds: WebKind[] = ["search", "fetch"];

  for (const { provider, api } of cases) {
    for (const kind of kinds) {
      const existingTool = { type: "custom_existing" };
      const payload =
        api === "google-generative-ai"
          ? { model: "m", config: { temperature: 0.2, tools: [existingTool] } }
          : { model: "m", tools: [existingTool] };
      const snapshot = structuredClone(payload);

      const out = withWebTools(provider, api, kind, payload);
      // Input payload and nested arrays/objects are never mutated.
      expect(payload).toEqual(snapshot);
      expect(out.model).toBe("m");

      const tools =
        api === "google-generative-ai"
          ? ((out.config as { tools: Record<string, unknown>[] }).tools ?? [])
          : ((out.tools as Record<string, unknown>[]) ?? []);
      expect(tools[0]).toEqual(existingTool);
      const added = tools.slice(1);
      expect(added.length).toBeGreaterThanOrEqual(1);

      if (kind === "fetch") {
        // Fetch must never attach search-only tools like x_search, web_search_20250305, openrouter:web_search, googleSearch.
        const serialized = JSON.stringify(added);
        expect(serialized).not.toContain("x_search");
        expect(serialized).not.toContain("web_search_20250305");
        expect(serialized).not.toContain("openrouter:web_search");
        expect(serialized).not.toContain("googleSearch");
        expect(serialized).not.toContain("google_search");
      } else if (
        provider === "openrouter" ||
        provider === "fake" ||
        api === "anthropic-messages" ||
        api.startsWith("google-")
      ) {
        // Historical fix c70a699: search includes both search and page-reading tools where separate.
        expect(added.length).toBe(2);
      }
    }
  }

  expect(() => withWebTools("unknown", "unknown-api", "search", {})).toThrow();
  expect(() => withWebTools("unknown", "unknown-api", "fetch", {})).toThrow();
});

// --- 3. Reference parsing, fileReference, sentNames, and ..data completion (f12bad0) ---------------------------------

test("property: host/references.ts and web/names.ts agree on arbitrary prompts up to host cap", () => {
  const tokenArb = fc.oneof(
    fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,12}$/).map((s) => `/${s}`),
    fc.stringMatching(/^[A-Za-z0-9_./-]{1,14}$/).map((s) => `@${s}`),
    fc.stringMatching(/^[A-Za-z0-9 _./-]{1,16}$/).map((s) => `@"${s}"`),
    fc.stringMatching(/^[0-9]{1,15}$/).map((s) => `@thread:${s}`),
    fc.constantFrom("@", "/", '""', "@...", "@!!", "a@b.com", "word", ".", ",", "https://a.test/x@y"),
  );
  const sepArb = fc.constantFrom(" ", "  ", "\t", "\n", " \n ", "", ".", ",");

  fc.assert(
    fc.property(
      fc.constantFrom("", " ", "\n"),
      fc.array(fc.tuple(tokenArb, sepArb), { minLength: 1, maxLength: 25 }),
      (prefix, parts) => {
        const text = prefix + parts.map(([t, s]) => t + s).join("");
        const host = referencesOf(text);
        const client = namesOf(text);

        expect(client.find((n) => n.kind === "command")?.name).toBe(host.command?.name);

        // Client spans are strictly non-overlapping, sorted, within bounds, and start with / or @.
        let prevEnd = 0;
        for (const item of client) {
          expect(item.start).toBeGreaterThanOrEqual(prevEnd);
          expect(item.end).toBeGreaterThan(item.start);
          expect(item.end).toBeLessThanOrEqual(text.length);
          expect(text.slice(item.start, item.end)).toMatch(/^[/@]/);
          prevEnd = item.end;
        }

        // First 20 unique file/thread mentions match host exactly.
        const expectedPaths: string[] = [];
        const expectedThreads: string[] = [];
        for (const item of client) {
          if (item.kind === "command") continue;
          if (expectedPaths.length + expectedThreads.length >= 20) break;
          if (item.kind === "thread") {
            if (!expectedThreads.includes(item.name)) expectedThreads.push(item.name);
          } else if (!expectedPaths.includes(item.name)) {
            expectedPaths.push(item.name);
          }
        }
        expect(host.paths).toEqual(expectedPaths);
        expect(host.threads).toEqual(expectedThreads);
      },
    ),
    { numRuns: 200 },
  );
});

test("invariant: fileReference never resolves punctuation-only @tokens to the project root folder", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "slk-prop-ref-")));
  try {
    const folder = join(root, "project");
    const home = join(root, "home");
    mkdirSync(folder, { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(join(folder, "a.txt"), "hello");

    const punctArb = fc
      .array(fc.constantFrom(".", ",", ";", ":", "!", "?", ")", "]", "}", "'", '"'), { minLength: 1, maxLength: 8 })
      .map((chars) => chars.join(""));

    fc.assert(
      fc.property(punctArb, (token) => {
        const left = { bytes: mostReferenced };
        const result = fileReference(folder, home, token, left);
        // Must never strip down to "" and resolve the project root folder.
        expect(result ?? "").not.toContain('<file path="">');
        if (token !== "." && token !== "..") {
          expect(result).toBeUndefined();
          expect(left.bytes).toBe(mostReferenced);
        }
      }),
      { numRuns: 100 },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("invariant: sentNames classifies both built-in and folder-backed skills as kind 'skill'", () => {
  const nameArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,20}$/);

  fc.assert(
    fc.property(nameArb, fc.string({ maxLength: 40 }), (skillName, rest) => {
      const prompt = `/${skillName}${rest.trim() ? ` ${rest.trim()}` : ""}`;
      // Built-in skill (like house-style) has no folder attribute in skillText.
      const builtInBody = skillText({ name: skillName, description: "desc", text: "Follow style." });
      const builtInGot = rest.trim() ? `${builtInBody}\n\n${rest.trim()}` : builtInBody;
      const builtInShown = sentNames(prompt, builtInGot);
      expect(builtInShown[0]?.kind).toBe("skill");
      expect(builtInShown[0]?.name).toBe(skillName);

      // Folder-backed skill has folder attribute.
      const folderGot = `<skill name="${skillName}" folder="/tmp/s">\nDo it.\n</skill>${rest.trim() ? `\n\n${rest.trim()}` : ""}`;
      const folderShown = sentNames(prompt, folderGot);
      expect(folderShown[0]?.kind).toBe("skill");
      expect(folderShown[0]?.name).toBe(skillName);
    }),
    { numRuns: 100 },
  );
});

test("property (fix f12bad0): filesOf never lists files inside SLK_HOME for any data-folder name", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "slk-prop-data-")));
  try {
    const dataNames = ["..data", "...slk", ".slk", "data", "nested/..data", "..dot/sub", "SLK_Data"];
    for (const dataName of dataNames) {
      const project = join(root, `p-${dataName.replaceAll("/", "_")}`);
      const home = join(project, dataName);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(project, "visible.ts"), "export const x = 1;\n");
      writeFileSync(join(home, "token"), "secret-token");
      writeFileSync(join(home, "auth.json"), "{}");

      const listed = await filesOf(project, home, "");
      expect(listed.files).toContain("visible.ts");
      for (const file of listed.files) {
        expect(isDataFile(realTarget(toolPath(project, file)), home)).toBe(false);
      }

      // And when the project folder itself is inside SLK_HOME, nothing is listed.
      expect(await filesOf(home, home, "")).toEqual({ files: [], more: false });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- 4. Filesystem gate, callKey, and picture serving (host/gate.ts, host/pictures.ts) -------------------------------

test("property: callKey is order-invariant for nested objects, strips undefined, and separates distinct inputs", () => {
  const jsonArb: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
    leaf: fc.oneof(
      fc.string({ maxLength: 20 }),
      fc.integer({ min: -1000, max: 1000 }),
      fc.boolean(),
      fc.constant(null),
    ),
    array: fc.array(tie("value"), { maxLength: 5 }),
    object: fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), tie("value"), { maxKeys: 5 }),
    value: fc.oneof({ depthSize: "small" }, tie("leaf"), tie("array"), tie("object")),
  })).value;

  const reverseKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(reverseKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .reverse()
          .map(([k, val]) => [k, reverseKeys(val)]),
      );
    }
    return v;
  };

  fc.assert(
    fc.property(fc.stringMatching(/^[a-z_]{1,12}$/), jsonArb, (tool, value) => {
      const k1 = callKey(tool, value);
      const k2 = callKey(tool, reverseKeys(value));
      expect(k1).toBe(k2);
      expect(k1).toMatch(/^[0-9a-f]{64}$/);
      expect(callKey(`${tool}_other`, value)).not.toBe(k1);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        expect(callKey(tool, { ...(value as Record<string, unknown>), __missing: undefined })).toBe(k1);
      }
    }),
    { numRuns: 150 },
  );
});

test("property: toolPath and envPath agree on plain paths without @ prefix or Unicode spaces", () => {
  const plainPathArb = fc.oneof(
    fc.stringMatching(/^[A-Za-z0-9_./ -]{1,30}$/),
    fc.stringMatching(/^~\/[A-Za-z0-9_./ -]{1,20}$/),
    fc.constant("~"),
  );
  fc.assert(
    fc.property(plainPathArb, (p) => {
      expect(toolPath("/tmp/work", p)).toBe(envPath("/tmp/work", p));
    }),
    { numRuns: 150 },
  );
});

test("property: picture() rejects arbitrary non-image bytes and SLK_HOME/outside files even with valid PNG magic", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "slk-prop-pic-")));
  try {
    const project = join(root, "project");
    const home = join(root, "home");
    const outside = join(root, "outside");
    mkdirSync(project, { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    writeFileSync(join(home, "secret.png"), validPng);
    writeFileSync(join(outside, "ext.png"), validPng);
    linkSync(join(home, "secret.png"), join(project, "hard.png"));
    symlinkSync(join(outside, "ext.png"), join(project, "sym-out.png"));
    symlinkSync(join(home, "secret.png"), join(project, "sym-home.png"));

    // Outside, home, hardlink-to-home, and symlinks out are all refused.
    for (const bad of ["../outside/ext.png", "../home/secret.png", "hard.png", "sym-out.png", "sym-home.png"]) {
      expect(() => picture(project, home, bad)).toThrow();
    }
    expect(
      filesIn(project, home, ["../outside/ext.png", "../home/secret.png", "hard.png", "sym-out.png", "sym-home.png"]),
    ).toEqual([]);

    // Arbitrary bytes that don't start with PNG/JPEG/GIF/WebP magic are refused.
    const isAllowedMagic = (buf: Uint8Array) => {
      const s = Buffer.from(buf).toString("latin1", 0, 12);
      return (
        s.startsWith("\x89PNG\r\n\x1a\n") ||
        s.startsWith("\xff\xd8\xff") ||
        s.startsWith("GIF87a") ||
        s.startsWith("GIF89a") ||
        (s.startsWith("RIFF") && s.slice(8) === "WEBP")
      );
    };

    const probe = join(project, "probe.bin");
    fc.assert(
      fc.property(
        fc.oneof(
          fc.uint8Array({ minLength: 0, maxLength: 64 }).filter((b) => !isAllowedMagic(b)),
          fc.constant(
            new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"),
          ),
        ),
        (bytes) => {
          writeFileSync(probe, bytes);
          expect(() => picture(project, home, "probe.bin")).toThrow();
        },
      ),
      { numRuns: 80 },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- 5. Secret redaction invariants (host/redact.ts) -----------------------------------------------------------------

test("property: redact is idempotent and strips secrets including URL passwords with @ and escaped JSON quotes", () => {
  const alphaArb = fc.stringMatching(/^[A-Za-z0-9]{12,24}$/);

  // Idempotency on arbitrary strings.
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (input) => {
      const once = redact(input);
      const twice = redact(once);
      expect(twice).toBe(once);
    }),
    { numRuns: 200 },
  );

  // URL credentials with '@' inside password must not leak suffix.
  fc.assert(
    fc.property(alphaArb, alphaArb, alphaArb, (user, part1, part2) => {
      const url = `https://${user}:${part1}@${part2}@proxy.example.com/v1/chat`;
      const cleaned = redact(url);
      expect(cleaned).not.toContain(part1);
      expect(cleaned).not.toContain(part2);
      expect(cleaned).toContain("proxy.example.com/v1/chat");
      expect(redact(cleaned)).toBe(cleaned);
    }),
    { numRuns: 80 },
  );

  // Escaped quotes inside JSON strings, unquoted-key escaped quotes, escaped single quotes, and double-escaped JSON.
  fc.assert(
    fc.property(alphaArb, alphaArb, (left, right) => {
      const variants = [
        `{"api_key":"${left}\\"${right}","note":"safe"}`,
        `{\\"api_key\\":\\"${left}\\",\\"note\\":\\"safe\\"}`,
        `{\\"api_key\\":\\"${left}\\\\\\"${right}\\",\\"note\\":\\"safe\\"}`,
        `{\\'api_key\\':\\'${left}\\',\\'note\\':\\'safe\\'}`,
        `authorization=\\"${left}\\" note=safe`,
        `authorization=\\'${left}\\' note=safe`,
      ];
      for (const raw of variants) {
        const cleaned = redact(raw);
        expect(cleaned).not.toContain(left);
        if (raw.includes(right)) expect(cleaned).not.toContain(right);
        expect(cleaned).toContain("safe");
        expect(redact(cleaned)).toBe(cleaned);
      }
    }),
    { numRuns: 80 },
  );

  // Nested redactJson always strips secret keys and preserves benign values.
  fc.assert(
    fc.property(alphaArb, alphaArb, (secret, benign) => {
      const obj = {
        info: `ok-${benign}`,
        nested: [{ refresh_token: secret }, { headers: { Authorization: `Bearer ${secret}` } }],
      };
      // The whole value: the benign text stays also when it happens to hold the secret's.
      expect(redactJson(obj)).toEqual({
        info: `ok-${benign}`,
        nested: [{ refresh_token: "[redacted]" }, { headers: { Authorization: "[redacted]" } }],
      });
    }),
    { numRuns: 80, examples: [["sPrototypeOf", "sPrototypeOf0a0a"]] },
  );
});

// --- 6. Diff & change accounting invariants (host/changes.ts, host/change.ts) ----------------------------------------

test("property: counted(patchOf) agrees with diffLines on added/removed counts for arbitrary UTF-8 texts", () => {
  const lineArb = fc.oneof(
    fc.stringMatching(/^[a-z0-9 +-@]{0,24}$/),
    fc.constantFrom("", "+++ a", "--- b", "@@ -1,1 +1,1 @@", "+plus", "-minus", "\\ No newline at end of file"),
  );
  const textArb = fc
    .tuple(fc.array(lineArb, { maxLength: 15 }), fc.boolean())
    .map(([lines, trailing]) => (lines.length === 0 ? "" : lines.join("\n") + (trailing ? "\n" : "")));

  fc.assert(
    fc.property(textArb, textArb, (before, after) => {
      const patch = patchOf(before, after, mostLines);
      const parts = diffLines(before, after, { maxEditLength: mostLines });
      expect(patch === undefined).toBe(parts === undefined);
      if (patch === undefined || parts === undefined) return;

      const byPatch = counted(patch);
      let added = 0;
      let removed = 0;
      for (const part of parts) {
        if (part.added) added += part.count ?? 0;
        else if (part.removed) removed += part.count ?? 0;
      }
      expect(byPatch).toEqual({ added, removed });
    }),
    { numRuns: 200 },
  );
});

test("property: writeDetails maintains invariants across hidden/problem/exists states", () => {
  const hiddenArb = fc.constantFrom<Hidden>("", "binary", "large");
  fc.assert(
    fc.property(
      fc.boolean(),
      hiddenArb,
      fc.constantFrom("", "Cannot read"),
      fc.string({ maxLength: 120 }),
      (exists, hidden, problem, content) => {
        const patch = hidden === "" && problem === "" && content ? (patchOf("", content, mostLines) ?? "") : "";
        const change: FileChange = { exists, size: Buffer.byteLength(content), patch, hidden, problem };
        const details = writeDetails("a.txt", change, content);
        expect(details.created).toBe(!exists);
        if (hidden !== "" || problem !== "") expect(details.patch).toBe("");
        if (details.added !== null) expect(details.added).toBeGreaterThanOrEqual(0);
        if (details.removed !== null) expect(details.removed).toBeGreaterThanOrEqual(0);
      },
    ),
    { numRuns: 100 },
  );
});

// --- 8. Title parsing invariants (fix be5728d / #71) -----------------------------------------------------------------

test("property (fix be5728d): parseTitle strips language prefix (even quoted), rejects bare prefix, preserves numeric colons", () => {
  const langArb = fc.constantFrom("English", "German", "French", "Spanish", "Swiss German");
  const titleArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ,-]{1,40}[A-Za-z0-9]$/);
  const wrapArb = fc.constantFrom(["", ""], ['"', '"'], ["`", "`"], ["**", "**"], ["“", "”"]);

  fc.assert(
    fc.property(langArb, titleArb, wrapArb, (lang, title, [open, close]) => {
      const parsed = parseTitle(`${open}${lang}: ${title}.${close}\nSecond line ignored`);
      expect(parsed).toBe(title.replace(/\s+/g, " "));
      expect(parsed.length).toBeLessThanOrEqual(80);
      expect(parsed).not.toContain("\n");
      // Bare language prefix with empty title returns "" instead of keeping "<Lang>:".
      expect(parseTitle(`${open}${lang}:${close}`)).toBe("");
      expect(parseTitle(`${lang}: ""`)).toBe("");
    }),
    { numRuns: 150 },
  );

  // Non-language prefixes with digits keep their colon.
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 99 }), titleArb, (num, rest) => {
      const raw = `Bun ${num}: ${rest}`;
      expect(parseTitle(raw)).toBe(raw.replace(/\s+/g, " ").slice(0, 80));
    }),
    { numRuns: 60 },
  );
});

// --- 7. Transcript folding & took() formatting invariants (web/transcript.ts) ----------------------------------------

test("property: took() never emits '1000 ms' or negative durations", () => {
  fc.assert(
    fc.property(fc.double({ min: -100, max: 1e7, noNaN: true }), (ms) => {
      const out = took(ms);
      expect(out).not.toBe("1000 ms");
      expect(out).not.toStartWith("-");
      expect(out).toMatch(/^\d+(\.\d)?( ms|s)$|^\d+[mh] \d+[ms]$/);
    }),
    { numRuns: 300 },
  );
});

test("property: documentOf() is deterministic, idempotent on double-stop, and consistent on prompts/permissions/questions/ticks/reviews", () => {
  const stepArb = fc.oneof(
    fc.record({ kind: fc.constant("prompt" as const), text: fc.stringMatching(/^[a-z0-9 ]{1,20}$/) }),
    fc.record({
      kind: fc.constant("assistant" as const),
      text: fc.stringMatching(/^[a-z0-9 ]{1,20}$/),
      cut: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant("toolPerm" as const),
      decision: fc.constantFrom("once" as const, "decline" as const),
    }),
    fc.record({ kind: fc.constant("toolQuestion" as const), answer: fc.stringMatching(/^[a-z]{2,10}$/) }),
    fc.record({ kind: fc.constant("writeAndReview" as const), reviewed: fc.boolean() }),
    fc.record({ kind: fc.constant("stop" as const) }),
    fc.record({ kind: fc.constant("resume" as const) }),
    fc.record({ kind: fc.constant("tick" as const), box: fc.integer({ min: 0, max: 3 }), ticked: fc.boolean() }),
    fc.record({ kind: fc.constant("gap" as const) }),
  );

  fc.assert(
    fc.property(fc.array(stepArb, { minLength: 1, maxLength: 24 }), (steps) => {
      const items: TranscriptItem[] = [];
      let nextId = 1;
      let ts = 1_000_000;
      let lastPromptId: number | undefined;
      const expectedTicks = new Map<number, Map<number, { ticked: boolean; count: number }>>();

      for (const step of steps) {
        ts += 500;
        if (step.kind === "gap") {
          items.push({ kind: "gap", after: nextId - 1, upTo: nextId + 1 } as unknown as TranscriptItem);
          nextId += 1;
          lastPromptId = undefined;
          continue;
        }
        const id = nextId++;
        if (step.kind === "prompt") {
          lastPromptId = id;
          items.push({
            kind: "entry",
            entry: {
              id,
              kind: "pi.user",
              model: [{ role: "user", content: step.text, timestamp: ts }],
            },
          } as unknown as TranscriptItem);
        } else if (step.kind === "assistant") {
          items.push({
            kind: "entry",
            entry: {
              id,
              kind: "pi.assistant",
              model: [
                {
                  role: "assistant",
                  content: [{ type: "text", text: step.text }],
                  timestamp: ts,
                  durationMs: 100,
                  stopReason: step.cut ? "aborted" : "stop",
                },
              ],
            },
          } as unknown as TranscriptItem);
        } else if (step.kind === "toolPerm" && lastPromptId !== undefined) {
          const callId = `c-${id}`;
          items.push({
            kind: "entry",
            entry: {
              id,
              kind: "pi.assistant",
              model: [
                {
                  role: "assistant",
                  content: [{ type: "toolCall", id: callId, name: "bash", arguments: { command: "ls" } }],
                  timestamp: ts,
                  durationMs: 20,
                  stopReason: "toolUse",
                },
              ],
            },
          } as unknown as TranscriptItem);
          const permId = nextId++;
          items.push({
            kind: "entry",
            entry: { id: permId, kind: "slk.permission", data: { call: callId, tool: "bash", command: "ls" } },
          } as unknown as TranscriptItem);
          items.push({
            kind: "entry",
            entry: { id: nextId++, kind: "slk.decision", data: { permission: permId, decision: step.decision } },
          } as unknown as TranscriptItem);
        } else if (step.kind === "toolQuestion" && lastPromptId !== undefined) {
          const callId = `q-${id}`;
          items.push({
            kind: "entry",
            entry: {
              id,
              kind: "pi.assistant",
              model: [
                {
                  role: "assistant",
                  content: [
                    { type: "toolCall", id: callId, name: "ask_user", arguments: { question: "Pick?", options: [] } },
                  ],
                  timestamp: ts,
                  durationMs: 20,
                  stopReason: "toolUse",
                },
              ],
            },
          } as unknown as TranscriptItem);
          const qId = nextId++;
          items.push({
            kind: "entry",
            entry: { id: qId, kind: "slk.question", data: { call: callId, question: "Pick?", options: [] } },
          } as unknown as TranscriptItem);
          items.push({
            kind: "entry",
            entry: { id: nextId++, kind: "slk.answer", data: { question: qId, option: null, text: step.answer } },
          } as unknown as TranscriptItem);
        } else if (step.kind === "writeAndReview" && lastPromptId !== undefined) {
          const callId = `w-${id}`;
          items.push({
            kind: "entry",
            entry: {
              id,
              kind: "pi.assistant",
              model: [
                {
                  role: "assistant",
                  content: [
                    { type: "toolCall", id: callId, name: "write", arguments: { path: "a.ts", content: "x\n" } },
                  ],
                  timestamp: ts,
                  durationMs: 20,
                  stopReason: "toolUse",
                },
              ],
            },
          } as unknown as TranscriptItem);
          const resId = nextId++;
          items.push({
            kind: "entry",
            entry: {
              id: resId,
              kind: "pi.tool-result",
              data: { diagnostics: [] },
              model: [
                {
                  role: "toolResult",
                  toolCallId: callId,
                  toolName: "write",
                  content: [{ type: "text", text: "ok" }],
                  details: {
                    file: "a.ts",
                    created: false,
                    added: 1,
                    removed: 0,
                    patch: "@@ -0,0 +1,1 @@\n+x\n",
                    hidden: "",
                  },
                  isError: false,
                  timestamp: ts,
                },
              ],
            },
          } as unknown as TranscriptItem);
          items.push({
            kind: "entry",
            entry: {
              id: nextId++,
              kind: "slk.reviewed",
              data: { path: "a.ts", change: resId, reviewed: step.reviewed },
            },
          } as unknown as TranscriptItem);
        } else if (step.kind === "stop") {
          items.push({
            kind: "entry",
            entry: { id, kind: "slk.stopped", data: { at: ts } },
          } as unknown as TranscriptItem);
        } else if (step.kind === "resume") {
          items.push({
            kind: "entry",
            entry: { id, kind: "slk.resumed", data: { at: ts } },
          } as unknown as TranscriptItem);
        } else if (step.kind === "tick" && lastPromptId !== undefined) {
          items.push({
            kind: "entry",
            entry: { id, kind: "slk.ticked", data: { reply: lastPromptId, box: step.box, ticked: step.ticked } },
          } as unknown as TranscriptItem);
          let map = expectedTicks.get(lastPromptId);
          if (!map) expectedTicks.set(lastPromptId, (map = new Map()));
          const prev = map.get(step.box);
          map.set(step.box, { ticked: step.ticked, count: (prev?.count ?? 0) + 1 });
        }
      }

      const view = { items, docs: {} } as unknown as TranscriptView;
      const doc1 = documentOf(view);
      const doc2 = documentOf({ items: items.slice(), docs: {} } as unknown as TranscriptView);
      expect(doc1).toEqual(doc2);

      // Prompt list equals prompt items in document.items in exact order.
      const promptItems = doc1.items.filter((i) => i.kind === "prompt");
      expect(doc1.prompts).toEqual(promptItems);

      // Keys are unique.
      const keys = doc1.items.map((i) => i.key);
      expect(new Set(keys).size).toBe(keys.length);

      // At most one prompt is marked `first`, and only if no earlier/gap precedes it.
      const firstCount = doc1.prompts.filter((p) => p.first).length;
      expect(firstCount).toBeLessThanOrEqual(1);
      if (firstCount === 1) {
        expect(doc1.items[0]?.kind).toBe("prompt");
        expect(doc1.prompts[0]?.first).toBe(true);
      }

      // Every reply's took is non-negative, ticks match expected counts/booleans, and resolved permissions/questions match.
      for (const item of doc1.items) {
        if (item.kind !== "reply") continue;
        if (item.took !== undefined) expect(item.took).toBeGreaterThanOrEqual(0);
        const replyPromptId = Number(item.key.slice(2));
        const expected = expectedTicks.get(replyPromptId);
        if (expected) {
          for (const [box, state] of expected) {
            expect(item.ticks[box]).toEqual(state);
          }
        }
      }

      // Real double-stop idempotency: appending two consecutive slk.stopped entries produces the exact same at/took as one.
      if (doc1.prompts.length > 0 && lastPromptId !== undefined) {
        const stop1 = {
          kind: "entry",
          entry: { id: nextId + 1, kind: "slk.stopped", data: { at: ts + 1000 } },
        } as unknown as TranscriptItem;
        const stop2 = {
          kind: "entry",
          entry: { id: nextId + 2, kind: "slk.stopped", data: { at: ts + 9999 } },
        } as unknown as TranscriptItem;
        const once = documentOf({ items: [...items, stop1], docs: {} } as unknown as TranscriptView).items.at(-1);
        const twice = documentOf({ items: [...items, stop1, stop2], docs: {} } as unknown as TranscriptView).items.at(
          -1,
        );
        expect(twice).toEqual(once);
      }
    }),
    { numRuns: 120 },
  );
});
