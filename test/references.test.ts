// References: the user's commands, skills, and the files and threads a prompt names,
// with the fake provider. What the model gets, what the thread keeps, the tool `skill` and its gate, and what
// completion lists. Like the other tests of the host these run from source and against both executables. The skills
// of `~` are in the host's own home, its folder (test/host.ts).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostMessage, Prompt, Thread } from "../host/contract.ts";
import type { TranscriptView } from "../web/sync.ts";
import { docs, rawClient, start } from "./engine.ts";
import { until } from "./host.ts";
import type { Message, Reply } from "./provider.ts";

type Host = Awaited<ReturnType<typeof start>>;
type Tool = Extract<Reply["tool"], { name: string }>;

const call = (name: string, args: Tool["args"]): Reply => ({ chunks: [], tool: { name, args } });
const done: Reply = { chunks: ["Done."] };
const text = ({ content }: Message) =>
  typeof content === "string" ? (content ?? "") : (content ?? []).map((part) => part.text ?? "").join("");
/** What the model got of the last prompt of the last request, and the results of its tool calls. */
const lastPrompt = (host: Host) =>
  text(
    host
      .requests()
      .at(-1)!
      .messages.findLast((message) => message.role === "user")!,
  );
const results = (host: Host) =>
  host
    .requests()
    .at(-1)!
    .messages.filter((message) => message.role === "tool")
    .map(text);
/** The prompts of a view as the thread keeps them: the kind of entry, and the text the user typed. */
const prompts = (view: TranscriptView) =>
  view.items.flatMap((item) => {
    if (item.kind !== "entry") return [];
    const { entry } = item;
    if (entry.kind === "slk.prompt") return [{ kind: entry.kind, text: (entry.data as unknown as Prompt).text }];
    if (entry.kind === "pi.user") return [{ kind: entry.kind, text: text(entry.model![0] as unknown as Message) }];
    return [];
  });
/** The list of skills of a system message, which comes after slk's lines on style and the AGENTS.md files. */
const listOf = (system: Message) => {
  const prompt = text(system);
  return prompt.slice(prompt.indexOf("Skills are instructions"));
};
/** The line of slk's own skill. */
const houseStyle = { name: "house-style", description: expect.stringMatching(/^\S.+$/) };
const kinds = (view: TranscriptView) => view.items.flatMap((item) => (item.kind === "entry" ? [item.entry.kind] : []));

