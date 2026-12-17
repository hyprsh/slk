// The words for what the agent did with its tools (web/activity.ts and host/calls.ts): the line that counts a run of calls, the line
// while one is under way, what counts as a run of tests, and the lines of a diff.
import { expect, test } from "bun:test";
import { describe, isTestRun, kindOf, stepsOf } from "../host/calls.ts";
import { changed, diffOf, lineCount, summarize, working, written } from "../web/activity.ts";
import type { Call } from "../web/transcript.ts";

let lastId = 0;
const call = (name: string, args: Call["args"], state: Call["state"] = "done"): Call => ({
  id: `call_${++lastId}`,
  name,
  args,
  state,
  result: undefined,
  output: "",
  dropped: 0,
  permission: undefined,
  question: undefined,
});
const read = (path: string, state?: Call["state"]) => call("read", { path }, state);
const edit = (path: string, state?: Call["state"]) => call("edit", { path, edits: [] }, state);
const write = (path: string, state?: Call["state"]) => call("write", { path, content: "" }, state);
const bash = (command: string, state?: Call["state"]) => call("bash", { command }, state);
const times = <T>(n: number, make: (index: number) => T) => Array.from({ length: n }, (_, index) => make(index));

test("the design's lines come from calls", () => {
  expect(
    summarize([
      ...["package.json", "index.html", "journal.css", "entries.json"].map((path) => read(path)),
      write("sunset.webp"),
      edit("index.html"),
      edit("journal.css"),
    ]),
  ).toBe("Explored 4 files, made 3 changes");
  expect(
    summarize([edit("src/scene.ts"), write("src/scene.test.ts"), ...times(6, () => bash("bun test scene.test.ts"))]),
  ).toBe("Edited 2 files, ran 6 tests");
  expect(summarize([read("index.html"), read("journal.css")])).toBe("Read 2 files");
  expect(summarize(["morning.webp", "daylight.webp", "sunset.webp"].map((path) => read(path)))).toBe(
    "Inspected 3 images",
  );
});

test("one of a kind is written in the singular", () => {
  expect(summarize([read("a.ts")])).toBe("Read 1 file");
  expect(summarize([read("a.png")])).toBe("Inspected 1 image");
  expect(summarize([edit("a.ts")])).toBe("Edited 1 file");
  expect(summarize([write("a.ts")])).toBe("Edited 1 file");
  expect(summarize([bash("ls")])).toBe("Ran 1 command");
  expect(summarize([bash("bun test")])).toBe("Ran 1 test");
  expect(summarize([read("a.ts"), edit("a.ts")])).toBe("Explored 1 file, made 1 change");
  expect(summarize([call("fly", {})])).toBe("1 other call");
  expect(summarize([read("a.ts", "failed")])).toBe("1 call failed");
});

test("a file is counted once, however often it is read or edited, and a change once for every call", () => {
  expect(summarize([read("a.ts"), read("a.ts"), read("b.ts")])).toBe("Read 2 files");
  expect(summarize([edit("a.ts"), edit("a.ts"), write("a.ts")])).toBe("Edited 1 file");
  expect(summarize([read("a.ts"), edit("a.ts"), edit("a.ts"), write("b.ts")])).toBe("Explored 1 file, made 3 changes");
  // A file is the path as the call gives it.
  expect(summarize([read("a.ts"), read("./a.ts")])).toBe("Read 2 files");
});

test("the kinds are said in one order, and what was looked at is explored once something was changed", () => {
  expect(summarize([bash("ls"), read("a.png"), read("a.ts")])).toBe("Read 1 file, inspected 1 image, ran 1 command");
  expect(summarize([bash("ls"), read("a.png"), read("a.ts"), edit("b.ts")])).toBe(
    "Explored 2 files, made 1 change, ran 1 command",
  );
  expect(summarize([bash("git status"), bash("bun test"), bash("ls"), bash("cargo test")])).toBe(
    "Ran 2 tests and 2 commands",
  );
  expect(summarize([call("fly", {}), call("swim", {}), edit("a.ts"), bash("make test")])).toBe(
    "Edited 1 file, ran 1 test, 2 other calls",
  );
});