/** A skill in `folder`: `<name>/SKILL.md` with its frontmatter and body. */
function skill(folder: string, name: string, description: string, body = `Do ${name} well.`) {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`);
}

/** Sends a request on a socket of its own, as a client does, and returns the host's answer or error. */
async function request(host: Host, method: string, args: unknown): Promise<HostMessage> {
  const client = await rawClient(host);
  try {
    return await client.send(method, args);
  } finally {
    client.close();
  }
}

test("a command in the first word is expanded for the model, and the thread keeps the prompt as it was typed", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const watched = await host.watch(thread.id);
  mkdirSync(join(host.home, "commands"));
  writeFileSync(
    join(host.home, "commands", "review.md"),
    "---\ndescription: Review the change for bugs\n---\n\nReview this for bugs.\n",
  );
  writeFileSync(join(host.home, "commands", "plain.md"), "\nSay what you see.\nMore.\n");
  writeFileSync(join(host.home, "commands", "notes.txt"), "Not a command.");

  await host.ask(thread, "/review the parser", "Done.");
  expect(lastPrompt(host)).toBe("Review this for bugs.\n\nthe parser");
  await host.ask(thread, "  /plain", "Done.");
  expect(lastPrompt(host)).toBe("Say what you see.\nMore.");
  // Elsewhere than the first word, and a command that is not there, are text.
  await host.ask(thread, "Please /review it", "Done.");
  expect(lastPrompt(host)).toBe("Please /review it");
  await host.ask(thread, "/nothing here", "Done.");
  expect(lastPrompt(host)).toBe("/nothing here");
  await until(
    () => prompts(watched.view).length,
    (count) => count === 4,
  );
  expect(prompts(watched.view)).toEqual([
    { kind: "slk.prompt", text: "/review the parser" },
    { kind: "slk.prompt", text: "  /plain" },
    { kind: "pi.user", text: "Please /review it" },
    { kind: "pi.user", text: "/nothing here" },
  ]);
  // The title is the prompt as it was typed.
  expect(host.threads().find((row) => row.id === thread.id)!.title).toBe("/review the parser");

  // Completion lists the commands, by name, with their description or their first line.
  expect(await request(host, "commands", { thread: thread.id })).toEqual({
    type: "answer",
    id: 1,
    result: {
      commands: [
        { name: "plain", description: "Say what you see." },
        { name: "review", description: "Review the change for bugs" },
      ],
      skills: [houseStyle],
    },
  });
});

test("a typed answer to a question is answer text: a command in it is not expanded", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  mkdirSync(join(host.home, "commands"));
  writeFileSync(join(host.home, "commands", "review.md"), "Review this for bugs.");
  const options = [{ title: "One" }, { title: "Two" }];
  host.provider.script(call("ask_user", { question: "Which?", options }), done);
  await host.sync.send(thread.id, "Go");
  await host.row(thread, (row) => row.state === "waiting");
  const watched = await host.watch(thread.id);
  const asked = await until(
    () => watched.view.items.find((item) => item.kind === "entry" && item.entry.kind === "slk.question"),
    (found) => found !== undefined,
  );
  await host.sync.answer(thread.id, Number(asked!.kind === "entry" && asked!.entry.id), { text: "/review" });
  await host.row(thread, (row) => row.state === "idle");
  expect(results(host)).toEqual(["The user answered in their own words:\n/review"]);
});

test("a skill is listed by name and line, loaded by the tool skill without asking, and judged by its real path", async () => {
  await using host = await start();
  const project = await host.project("One");
  const thread = await host.thread(project);
  const mine = join(host.folder, ".agents", "skills");
  const theirs = join(project.folder, ".agents", "skills");
  skill(mine, "house-style", "How long write-ups look", "Use short sentences.");
  skill(mine, "shared", "The user's own");
  skill(theirs, "shared", "The project's, which comes first");
  skill(theirs, "deploy", `Deploy the site. ${"Long. ".repeat(40)}`);
  // A skill of the project's folder whose SKILL.md leads out of it, one into the data folder, a folder without
  // SKILL.md and a name that is no name are not skills.
  writeFileSync(join(host.folder, "secret.md"), "---\nname: outside\ndescription: Outside\n---\nSecret outside.\n");
  mkdirSync(join(theirs, "outside"));
  symlinkSync(join(host.folder, "secret.md"), join(theirs, "outside", "SKILL.md"));
  mkdirSync(join(mine, "token"));
  symlinkSync(join(host.home, "token"), join(mine, "token", "SKILL.md"));
  mkdirSync(join(mine, "empty"));
  skill(mine, "-bad", "Not a name");
  // The user's own skill leads where the user put it: here outside the host's folder.
  mkdirSync(join(mine, "hosts"));
  symlinkSync("/etc/hosts", join(mine, "hosts", "SKILL.md"));

  await host.ask(thread, "Hello", "Hi.");
  const system = host.requests()[0]!.messages.find((message) => message.role === "system")!;
  // The user's house-style stands in place of slk's own, and first in the list as slk's would be.
  expect(listOf(system)).toBe(
    [
      "Skills are instructions for kinds of tasks. Before a task that one is for, load it with the skill tool.",
      "- house-style: How long write-ups look",
      "- deploy: Deploy the site. Long. Long. Long. Long. Long. Long. Long. Long. Long. Long. Long. Long.…",
      "- shared: The project's, which comes first",
      "- hosts",
    ].join("\n"),
  );
  for (const line of listOf(system).split("\n").slice(1)) expect(line.length).toBeLessThanOrEqual(100);

  // The tool reads the skill's SKILL.md and nothing else, and asks nobody.
  host.provider.script(
    { chunks: [], tool: [call("skill", { name: "house-style" }).tool as Tool] },
    { chunks: [], tool: [call("skill", { name: "outside" }).tool as Tool] },
    { chunks: [], tool: [call("skill", { name: "token" }).tool as Tool] },
    done,
  );
  await host.sync.send(thread.id, "Write it up");
  const row = await host.row(thread, (row) => row.state !== "working");
  expect(row.state).toBe("idle");
  const requests = host.requests();
  const told = requests.slice(-3).map((request) => text(request.messages.at(-1)!));
  expect(told[0]).toBe(
    `<skill name="house-style" folder="${realpathSync(join(mine, "house-style"))}">\nUse short sentences.\n</skill>`,
  );
  for (const refused of told.slice(1)) expect(refused).toContain("There is no skill");
  expect(JSON.stringify(host.provider.requests)).not.toContain("Secret outside.");
  expect(JSON.stringify(host.provider.requests)).not.toContain(readFileSync(join(host.home, "token"), "utf8"));
  const watched = await host.watch(thread.id);
  expect(kinds(watched.view)).not.toContain("slk.permission");

  // A skill as the first word of a prompt gives the model its instructions, and the rest of the prompt.
  await host.ask(thread, "/shared now", "Done.");
  expect(lastPrompt(host)).toBe(
    `<skill name="shared" folder="${realpathSync(join(theirs, "shared"))}">\nDo shared well.\n</skill>\n\nnow`,
  );
  // Completion lists them.
  const listed = await request(host, "commands", { project: project.id });
  expect(listed.type === "answer" && listed.result).toEqual({
    commands: [],
    skills: [
      { name: "house-style", description: "How long write-ups look" },
      { name: "deploy", description: expect.stringMatching(/^Deploy the site\. .*…$/) },
      { name: "shared", description: "The project's, which comes first" },
      { name: "hosts", description: "" },
    ],
  });
  // A thread that works in `~` has the user's skills as its folder's, and they are judged as such: one that leads out
  // of the folder is not a skill there.
  const home = await host.sync.createProject({ name: "Home", folder: host.folder });
  const homeListed = await request(host, "commands", { project: home.id });
  expect(homeListed.type === "answer" && homeListed.result).toEqual({
    commands: [],
    skills: [
      { name: "house-style", description: "How long write-ups look" },
      { name: "shared", description: "The user's own" },
    ],
  });
});

test("slk's own skill, house-style, is in the executable: listed first, loaded without asking, and named as a first word", async () => {
  await using host = await start();
  const project = await host.project("One");
  const thread = await host.thread(project);
  skill(join(host.folder, ".agents", "skills"), "deploy", "Deploy the site");
  host.provider.script({ chunks: [], tool: [call("skill", { name: "house-style" }).tool as Tool] }, done);
  await host.sync.send(thread.id, "Write it up");
  expect((await host.row(thread, (row) => row.state !== "working")).state).toBe("idle");
  const system = host.requests()[0]!.messages.find((message) => message.role === "system")!;
  // slk's lines on style come first and name the skill; its line comes first in the list.
  expect(text(system)).toStartWith("slk shows your replies as Markdown.");
  expect(text(system)).toContain("load the skill house-style.");
  expect(listOf(system).split("\n")).toEqual([
    "Skills are instructions for kinds of tasks. Before a task that one is for, load it with the skill tool.",
    expect.stringMatching(/^- house-style: .{20,}$/),
    "- deploy: Deploy the site",
  ]);
  // The tool gives its text, without a folder: it has no other files.
  const loaded = text(host.requests().at(-1)!.messages.at(-1)!);
  expect(loaded).toStartWith('<skill name="house-style">\n');
  expect(loaded).toEndWith("\n</skill>");
  expect(loaded).toContain("[^1]");
  const watched = await host.watch(thread.id);
  expect(kinds(watched.view)).not.toContain("slk.permission");
  // As a prompt's first word it gives the same, then the rest of the prompt.
  await host.ask(thread, "/house-style the notes", "Done.");
  expect(lastPrompt(host)).toBe(`${loaded}\n\nthe notes`);
  // Completion lists it.
  const listed = await request(host, "commands", { thread: thread.id });
  expect(listed.type === "answer" && listed.result).toEqual({
    commands: [],
    skills: [houseStyle, { name: "deploy", description: "Deploy the site" }],
  });
});

test("with many skills the prompt and the tools stay under 2,000 tokens, and the skills left out are counted", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const mine = join(host.folder, ".agents", "skills");
  for (let i = 0; i < 200; i++) {
    // Half of them with characters that the request carries as two.
    const words = i % 2 === 0 ? "in great detail " : '\\"quoted\\" ';
    skill(mine, `skill-${String(i).padStart(3, "0")}`, `"A skill that does task ${i} ${words.repeat(10)}"`);
  }
  await host.ask(thread, "Hello", "Hi.");
  const [request] = host.requests();
  const prompt = request!.messages.filter((message) => message.role === "system");
  const lines = listOf(prompt[0]!).split("\n");
  expect(lines.at(-1)).toMatch(/^- and \d+ more, not listed\.$/);
  // slk's own skill is listed first, so that no number of the user's leaves it out.
  expect(lines[1]).toMatch(/^- house-style: /);
  for (const line of lines.slice(1)) expect(line.length).toBeLessThanOrEqual(100);
  // An estimate, as the budget is one: four characters are a token.
  const tokens = (JSON.stringify(request!.tools).length + JSON.stringify(prompt).length - 2) / 4;
  console.log(`tokens: tools and prompt with 200 skills ${tokens}, skills listed ${lines.length - 2}`);
  expect(tokens).toBeLessThan(2000);
});

test("with many skills of short names and no line the prompt and the tools stay under 2,000 tokens", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const mine = join(host.folder, ".agents", "skills");
  // A line break between two lines is two characters in the request, and counts most where the lines are shortest.
  for (let i = 0; i < 700; i++) {
    mkdirSync(join(mine, `s${i}`), { recursive: true });
    writeFileSync(join(mine, `s${i}`, "SKILL.md"), "Do it.\n");
  }
  await host.ask(thread, "Hello", "Hi.");
  const [request] = host.requests();
  const prompt = request!.messages.filter((message) => message.role === "system");
  expect(listOf(prompt[0]!).split("\n").at(-1)).toMatch(/^- and \d+ more, not listed\.$/);
  const tokens = (JSON.stringify(request!.tools).length + JSON.stringify(prompt).length - 2) / 4;
  console.log(`tokens: tools and prompt with 700 skills of short names ${tokens}`);
  expect(tokens).toBeLessThan(2000);
});

test("a file the prompt names reaches the model, bounded, and never one the tools would have to ask for", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const { folder } = project;
  writeFileSync(join(folder, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(folder, "with space.md"), "Spaced.\n");
  writeFileSync(join(folder, "big.txt"), "line of text\n".repeat(5000));
  writeFileSync(join(folder, "zero.bin"), Buffer.from([1, 0, 2]));
  writeFileSync(join(folder, "picture.png"), "not really");
  mkdirSync(join(folder, "src"));
  writeFileSync(join(host.folder, "outside.txt"), "Outside text.\n");
  symlinkSync(join(host.folder, "outside.txt"), join(folder, "link.txt"));
  symlinkSync(join(host.home, "token"), join(folder, "tok"));
  symlinkSync(join(folder, "loop"), join(folder, "loop"));
  const watched = await host.watch(thread.id);

  await host.ask(thread, `Look at @a.ts, @"with space.md" and @nothing.ts.`, "Done.");
  expect(lastPrompt(host)).toBe(
    [
      `Look at @a.ts, @"with space.md" and @nothing.ts.`,
      '<file path="a.ts">\nexport const a = 1;\n\n</file>',
      '<file path="with space.md">\nSpaced.\n\n</file>',
    ].join("\n\n"),
  );

  await host.ask(thread, "@big.txt @zero.bin @picture.png @src @../outside.txt @link.txt @tok", "Done.");
  const got = lastPrompt(host);
  const big = /<file path="big.txt">\n([\s\S]*?)\n<\/file>/.exec(got)![1]!;
  expect(big.split("\n")).toHaveLength(2001);
  expect(big.endsWith("\n[The first 2000 lines, 25999 of 65000 bytes. `read` reads the rest.]")).toBe(true);
  expect(got).toContain('<file path="zero.bin">\nNot included: it is not text (3 bytes).\n</file>');
  expect(got).toContain('<file path="picture.png">\nNot included: it is an image. `read` shows it.\n</file>');
  expect(got).toContain('<file path="src">\nNot included: it is a folder.\n</file>');
  const outside = "Not included: it is outside the thread's folder. `read` reads it, if the user allows.";
  expect(got).toContain(`<file path="../outside.txt">\n${outside}\n</file>`);
  expect(got).toContain(`<file path="link.txt">\n${outside}\n</file>`);
  expect(got).toContain(
    `<file path="tok">\nNot included: it is in slk's own data folder, which the agent does not reach.\n</file>`,
  );
  expect(JSON.stringify(host.provider.requests)).not.toContain("Outside text.");
  expect(JSON.stringify(host.provider.requests)).not.toContain(readFileSync(join(host.home, "token"), "utf8"));
  // Nothing asked, and a prompt whose names lead to nothing is a prompt as before.
  expect(kinds(watched.view)).not.toContain("slk.permission");
  await host.ask(thread, "Email me@example.com about @gone.txt and @loop", "Done.");
  expect(lastPrompt(host)).toBe("Email me@example.com about @gone.txt and @loop");
  expect(prompts(watched.view).at(-1)).toEqual({
    kind: "pi.user",
    text: "Email me@example.com about @gone.txt and @loop",
  });
  // A file of exactly the bound is whole, and one byte more is cut at its last whole line.
  writeFileSync(join(folder, "bound.txt"), `${"x".repeat(1023)}\n`.repeat(50));
  writeFileSync(join(folder, "over.txt"), `${"x".repeat(1023)}\n`.repeat(50) + "y");
  await host.ask(thread, "@bound.txt @over.txt", "Done.");
  expect(lastPrompt(host)).toContain(`<file path="bound.txt">\n${`${"x".repeat(1023)}\n`.repeat(50)}\n</file>`);
  expect(lastPrompt(host)).toContain(
    `<file path="over.txt">\n${`${"x".repeat(1023)}\n`.repeat(49)}${"x".repeat(1023)}\n[The first 50 lines, 51199 of 51201 bytes. \`read\` reads the rest.]\n</file>`,
  );
});

test("a thread the prompt names reaches the model as its title, its prompts and the end of its last reply", async () => {
  await using host = await start();
  const project = await host.project();
  const planned = await host.thread(project);
  await host.ask(planned, "Plan the trip north", "We go north.");
  for (let i = 1; i <= 5; i++) await host.ask(planned, `Step ${i} ${"x".repeat(250)}`, "Fine.");
  await host.ask(planned, "Last", `${"word ".repeat(200)}The end.`);
  await host.sync.updateThread(planned.id, { title: 'Trip "north"' });
  const thread = await host.thread(project);
  const asked = host.requests().length;
  await host.ask(thread, `Use @thread:${planned.id} and @thread:999`, "Done.");
  // One request: no model was asked for a summary.
  expect(host.requests()).toHaveLength(asked + 1);
  const got = lastPrompt(host);
  const step = (i: number) => `- Step ${i} ${"x".repeat(192)}…`;
  expect(got).toBe(
    [
      `Use @thread:${planned.id} and @thread:999`,
      "",
      `<thread id="${planned.id}" title="Trip \\"north\\"">`,
      "Its prompts:",
      "- Plan the trip north",
      "- …",
      step(3),
      step(4),
      step(5),
      "- Last",
      "",
      "The end of its last reply:",
      `…${"word ".repeat(118)}The end.`,
      "</thread>",
    ].join("\n"),
  );
  expect(got.length).toBeLessThan(2000);
});