test("a call that failed is counted as failed, and as nothing else", () => {
  expect(summarize([read("a.ts"), read("missing.ts", "failed")])).toBe("Read 1 file, 1 failed");
  expect(summarize([edit("a.ts", "failed"), edit("b.ts")])).toBe("Edited 1 file, 1 failed");
  // A read that failed looked at nothing, so the file that was changed was not explored first.
  expect(summarize([read("a.ts", "failed"), edit("a.ts")])).toBe("Edited 1 file, 1 failed");
  expect(summarize([...times(5, () => bash("bun test")), bash("bun test", "failed")])).toBe("Ran 5 tests, 1 failed");
  expect(summarize([bash("false", "failed"), read("x", "failed"), call("fly", {}, "failed")])).toBe("3 calls failed");
});

test("a command runs tests when it names a test runner, or the test command of a tool that has one", () => {
  for (const command of [
    "bun test",
    "bun test scene.test.ts",
    "cd app && bun test",
    "./node_modules/.bin/bun test",
    "bun run test",
    "bun run test:unit",
    "bun --bail test",
    "npm test",
    "npm run test -- --watch=false",
    "pnpm test",
    "yarn test",
    "deno test",
    "cargo test -p core",
    "go test ./...",
    "swift test",
    "dotnet test",
    "mix test",
    "make test",
    "./gradlew test",
    "mvn test",
    "rake test",
    "pytest",
    "python -m pytest tests/ -q",
    "uv run pytest",
    "npx vitest run",
    "node_modules/.bin/jest --ci",
    "bundle exec rspec",
    "npx playwright test",
    "node --test",
    "node --experimental-strip-types --test test/",
    "(cd api; go test ./...) | tail -5",
    "FOO=1 bun test 2>&1 | tail",
    "npm --prefix app test",
    "pnpm --filter web test",
    "make -C app test",
    "make -j8 test",
    "bun --cwd=web test",
  ]) {
    expect([command, isTestRun(command)]).toEqual([command, true]);
  }
  for (const command of [
    "ls test",
    "cat test.txt",
    "bun run build",
    "bun testing",
    "bun install",
    "npm run lint",
    "echo test",
    "git status",
    "mkdir tests",
    "cargo build",
    "go build ./...",
    "node test.js",
    "rm -rf jest-cache",
    "make testbed",
    "grep -r pytestmark .",
    "node build.js && echo --test",
    "node --test-reporter spec build.js",
    "npm install test",
    "bun add -d test",
    "",
  ]) {
    expect([command, isTestRun(command)]).toEqual([command, false]);
  }
  expect(kindOf(bash("bun test"))).toBe("test");
  // Many options do not hold up the host, which tells a command in words too.
  const start = performance.now();
  expect(isTestRun(`bun${" -C".repeat(200)}`)).toBe(false);
  expect(performance.now() - start).toBeLessThan(1000);
  expect(kindOf(bash("bun run build"))).toBe("command");
});

test("a picture is what the model got as one, and until then what is named as one", () => {
  for (const path of ["a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp", "f.bmp"]) expect(kindOf(read(path))).toBe("image");
  for (const path of ["a.svg", "png", "notes.png.txt", "b.pdf"]) expect(kindOf(read(path))).toBe("read");
  const got = (path: string, image: boolean) => ({ ...read(path), result: { image } as Call["result"] });
  expect(kindOf(got("cover", true))).toBe("image");
  expect(kindOf(got("notes.png", false))).toBe("read");
  expect(summarize([got("cover", true), got("notes.png", false)])).toBe("Read 1 file, inspected 1 image");
});