test("a follow-up keeps its typed text in the queue, and an edit names things anew", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  writeFileSync(join(project.folder, "a.ts"), "A.\n");
  writeFileSync(join(project.folder, "b.ts"), "B.\n");
  const hold = Promise.withResolvers<void>();
  host.provider.script({ chunks: ["Working", hold.promise, "."] });
  await host.sync.send(thread.id, "First");
  await host.row(thread, (row) => row.state === "working");
  const watched = await host.watch(thread.id);
  await host.sync.send(thread.id, "Then @a.ts");
  const queued = () =>
    docs(watched.view)["pi.inbox"].items as unknown as { id: number; content: string; entry?: unknown }[];
  await until(queued, (items) => items.length === 1);
  expect(queued()[0]).toMatchObject({
    content: 'Then @a.ts\n\n<file path="a.ts">\nA.\n\n</file>',
    entry: { kind: "slk.prompt", data: { text: "Then @a.ts" } },
  });
  await host.sync.editFollowUp(thread.id, queued()[0]!.id, "Plain");
  await until(queued, (items) => items[0]!.content === "Plain");
  expect(queued()[0]!.entry).toBeUndefined();
  await host.sync.editFollowUp(thread.id, queued()[0]!.id, "Now @b.ts");
  await until(queued, (items) => items[0]!.content !== "Plain");
  host.provider.script(done);
  hold.resolve();
  await host.row(thread, (row) => row.state === "idle" && row.lastLine === "Done.");
  expect(lastPrompt(host)).toBe('Now @b.ts\n\n<file path="b.ts">\nB.\n\n</file>');
  await until(
    () => prompts(watched.view),
    (list) => list.length === 2,
  );
  expect(prompts(watched.view)).toEqual([
    { kind: "pi.user", text: "First" },
    { kind: "slk.prompt", text: "Now @b.ts" },
  ]);
});

/** A thread for completion in a folder of its own, and the files the host offers for `query`. */
async function files(host: Host, thread: Thread, query: string) {
  const answer = await request(host, "files", { thread: thread.id, query });
  if (answer.type !== "answer") throw new Error(JSON.stringify(answer));
  return answer.result as { files: string[]; more: boolean };
}

test("completion lists the folder's files as git does, without running the repository's fsmonitor", async () => {
  await using host = await start();
  const project = await host.project();
  const { folder } = project;
  const thread = await host.thread(project);
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], { cwd: folder, env: { ...process.env, HOME: host.folder } });
  git("init", "-q");
  mkdirSync(join(folder, "src"));
  mkdirSync(join(folder, "build"));
  for (const name of ["src/app.tsx", "src/apple.ts", "map.txt", "build/app.js", "README.md"]) {
    writeFileSync(join(folder, name), "x");
  }
  writeFileSync(join(folder, ".gitignore"), "build/\n");
  git("add", "src/app.tsx", ".gitignore");
  // The agent can write the repository's configuration without asking: a program there must not run.
  writeFileSync(join(folder, "monitor.sh"), `#!/bin/sh\ntouch ${join(host.folder, "ran")}\n`, { mode: 0o755 });
  git("config", "core.fsmonitor", join(folder, "monitor.sh"));
  expect(await files(host, thread, "app")).toEqual({ files: ["src/app.tsx", "src/apple.ts"], more: false });
  expect(await files(host, thread, "AP")).toEqual({ files: ["src/app.tsx", "src/apple.ts", "map.txt"], more: false });
  expect((await files(host, thread, "")).files.sort()).toEqual(
    [".gitignore", "README.md", "map.txt", "monitor.sh", "src/app.tsx", "src/apple.ts"].sort(),
  );
  expect(Bun.file(join(host.folder, "ran")).size).toBe(0);
  expect(await Bun.file(join(host.folder, "ran")).exists()).toBe(false);

  // Many matches: 50, and more.
  for (let i = 0; i < 60; i++) writeFileSync(join(folder, `note-${i}.md`), "x");
  expect(await files(host, thread, "note-")).toMatchObject({ more: true });
  expect((await files(host, thread, "note-")).files).toHaveLength(50);
});