test("a call is described by its tool and what it is about, in the present until it has ended", () => {
  expect(describe(read("web/index.html", "running"))).toBe("Reading index.html");
  expect(describe(call("ask_user", { question: "Which?" }, "pending"))).toBe("Asking a question");
  expect(describe(call("ask_user", { question: "Which?" }, "failed"))).toBe("Asked a question");
  expect(describe(read("web/index.html"))).toBe("Read index.html");
  expect(describe(read("covers/sunset.webp", "pending"))).toBe("Inspecting sunset.webp");
  expect(describe(read("covers/sunset.webp"))).toBe("Inspected sunset.webp");
  expect(describe(edit("/Users/me/src/scene.ts", "running"))).toBe("Editing scene.ts");
  expect(describe(edit("src/scene.ts", "failed"))).toBe("Edited scene.ts");
  expect(describe(write("notes.md", "running"))).toBe("Writing notes.md");
  expect(describe(write("notes.md"))).toBe("Wrote notes.md");
  expect(describe(bash("bun test", "running"))).toBe("Running bun test");
  expect(describe(bash("bun test"))).toBe("Ran bun test");
  expect(describe(call("fly", {}, "running"))).toBe("Calling fly");
  expect(describe(call("plan", {}, "pending"))).toBe("Planning the steps");
  expect(describe(call("plan", {}))).toBe("Planned the steps");
  // A command is one line, and not a long one.
  expect(describe(bash("  cd app &&\n  bun test  ", "running"))).toBe("Running cd app && bun test");
  const long = describe(bash(`echo ${"word ".repeat(40)}`, "running"));
  expect(long).toHaveLength("Running ".length + 60);
  expect(long.endsWith("…")).toBe(true);
  // While the model still writes the call, what it is about may not be there yet.
  expect(describe(call("read", {}, "pending"))).toBe("Reading a file");
  expect(describe(call("write", {}, "pending"))).toBe("Writing a file");
  expect(describe(call("bash", {}, "pending"))).toBe("Running a command");
});

test("the steps of a plan are read from its call, also while the model still writes it", () => {
  expect(stepsOf({})).toEqual([]);
  expect(stepsOf({ steps: "one" })).toEqual([]);
  const steps = [
    { title: " Read\n the notes ", state: "done", file: " a.ts " },
    { title: "Build", state: "?" },
  ];
  expect(stepsOf({ steps: [...steps, { state: "open" }, { title: " " }, null, "x"] })).toEqual([
    { title: "Read the notes", state: "done", file: "a.ts" },
    { title: "Build", state: "open", file: null },
  ]);
});

test("the web: a search by its query, a page by its address, and both counted", () => {
  const search = (query: string, state?: Call["state"]) => call("web_search", { query }, state);
  const fetch = (url: string, state?: Call["state"]) => call("web_fetch", { url }, state);
  expect(describe(search("zig  latest\nrelease", "running"))).toBe("Searching the web for zig latest release");
  expect(describe(search("zig"))).toBe("Searched the web for zig");
  expect(describe(call("web_search", {}, "pending"))).toBe("Searching the web");
  expect(describe(fetch("https://ziglang.org/download/", "running"))).toBe("Reading ziglang.org/download/");
  expect(describe(fetch("https://ziglang.org/", "failed"))).toBe("Read ziglang.org/");
  expect(describe(call("web_fetch", {}, "pending"))).toBe("Reading a page");
  expect(summarize([search("a"), search("b"), fetch("https://a.org"), read("a.ts")])).toBe(
    "Read 1 file, searched the web 2 times, read 1 page",
  );
  expect(summarize([search("a"), fetch("https://a.org"), fetch("https://b.org")])).toBe(
    "Searched the web 1 time, read 2 pages",
  );
});

test("the line of a run that is under way names the call that has not ended, and says when the model is asked", () => {
  expect(working([read("a.ts"), bash("bun test", "running")])).toBe("Running bun test");
  expect(working([read("a.ts", "running"), edit("b.ts", "pending")])).toBe("Reading a.ts");
  expect(working([read("a.ts"), edit("b.ts", "pending")])).toBe("Editing b.ts");
  expect(working([read("a.ts"), read("b.ts", "failed")])).toBe("Thinking…");
  expect(working([read("a.ts"), bash("bun test", "declined")])).toBe("Thinking…");
});