test("completion in a folder that is no repository lists its files, without .git, node_modules and the data folder", async () => {
  await using host = await start();
  // A project whose folder holds the data folder.
  const whole = await host.sync.createProject({ name: "Whole", folder: host.folder });
  const thread = await host.thread(whole);
  mkdirSync(join(host.folder, "node_modules", "x"), { recursive: true });
  writeFileSync(join(host.folder, "node_modules", "x", "index.js"), "x");
  mkdirSync(join(host.folder, "docs"));
  writeFileSync(join(host.folder, "docs", "token-notes.md"), "x");
  const listed = await files(host, thread, "token");
  expect(listed).toEqual({ files: ["docs/token-notes.md"], more: false });
  expect((await files(host, thread, "")).files.some((path) => path.startsWith("data/"))).toBe(false);
  expect((await files(host, thread, "index")).files).toEqual([]);
  // A project in the data folder: nothing of it.
  const data = await host.sync.createProject({ name: "Data", folder: host.home });
  expect(await files(host, await host.thread(data), "")).toEqual({ files: [], more: false });
});

test("completion does not list a data folder named like a way up, `..data`, inside the thread's folder", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "slk-test-")));
  await using host = await start({ folder, env: { SLK_HOME: join(folder, "..data") } });
  const whole = await host.sync.createProject({ name: "Whole", folder });
  const thread = await host.thread(whole);
  writeFileSync(join(folder, "token-notes.md"), "x");
  const listed = (await files(host, thread, "")).files;
  expect(listed).toContain("token-notes.md");
  expect(listed.filter((path) => path.startsWith("..data/"))).toEqual([]);
});

test("the requests of completion are checked as every other", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const refusals: [string, unknown, string][] = [
    ["files", { query: "a" }, "Name a thread or a project."],
    ["files", { thread: thread.id, project: project.id, query: "a" }, "Name a thread or a project."],
    ["files", { thread: "x", query: "a" }, "The thread must be an id."],
    ["files", { thread: thread.id }, "The query must be a text."],
    ["files", { thread: thread.id, query: "a".repeat(4097) }, "The query is longer than 4096 characters."],
    ["files", { thread: thread.id, query: "a", more: 1 }, "Unknown argument: more"],
    ["files", { thread: "999", query: "a" }, "No such thread."],
    ["commands", {}, "Name a thread or a project."],
    ["commands", { project: "999" }, "No such project."],
  ];
  for (const [method, args, error] of refusals) {
    expect(await request(host, method, args)).toEqual({ type: "error", id: 1, error });
  }
});