test("a call that waits for a permission is waiting and not running, and a declined one is declined and not failed", () => {
  // While nothing else is under way, the line says what the thread waits for.
  expect(working([bash("bun test", "waiting")])).toBe("Waiting for permission");
  expect(working([read("a.ts"), bash("bun test", "waiting"), bash("ls", "waiting")])).toBe("Waiting for permission");
  // A call that runs beside it is what the thread is doing.
  expect(working([bash("bun test", "waiting"), bash("ls", "running")])).toBe("Running ls");
  expect(working([bash("bun test", "waiting"), read("a.ts", "pending")])).toBe("Reading a.ts");
  expect(describe(bash("bun test", "waiting"))).toBe("Wants to run bun test");
  expect(describe(read("/etc/hosts", "waiting"))).toBe("Wants to read hosts");
  expect(describe(read("/tmp/photo.png", "waiting"))).toBe("Wants to inspect photo.png");
  expect(describe(edit("/etc/hosts", "waiting"))).toBe("Wants to edit hosts");
  expect(describe(write("/tmp/notes.md", "waiting"))).toBe("Wants to write notes.md");
  expect(describe(bash("bun test", "declined"))).toBe("Did not run bun test");
  expect(describe(write("/tmp/notes.md", "declined"))).toBe("Did not write notes.md");
  expect(describe(read("/etc/hosts", "declined"))).toBe("Did not read hosts");
  // Declined calls are counted as such, after the ones that failed, and as nothing else.
  expect(summarize([bash("ls"), bash("bun test", "declined")])).toBe("Ran 1 command, 1 declined");
  expect(summarize([bash("ls", "failed"), bash("bun test", "declined"), read("/etc/hosts", "declined")])).toBe(
    "1 call failed, 2 declined",
  );
  expect(summarize([bash("bun test", "declined")])).toBe("1 call declined");
  expect(summarize([read("a"), write("/tmp/b", "declined"), bash("rm -rf x", "declined")])).toBe(
    "Read 1 file, 2 declined",
  );
});

test("a patch is read as lines with their numbers before and after, and a write as lines that are all new", () => {
  const patch = [
    "--- src/scene.ts",
    "+++ src/scene.ts",
    "@@ -8,3 +8,5 @@",
    " export function sceneAt(hour: number) {",
    '-  return "sunset";',
    '+  if (hour >= 5 && hour < 11) return "morning";',
    '+  if (hour >= 11 && hour < 17) return "daylight";',
    '+  return "sunset";',
    " }",
    "@@ -40,2 +42,1 @@",
    " ",
    "-// done",
    "\\ No newline at end of file",
    "",
  ].join("\n");
  const lines = diffOf(patch);
  expect(lines.map((line) => [line.before, line.after, line.sign, line.text])).toEqual([
    [8, 8, " ", "export function sceneAt(hour: number) {"],
    [9, undefined, "-", '  return "sunset";'],
    [undefined, 9, "+", '  if (hour >= 5 && hour < 11) return "morning";'],
    [undefined, 10, "+", '  if (hour >= 11 && hour < 17) return "daylight";'],
    [undefined, 11, "+", '  return "sunset";'],
    [10, 12, " ", "}"],
    [undefined, undefined, " ", ""],
    [40, 42, " ", ""],
    [41, undefined, "-", "// done"],
  ]);
  // The count is of the patch itself, without the two lines that name the file.
  expect(changed({ patch })).toBe("+3 −2");
  expect(changed({ patch: "--- a\n+++ a\n@@ -1 +1,2 @@\n one\n+two\n" })).toBe("+1");
  expect(changed({ patch: "--- a\n+++ a\n@@ -1,2 +1 @@\n one\n-two\n" })).toBe("−1");
  expect(changed({ patch: "" })).toBe("");
  expect(diffOf("")).toEqual([]);

  expect(written("one\ntwo\n").map((line) => [line.before, line.after, line.sign, line.text])).toEqual([
    [undefined, 1, "+", "one"],
    [undefined, 2, "+", "two"],
  ]);
  expect(written("no line break")).toHaveLength(1);
  expect(written("")).toEqual([]);
  expect(written("\n")).toHaveLength(1);
  expect(changed({ content: "one\n\nthree" })).toBe("+3");
  expect(changed({ content: "" })).toBe("");
  expect(["", "one", "one\n", "one\ntwo", "\n"].map(lineCount)).toEqual([0, 1, 1, 2, 1]);
});
