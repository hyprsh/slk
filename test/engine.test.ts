// The engine, its projects and its threads, through a client (web/sync.ts) on the host's WebSocket. Like the other
// tests of the host these run from source and against both executables.
import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dependencies } from "../package.json";
import type { Thread } from "../host/contract.ts";
import { queueOf, type TranscriptView } from "../web/sync.ts";
import { docs, held, partial, refused, scripted, start, transcript } from "./engine.ts";
import { startHost, until, when } from "./host.ts";
import type { Reply } from "./provider.ts";

const engineVersion = dependencies["@earendil-works/pi-durable"];
const notStopped = "This thread has no stopped or failed reply to resume.";
const fixtures = join(import.meta.dir, "fixtures");
const mode = (path: string) => statSync(path).mode & 0o777;

/** What the database file says of the version that wrote it, and how many conversations it holds. */
function inspect(file: string) {
  const database = new DatabaseSync(file);
  try {
    const { version } = database.prepare("SELECT version FROM slk_engine").get() as { version: string };
    const { count } = database.prepare("SELECT count(*) AS count FROM conversations").get() as { count: number };
    return { version, conversations: count };
  } finally {
    database.close();
  }
}

/**
 * Has the database say that `version` wrote it. With `crashed`, the files are left as a host leaves them that is
 * killed after that change: the change is in the -wal file, and not yet in the database file.
 */
function doctor(file: string, version: string, { crashed = false } = {}) {
  const database = new DatabaseSync(file);
  database.prepare("UPDATE slk_engine SET version = ?").run(version);
  if (crashed) {
    copyFileSync(file, `${file}.crashed`);
    copyFileSync(`${file}-wal`, `${file}-wal.crashed`);
  }
  // Closing moves the change into the database file and removes the -wal file.
  database.close();
  if (crashed) {
    renameSync(`${file}.crashed`, file);
    renameSync(`${file}-wal.crashed`, `${file}-wal`);
  }
}

test("keeps all in slk.db of the data folder, for the owner alone, and closes it at the end", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  await host.ask(thread, "Hello", "Hi.");
  // While it runs, SQLite keeps two files beside the database. The folder of the commands that run is empty. The
  // lock and the link are the host's.
  expect(readdirSync(host.home).sort()).toEqual([
    "link",
    "lock",
    "running",
    "slk.db",
    "slk.db-shm",
    "slk.db-wal",
    "token",
  ]);
  for (const name of readdirSync(host.home)) {
    expect(mode(join(host.home, name))).toBe(name === "running" ? 0o700 : 0o600);
  }
  expect(readdirSync(join(host.home, "running"))).toEqual([]);
  expect(inspect(host.database).version).toBe(engineVersion);

  expect(await host.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
  // Closed: everything is in the one file.
  expect(readdirSync(host.home).sort()).toEqual(["link", "lock", "running", "slk.db", "token"]);
  // Nothing is written outside the data folder. The home of the host is the folder above it, and the project's folder
  // is the test's. Library is the cache of the Bun that runs the host from source.
  const outside = readdirSync(host.folder, { recursive: true }).filter(
    (name) => !/^(data|Library)(\/|$)/.test(name.toString()),
  );
  expect(outside).toEqual(["One"]);
});

test("after a restart the projects, the threads, their titles and their transcripts are there", async () => {
  await using first = await start();
  const project = await first.project("Fixture");
  const thread = await first.thread(project);
  first.provider.script({ model: "title", chunks: ["A greeting"] });
  await first.ask(thread, "Hello there", "Hi.\n", "How can I help?");
  await first.row(thread, (row) => row.title === "A greeting");
  const other = await first.thread(project);
  await first.sync.updateThread(other.id, { title: "By hand", pinned: true });
  const [projects, threads] = [first.projects(), first.threads()];
  expect(threads.map((row) => row.title)).toEqual(["By hand", "A greeting"]);
  const { view } = await first.watch(thread.id);
  expect(transcript(view)).toEqual(["Hello there", "Hi.\nHow can I help?"]);
  await first.stop({ keep: true });
  // `SLK_WRITE_FIXTURE=1 bun run test:source` keeps this database for the test below, under the version that wrote it.
  if (process.env.SLK_WRITE_FIXTURE) copyFileSync(first.database, join(fixtures, `slk-${engineVersion}.db`));

  await using second = await start({ folder: first.folder });
  expect(second.projects()).toEqual(projects);
  expect(second.threads()).toEqual(threads);
  expect(transcript((await second.watch(thread.id)).view)).toEqual(transcript(view));
  // And the thread goes on where it was.
  await second.ask(thread, "And now?", "Now this.");
  expect(second.conversations()[0]!.map((message) => message.content)).toEqual([
    "Hello there",
    "Hi.\nHow can I help?",
    "And now?",
  ]);
});

// The databases that the test above wrote with earlier versions of pi-durable, and with this one: every upgrade is
// tested against what the version before it stored.
// The fixture itself is only read and copied: the three runs of the suite read it at once, and SQLite would
// leave files beside a database it opened.
for (const name of readdirSync(fixtures).filter((file) => /^slk-.+\.db$/.test(file))) {
  test(`opens the database ${name}, after keeping a copy if another pi-durable version wrote it`, async () => {
    const wrote = /^slk-(.+)\.db$/.exec(name)![1]!;
    // The data folder of a host that ran before, with the database in it.
    const folder = mkdtempSync(join(tmpdir(), "slk-test-"));
    mkdirSync(join(folder, "data"), { mode: 0o700 });
    writeFileSync(join(folder, "data/slk.db"), readFileSync(join(fixtures, name)), { mode: 0o600 });
    expect(inspect(join(folder, "data/slk.db")).version).toBe(wrote);

    await using host = await start({ folder });
    const [project] = host.projects();
    // The folder was on the machine that wrote the fixture.
    expect(project).toMatchObject({ name: "Fixture", folderMissing: true, deleted: false });
    const threads = host.threads();
    expect(threads.map((row) => [row.title, row.pinned, row.state, row.unread, row.lastLine])).toEqual([
      ["By hand", true, "idle", false, ""],
      ["A greeting", false, "idle", true, "How can I help?"],
    ]);
    expect(transcript((await host.watch(threads[1]!.id)).view)).toEqual(["Hello there", "Hi.\nHow can I help?"]);
    expect(inspect(host.database).version).toBe(engineVersion);
    expect(readdirSync(host.home).includes("slk.db.before-upgrade")).toBe(wrote !== engineVersion);
  });
}

test("keeps one copy of the database before another pi-durable version opens it", async () => {
  await using first = await start();
  await first.thread(await first.project());
  await first.stop({ keep: true });
  const copy = `${first.database}.before-upgrade`;
  const again = () => start({ folder: first.folder });

  // The same version: no copy.
  await using same = await again();
  await same.stop({ keep: true });
  expect(readdirSync(first.home).sort()).toEqual(["link", "lock", "running", "slk.db", "token"]);

  doctor(first.database, "0.0.1");
  await using second = await again();
  expect(mode(copy)).toBe(0o600);
  expect(inspect(copy)).toEqual({ version: "0.0.1", conversations: 1 });
  expect(inspect(first.database).version).toBe(engineVersion);
  expect(second.projects().map((project) => project.name)).toEqual(["One"]);
  await second.thread(second.projects()[0]!);
  await second.stop({ keep: true });

  // Opened again by the version that wrote it: the copy stays as it is.
  await using third = await again();
  await third.stop({ keep: true });
  expect(inspect(copy)).toEqual({ version: "0.0.1", conversations: 1 });

  // The next older version replaces the copy. This one was killed: the copy holds what it had not yet moved into
  // the database file, which here is its version.
  doctor(first.database, "0.0.2", { crashed: true });
  expect(readdirSync(first.home)).toContain("slk.db-wal");
  await using fourth = await again();
  expect(inspect(copy)).toEqual({ version: "0.0.2", conversations: 2 });
  expect(fourth.threads()).toHaveLength(2);
  expect(readdirSync(first.home).filter((name) => name.includes("before-upgrade"))).toEqual(["slk.db.before-upgrade"]);
  await fourth.stop({ keep: true });

  // A database of a newer version is not opened, and neither it nor the copy is touched.
  doctor(first.database, "99.0.0");
  const [database, kept] = [readFileSync(first.database), readFileSync(copy)];
  const refused = await start({ folder: first.folder }).then(
    () => "started",
    (error: Error) => error.message,
  );
  expect(refused).toContain(`was written by pi-durable 99.0.0, and this slk has ${engineVersion}`);
  expect(readFileSync(first.database).equals(database)).toBe(true);
  expect(readFileSync(copy).equals(kept)).toBe(true);
});

test("creates projects, and refuses a name or a folder that is in use, missing or not there", async () => {
  await using host = await start();
  const one = await host.project("One");
  const folder = realpathSync(join(host.folder, "One"));
  expect(one).toEqual({
    id: one.id,
    name: "One",
    folder,
    folderMissing: false,
    deleted: false,
    allowed: [],
    allowAll: false,
  });
  mkdirSync(join(host.folder, "Two"));
  const create = (name: string, folder: string) => host.sync.createProject({ name, folder });

  await refused(create("One", join(host.folder, "Two")), "That project name is already in use.");
  await refused(create(" One ", join(host.folder, "Two")), "That project name is already in use.");
  await refused(create("Two", folder), "That folder already belongs to a project.");
  // Folders are compared as real paths: by another spelling and through a link it is the same folder.
  await refused(create("Two", `${folder}/../One/`), "That folder already belongs to a project.");
  symlinkSync(folder, join(host.folder, "link"));
  await refused(create("Two", join(host.folder, "link")), "That folder already belongs to a project.");
  await refused(create("", folder), "Enter a name and working folder.");
  await refused(create("  ", join(host.folder, "Two")), "Enter a name and working folder.");
  await refused(create("Two", ""), "Enter a name and working folder.");
  expect(host.projects()).toEqual([one]);

  // A folder inside another project's folder is another folder.
  mkdirSync(join(folder, "inner"));
  const inner = await create("  Inner ", join(folder, "inner"));
  expect(inner).toMatchObject({ name: "Inner", folder: join(folder, "inner") });
  expect(host.projects().map((project) => project.name)).toEqual(["Inner", "One"]);

  // A folder may be typed from the home folder, which for the host of a test is the folder it runs in.
  await refused(create("Two", "~/One"), "That folder already belongs to a project.");
  await refused(create("Two", "~nobody/Two"), "Start the folder with / or ~/.");
  expect(await create("Two", "~/Two")).toMatchObject({ name: "Two", folder: realpathSync(join(host.folder, "Two")) });
});

test("creates the folder of a new project when there is none, and none for a project it refuses", async () => {
  await using host = await start();
  const create = (name: string, folder: string) => host.sync.createProject({ name, folder });
  const top = realpathSync(host.folder);

  const one = await create("One", "~/Code/one");
  expect(one).toMatchObject({ folder: join(top, "Code/one"), folderMissing: false });
  expect(readdirSync(one.folder)).toEqual([]);
  // Through a link, and by a way that leads back: the folder is stored by its real path, and only that one is made.
  symlinkSync(join(top, "Code"), join(top, "link"));
  expect(await create("Two", `${top}/link/gone/../two`)).toMatchObject({ folder: join(top, "Code/two") });
  expect(readdirSync(join(top, "Code")).sort()).toEqual(["one", "two"]);

  await refused(create("One", join(top, "Code/three")), "That project name is already in use.");
  await refused(create(" ", join(top, "Code/three")), "Enter a name and working folder.");
  await refused(create("Three", "Code/three"), "Start the folder with / or ~/.");
  expect(readdirSync(join(top, "Code")).sort()).toEqual(["one", "two"]);

  // The missing folder of another project is still that project's, and stays missing.
  rmSync(one.folder, { recursive: true });
  await refused(create("Three", join(top, "link/one")), "That folder already belongs to a project.");
  expect(existsSync(one.folder)).toBe(false);
  // Also when its parent has become a link since, or in other letters, which the Mac's disk takes for the same.
  const moved = await create("Moved", join(top, "Old/x"));
  rmSync(join(top, "Old"), { recursive: true });
  mkdirSync(join(top, "New"));
  symlinkSync(join(top, "New"), join(top, "Old"));
  await refused(create("Three", join(top, "Old/x")), "That folder already belongs to a project.");
  expect(existsSync(moved.folder)).toBe(false);
  await refused(create("Three", join(top, "Code/ONE")), "That folder already belongs to a project.");

  // Where no folder can be, the system says why.
  writeFileSync(join(top, "file"), "");
  for (const folder of ["file", "file/three"]) {
    await expect(create("Three", join(top, folder))).rejects.toThrow(/^Couldn’t create the folder: E/);
  }
  expect(host.projects().map((project) => project.name)).toEqual(["Moved", "One", "Two"]);
});

test("renames a project and changes its folder, by the same rules", async () => {
  await using host = await start();
  const [one, two] = [await host.project("One"), await host.project("Two")];
  const update = (id: string, change: { name?: string; folder?: string }) => host.sync.updateProject(id, change);

  await refused(update(two.id, { name: "One" }), "That project name is already in use.");
  await refused(update(two.id, { folder: one.folder }), "That folder already belongs to a project.");
  await refused(update(two.id, { name: " " }), "Enter a name and working folder.");
  await refused(update(two.id, { folder: "" }), "Enter a name and working folder.");
  await refused(update(two.id, { folder: join(host.folder, "nowhere") }), "That folder does not exist.");
  await refused(update("99", { name: "Three" }), "No such project.");
  // Its own name and its own folder are not in use by another.
  expect(await update(two.id, { name: "Two", folder: two.folder })).toEqual(two);

  const before = await host.thread(two);
  mkdirSync(join(host.folder, "Moved"));
  const moved = await update(two.id, { name: "Three", folder: join(host.folder, "Moved") });
  expect(moved).toEqual({ ...two, name: "Three", folder: realpathSync(join(host.folder, "Moved")) });
  expect(host.projects()).toEqual([one, moved]);
  // The new folder is for new threads only.
  const after = await host.thread(moved);
  expect([before.folder, after.folder]).toEqual([two.folder, moved.folder]);
  expect(
    host
      .threads({ project: two.id })
      .map((row) => row.folder)
      .sort(),
  ).toEqual([two.folder, moved.folder].sort());
});

test("deleting a project archives its threads and frees its name and folder, and deletes nothing", async () => {
  await using host = await start();
  const [one, two] = [await host.project("One"), await host.project("Two")];
  const thread = await host.thread(one);
  await host.ask(thread, "Hello", "Hi.");
  const kept = await host.thread(two);

  await host.sync.deleteProject(one.id);
  expect(host.projects()).toEqual([{ ...one, deleted: true }, two]);
  expect(host.threads().map((row) => row.id)).toEqual([kept.id]);
  expect(host.threads({ archived: true })).toMatchObject([{ id: thread.id, project: one.id, archived: true }]);
  // The transcript is still there to read.
  expect(transcript((await host.watch(thread.id)).view)).toEqual(["Hello", "Hi."]);
  // The thread cannot come back without its project.
  await refused(host.sync.updateThread(thread.id, { archived: false }), "This thread's project was deleted.");
  await refused(host.sync.createThread({ project: one.id, model: scripted, effort: "low" }), "No such project.");
  await refused(host.sync.deleteProject(one.id), "No such project.");

  const next = await host.sync.createProject({ name: "One", folder: one.folder });
  expect(next).toEqual({ ...one, id: next.id });
  expect(next.id).not.toBe(one.id);
  expect(host.threads({ project: next.id })).toEqual([]);
});

test("a project whose folder is missing is listed as such, and a prompt in its threads is refused", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  await host.ask(thread, "Hello", "Hi.");
  renameSync(project.folder, `${project.folder} away`);

  expect(await host.projectsNow()).toEqual([{ ...project, folderMissing: true }]);
  await refused(host.sync.send(thread.id, "Are you there?"), `This thread's folder is missing: ${project.folder}`);
  // Nothing is created again, the thread is as it was, and it can be read.
  expect(existsSync(project.folder)).toBe(false);
  expect(host.threads()[0]).toMatchObject({ state: "idle", lastLine: "Hi." });
  expect(transcript((await host.watch(thread.id)).view)).toEqual(["Hello", "Hi."]);
  expect(host.requests()).toHaveLength(1);
  // A new thread of the project is refused the same way.
  const next = await host.thread(project);
  await refused(host.sync.send(next.id, "And you?"), `This thread's folder is missing: ${project.folder}`);

  renameSync(`${project.folder} away`, project.folder);
  expect(await host.projectsNow()).toEqual([project]);
  expect(await host.ask(thread, "Are you there?", "Yes.")).toMatchObject({ lastLine: "Yes." });

  // A folder is missing too when the folder it was in is a file now.
  mkdirSync(join(host.folder, "Outer/Inner"), { recursive: true });
  const inner = await host.sync.createProject({ name: "Inner", folder: join(host.folder, "Outer/Inner") });
  const within = await host.thread(inner);
  rmSync(join(host.folder, "Outer"), { recursive: true });
  writeFileSync(join(host.folder, "Outer"), "");
  expect(await host.projectsNow()).toEqual([{ ...inner, folderMissing: true }, project]);
  await refused(host.sync.send(within.id, "Hello"), `This thread's folder is missing: ${inner.folder}`);
  expect(await host.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
});

test("creates threads in a project and lists them: all, of a project, and the archive", async () => {
  await using host = await start();
  const [one, two] = [await host.project("One"), await host.project("Two")];
  const before = Date.now();
  const first = await host.thread(one);
  expect(first).toEqual({
    id: first.id,
    project: one.id,
    folder: one.folder,
    title: "",
    model: scripted,
    effort: "medium",
    state: "idle",
    waitsFor: [],
    failure: null,
    activity: first.activity,
    lastLine: "",
    unread: false,
    pinned: false,
    archived: false,
    issues: [],
  });
  expect(first.activity).toBeGreaterThanOrEqual(before);
  const second = await host.thread(one);
  const third = await host.thread(two);
  const ids = (rows: Thread[]) => rows.map((row) => row.id);
  const update = (thread: Thread, change: Partial<Thread>) => host.sync.updateThread(thread.id, change);

  // The newest activity first.
  expect(ids(host.threads())).toEqual([third.id, second.id, first.id]);
  expect(ids(host.threads({ project: one.id }))).toEqual([second.id, first.id]);
  expect(host.threads({ archived: true })).toEqual([]);

  // A pinned thread stays at the top of its list.
  expect(await update(first, { pinned: true })).toEqual({ ...first, pinned: true });
  expect(ids(host.threads())).toEqual([first.id, third.id, second.id]);
  expect(await update(first, { pinned: false })).toEqual(first);
  expect(ids(host.threads())).toEqual([third.id, second.id, first.id]);

  // An archived thread is in no list but the archive, until it is restored.
  expect(await update(second, { archived: true })).toEqual({ ...second, archived: true });
  expect(ids(host.threads())).toEqual([third.id, first.id]);
  expect(ids(host.threads({ project: one.id }))).toEqual([first.id]);
  expect(ids(host.threads({ archived: true }))).toEqual([second.id]);
  expect(ids(host.threads({ archived: true, project: two.id }))).toEqual([]);
  expect(await update(second, { archived: false })).toEqual(second);
  expect(ids(host.threads())).toEqual([third.id, second.id, first.id]);

  expect(await update(first, { title: " Renamed " })).toEqual({ ...first, title: "Renamed" });
  await refused(update(first, { title: " " }), "Enter a title.");
  expect(await update(first, { unread: true })).toMatchObject({ unread: true });
  expect(await update(first, { unread: false })).toMatchObject({ unread: false });
  await refused(host.sync.updateThread("99", { pinned: true }), "No such thread.");
  await refused(host.sync.send("99", "Hello"), "No such thread.");
  await refused(host.sync.send(first.id, " "), "Enter a prompt.");
});

test("a thread's row follows its reply: working, then idle and unread with the reply's last line", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const other = await host.thread(host.projects()[0]!);
  // Every text the view shows of the reply while it is streamed.
  const streamed = new Set<string>();
  const watched = await host.watch(thread.id, (view) => streamed.add(partial(view)));
  host.provider.script({ chunks: ["First line.\n", "The last", " line.\n", "\n"], everyMs: 30 });
  const before = Date.now();
  await host.sync.send(thread.id, "Hello");
  // The prompt is stored with the row: it works from the moment the call returns.
  const working = host.threads().find((row) => row.id === thread.id);
  expect(working).toMatchObject({ state: "working", unread: false, lastLine: "", title: "Hello" });
  expect(working!.activity).toBeGreaterThanOrEqual(before);

  const idle = await host.row(thread, (row) => row.state === "idle");
  expect(idle).toMatchObject({ unread: true, lastLine: "The last line." });
  // The reply was shown in parts.
  expect([...streamed].some((text) => text !== "" && text !== "First line.\nThe last line.\n\n")).toBe(true);
  expect(idle.activity).toBeGreaterThanOrEqual(working!.activity);
  expect(transcript(watched.view)).toEqual(["Hello", "First line.\nThe last line.\n\n"]);
  expect(host.threads()).toEqual([idle, other]);

  // Read until the next reply finishes.
  expect(await host.sync.updateThread(thread.id, { unread: false })).toEqual({ ...idle, unread: false });
  expect(await host.ask(thread, "More?", "No more.")).toMatchObject({ unread: true, lastLine: "No more." });
});

test("a thread whose reply fails is failed, and not unread", async () => {
  await using host = await start();
  const project = await host.project();
  // The thread's model is not one of the provider's.
  const thread = await host.thread(project, { provider: "fake", id: "gone" });
  await host.sync.send(thread.id, "Hello");
  const failed = await host.row(thread, (row) => row.state !== "working");
  expect(failed).toMatchObject({ state: "failed", unread: false, lastLine: "", title: "Hello" });
  const { view } = await host.watch(thread.id);
  expect(docs(view)["pi.live"].runFailure).toMatchObject({ reason: "no_model" });
  expect(host.provider.requests).toEqual([]);
});

test("a model writes the title once, after the first reply, from the prompt and the reply", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  host.provider.script({
    model: "title",
    chunks: ['"Greeting', " and offer", ' of help."\n', "Second line"],
    everyMs: 50,
  });
  // The reply does not wait for the title: it is finished while the title is still the prompt.
  const prompt = `Hello there, ${"this is a long prompt ".repeat(10)}`;
  const replied = await host.ask(thread, prompt, "Hi. How can I help?");
  expect(replied).toMatchObject({ state: "idle", unread: true });
  expect(replied.title).toBe(`${prompt.slice(0, 79).trimEnd()}…`);
  const titled = await host.row(thread, (row) => row.title !== replied.title);
  expect(titled).toEqual({ ...replied, title: "Greeting and offer of help" });

  const requests = host.provider.requests.filter((request) => request.model === "title");
  expect(requests.map((request) => request.messages)).toEqual([
    [
      { role: "system", content: expect.stringMatching(/^Write a title of at most six words/) },
      { role: "user", content: `Prompt:\n${prompt.trim()}\n\nReply:\nHi. How can I help?` },
    ],
  ]);

  // Once: the next reply asks for no title, and the model's stays.
  host.provider.script({ model: "title", chunks: ["Another title"] });
  await host.ask(thread, "Thanks", "You are welcome.");
  await host.ask(thread, "Bye", "Bye.");
  expect(host.provider.requests.filter((request) => request.model === "title")).toHaveLength(1);
  expect(host.threads()[0]!.title).toBe(titled.title);
});

test("the title is asked in the language of the prompt, not of the names in the prompt and the reply", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  // Naming the language first keeps a real model in it (#71); the host keeps the title alone.
  host.provider.script({ model: "title", chunks: ["English: Comparing the three tours"] });
  const prompt = "Compare the three options in docs/options.md";
  await host.ask(thread, prompt, "Die Hochkopf-Runde über den Feldberg ist am kürzesten.");
  await host.row(thread, (row) => row.title === "Comparing the three tours");

  const [request] = host.provider.requests.filter((request) => request.model === "title");
  const [system, user] = request!.messages as { content: string }[];
  // The prompt comes first, and the instruction says what decides the language and what does not.
  expect(user!.content.startsWith(`Prompt:\n${prompt}\n\nReply:\n`)).toBe(true);
  expect(system!.content).toContain("in the language the prompt is written in");
  expect(system!.content).toContain("names of places, people, or files, quoted text, and the reply do not decide it");
  expect(system!.content).toContain("that language, a colon, and the title");

  // A title that has a colon of its own keeps it: only a language's name before it is taken away.
  const other = await host.thread(await host.project("Other"));
  host.provider.script({ model: "title", chunks: ["Bun 9: what is new"] });
  await host.ask(other, "What is new in Bun 9?", "A lot.");
  await host.row(other, (row) => row.title === "Bun 9: what is new");
});

test("without a title model, the thread's own model writes the title", async () => {
  await using host = await start({ title: false });
  const thread = await host.thread(await host.project());
  host.provider.script({ chunks: ["Hi."] }, { chunks: ["A greeting"] });
  await host.sync.send(thread.id, "Hello");
  expect(await host.row(thread, (row) => row.title === "A greeting")).toMatchObject({ lastLine: "Hi." });
  expect(host.provider.requests.map((request) => request.model)).toEqual(["scripted", "scripted"]);
});

test("a title set by hand is never overwritten", async () => {
  await using host = await start();
  const project = await host.project();
  const rename = (thread: Thread, title: string) => host.sync.updateThread(thread.id, { title });
  const titles = () => host.provider.requests.filter((request) => request.model === "title");

  // Set before the first prompt: the prompt does not replace it, and no model is asked.
  const early = await host.thread(project);
  await rename(early, "Early");
  expect(await host.ask(early, "Hello", "Hi.")).toMatchObject({ title: "Early" });
  await host.ask(early, "Again", "Hi again.");
  expect(titles()).toHaveLength(0);

  // Set while the model writes the title, which takes it a while: the model's answer is dropped.
  const late = await host.thread(project);
  host.provider.script({ model: "title", chunks: ["Too", " late", ".", ".", "."], everyMs: 50 });
  await host.ask(late, "Hello", "Hi.");
  await until(titles, (requests) => requests.length === 1);
  const answered = () => host.provider.answered.filter((request) => request.model === "title");
  expect(answered()).toHaveLength(0);
  await rename(late, "Late");
  // Until the provider has sent all of the title, and the engine has had the time to take it.
  await until(answered, (titles) => titles.length === 1);
  await Bun.sleep(100);
  expect(
    host
      .threads()
      .map((row) => row.title)
      .sort(),
  ).toEqual(["Early", "Late"]);

  // The same answer is taken when nobody set a title.
  const last = await host.thread(project);
  host.provider.script({ model: "title", chunks: ["Too", " late", ".", ".", "."], everyMs: 50 });
  await host.ask(last, "Hello", "Hi.");
  expect(await host.row(last, (row) => row.title !== "Hello")).toMatchObject({ title: "Too late" });
});

test("a failed title call leaves the first prompt as the title, and the reply as it is", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  // No title is scripted: the provider answers the title's request with an error.
  const replied = await host.ask(thread, "  Hello\n  there ", "Hi.");
  expect(replied).toMatchObject({ title: "Hello there", state: "idle", unread: true, lastLine: "Hi." });
  await until(
    () => host.provider.requests,
    (requests) => requests.some((request) => request.model === "title"),
  );
  // The next reply does not ask again.
  expect(await host.ask(thread, "More", "No.")).toMatchObject({ title: "Hello there", lastLine: "No." });
  expect(host.provider.requests.filter((request) => request.model === "title")).toHaveLength(1);
  expect(await host.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });
});

test("AGENTS.md of the data folder and of the project are the system prompt, read for every request", async () => {
  await using host = await start();
  const project = await host.project();
  const thread = await host.thread(project);
  const system = () =>
    host
      .requests()
      .at(-1)!
      .messages.filter((message) => message.role === "system");

  // Without the files the system prompt is slk's own: its lines on style, then the list of skills.
  await host.ask(thread, "One", "1");
  const own = system()[0]!;
  const [style, skills] = String(own.content).split("\n\n");
  expect(style).toStartWith("slk shows your replies as Markdown.");
  expect(skills).toStartWith("Skills are instructions");
  expect(host.requests()[0]!.messages).toEqual([own, { role: "user", content: "One" }]);

  // A thread keeps the sections where the model has them and adds new ones at the end (pi-durable): the files.
  writeFileSync(join(host.home, "AGENTS.md"), "Rules of the home.\n");
  writeFileSync(join(project.folder, "AGENTS.md"), "Rules of the project.\n");
  await host.ask(thread, "Two", "2");
  expect(host.requests()[1]!.messages).toEqual([
    { role: "system", content: `${String(own.content)}\n\nRules of the home.\n\n\nRules of the project.\n` },
    { role: "user", content: "One" },
    { role: "assistant", content: "1" },
    { role: "user", content: "Two" },
  ]);
  // A new thread has them in their order: the files between slk's lines and the skills, so that what they say comes
  // after slk's lines.
  const next = await host.thread(project);
  await host.ask(next, "Next", "N");
  expect(system()).toEqual([
    { role: "system", content: `${style}\n\nRules of the home.\n\n\nRules of the project.\n\n\n${skills}` },
  ]);

  // An edit applies to the next prompt, and so does a file that is gone.
  writeFileSync(join(project.folder, "AGENTS.md"), "New rules of the project.");
  await host.ask(next, "Three", "3");
  expect(system()).toEqual([
    { role: "system", content: `${style}\n\nRules of the home.\n\n\nNew rules of the project.\n\n${skills}` },
  ]);
  rmSync(join(host.home, "AGENTS.md"));
  await host.ask(next, "Four", "4");
  expect(system()).toEqual([{ role: "system", content: `${style}\n\nNew rules of the project.\n\n${skills}` }]);

  // A thread of another project gets its own project's file.
  const other = await host.thread(await host.project("Two"));
  await host.ask(other, "Five", "5");
  expect(host.requests().at(-1)!.messages).toEqual([own, { role: "user", content: "Five" }]);
  // The titles are asked for without the files.
  const titles = host.provider.requests.filter((request) => request.model === "title");
  expect(titles.length).toBeGreaterThan(0);
  expect(JSON.stringify(titles)).not.toContain("ules of the");
});

test("two threads stream at the same time, and each finishes with its own text", async () => {
  await using host = await start();
  const project = await host.project();
  const threads = [await host.thread(project), await host.thread(project)];
  // Whether both were part of the way at once, looked for at every change of either.
  let together = false;
  const look = () => {
    together ||= watched.length === 2 && watched.every((watch) => partial(watch.view).length > 0);
  };
  const watched = [await host.watch(threads[0]!.id, look)];
  watched.push(await host.watch(threads[1]!.id, look));
  const reply = (name: string): Reply => ({
    chunks: Array.from({ length: 25 }, (_, i) => `${name}${i} `),
    everyMs: 20,
  });
  host.provider.script(reply("a"), reply("b"));
  await host.sync.send(threads[0]!.id, "Say a");
  // The first request gets the first reply.
  await until(host.requests, (requests) => requests.length === 1);
  await host.sync.send(threads[1]!.id, "Say b");

  expect(host.threads().map((row) => row.state)).toEqual(["working", "working"]);

  const a = await host.row(threads[0]!, (row) => row.state === "idle");
  const b = await host.row(threads[1]!, (row) => row.state === "idle");
  expect([a.lastLine, b.lastLine]).toEqual([reply("a").chunks.join("").trim(), reply("b").chunks.join("").trim()]);
  expect(transcript(watched[0]!.view)).toEqual(["Say a", reply("a").chunks.join("")]);
  expect(transcript(watched[1]!.view)).toEqual(["Say b", reply("b").chunks.join("")]);
  expect(together).toBe(true);
});

test("a prompt sent while a reply streams is queued, and answered next", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  // What the transcript holds whenever the second prompt is in the queue.
  const queued = new Set<string>();
  const watched = await host.watch(thread.id, (view) => {
    const [item] = docs(view)["pi.inbox"].items;
    if (item?.mode === "followUp" && item.content === "Second") queued.add(transcript(view).join("|"));
  });
  host.provider.script({ chunks: ["One", ".", ".", ".", "."], everyMs: 30 }, { chunks: ["", "Two."], everyMs: 300 });
  // The thread works from the moment the first call returns, so the second prompt finds it busy.
  await host.sync.send(thread.id, "First");
  await host.sync.send(thread.id, "Second");

  // After the first reply the row is unread and shows it, and the thread works on: the second prompt is next.
  const between = await host.row(thread, (row) => row.lastLine !== "");
  expect(between).toMatchObject({ state: "working", unread: true, lastLine: "One...." });
  const row = await host.row(thread, (row) => row.state === "idle");
  expect(row).toMatchObject({ unread: true, lastLine: "Two.", title: "First" });
  // It was queued while the first reply was written, and only then came into the transcript.
  expect([...queued]).toEqual(["First"]);
  await until(
    () => transcript(watched.view),
    (texts) => texts.length === 4,
  );
  expect(transcript(watched.view)).toEqual(["First", "One....", "Second", "Two."]);
  expect(host.conversations()[1]!.map((message) => message.content)).toEqual(["First", "One....", "Second"]);
});

const thinking = { provider: "fake", id: "thinking" };
/** A reply that is held open after its first chunk, until `release`. */
/** What the provider was asked for the threads, oldest first: the model, and the effort when the model takes one. */
const asked = (host: { provider: { requests: object[] } }) =>
  (host.provider.requests as { model: string; reasoning_effort?: string }[])
    .filter((request) => request.model !== "title")
    .map((request) => (request.reasoning_effort ? `${request.model} ${request.reasoning_effort}` : request.model));

test("tells a client the models of its providers, with the efforts of each and whether it takes pictures", async () => {
  await using host = await start();
  expect(host.sync.models.get()).toEqual([
    { ...scripted, name: "scripted", efforts: ["off"], images: true },
    { provider: "fake", id: "title", name: "title", efforts: ["off"], images: false },
    { ...thinking, name: "thinking", efforts: ["off", "minimal", "low", "medium", "high"], images: true },
  ]);
});

test("without the tests' provider, the models are those of the providers that have a key", async () => {
  await using host = await startHost({ env: { ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "a key" } });
  const sync = host.client();
  await when(sync.status, (status) => status === "connected");
  const models = sync.models.get();
  expect(models.length).toBeGreaterThan(10);
  expect(new Set(models.map((model) => model.provider))).toEqual(new Set(["openai"]));
  expect(models.find((model) => model.id === "gpt-4o")).toEqual({
    provider: "openai",
    id: "gpt-4o",
    name: "GPT-4o",
    efforts: ["off"],
    images: true,
  });
  // A model that takes an effort has more than one, least first.
  expect(models.find((model) => model.id === "gpt-5")!.efforts).toEqual(["minimal", "low", "medium", "high"]);
});

test("a thread's model and effort are changed for its next prompt, and kept", async () => {
  await using first = await start();
  const thread = await first.thread(await first.project());
  await first.ask(thread, "One", "First.");
  expect(asked(first)).toEqual(["scripted"]);

  const changed = await first.sync.updateThread(thread.id, { model: thinking, effort: "high" });
  expect(changed).toMatchObject({ model: thinking, effort: "high" });
  expect(first.threads()[0]).toEqual(changed);
  first.provider.script({ model: "thinking", chunks: ["Second."] });
  await first.sync.send(thread.id, "Two");
  await first.row(thread, (row) => row.state === "idle");
  expect(asked(first)).toEqual(["scripted", "thinking high"]);
  // The effort alone.
  expect(await first.sync.updateThread(thread.id, { effort: "low" })).toMatchObject({ model: thinking, effort: "low" });

  // What the host does not have is refused, and changes nothing.
  const update = first.sync.updateThread;
  await refused(update(thread.id, { model: { provider: "fake", id: "gone" } }), "No such model.");
  await refused(update(thread.id, { effort: "max" }), "That model does not have this effort.");
  await refused(update(thread.id, { model: scripted }), "That model does not have this effort.");
  await refused(update(thread.id, { model: scripted, effort: "off", title: " " }), "Enter a title.");
  expect(first.threads()[0]).toMatchObject({ model: thinking, effort: "low" });

  // A reply that is being written is finished by the model it began with, and the next one is asked of the new one.
  const open = held("Third", ".");
  first.provider.script({ model: "thinking", ...open.reply }, { chunks: ["Fourth."] });
  await first.sync.send(thread.id, "Three");
  await first.sync.send(thread.id, "Four");
  await until(
    () => asked(first),
    (requests) => requests.length === 3,
  );
  expect(await update(thread.id, { model: scripted, effort: "off" })).toMatchObject({ state: "working" });
  open.release();
  await first.row(thread, (row) => row.lastLine === "Fourth." && row.state === "idle");
  expect(asked(first)).toEqual(["scripted", "thinking high", "thinking low", "scripted"]);
  expect(await first.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });

  // After a restart the row and the conversation still have it.
  await using second = await start({ folder: first.folder });
  expect(second.threads()[0]).toMatchObject({ model: scripted, effort: "off" });
  await second.sync.updateThread(thread.id, { model: thinking, effort: "minimal" });
  second.provider.script({ model: "thinking", chunks: ["Fifth."] });
  await second.sync.send(thread.id, "Five");
  await second.row(thread, (row) => row.state === "idle");
  expect(asked(second)).toEqual(["thinking minimal"]);
});

test("a queued follow-up is edited and removed on the host, and every client sees the queue", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const elsewhere = await host.thread(host.projects()[0]!);
  const watched = await host.watch(thread.id);
  const queue = () => queueOf(watched.view);
  const open = held("One", ".");
  host.provider.script(open.reply);
  await host.sync.send(thread.id, "First");
  expect(queue()).toEqual([]);
  for (const prompt of ["Second", "Third", "Fourth"]) await host.sync.send(thread.id, prompt);
  await until(queue, (items) => items.length === 3);
  const [second, third, fourth] = queue();
  expect(queue()).toEqual([
    { id: second!.id, text: "Second", sent: false },
    { id: third!.id, text: "Third", sent: false },
    { id: fourth!.id, text: "Fourth", sent: false },
  ]);
  // The queue is the same list until it changes.
  expect(queue()).toBe(queue());

  // Another client sees the same queue, and each sees what the other does to it.
  const other = host.client();
  await when(other.status, (status) => status === "connected");
  const theirs = other.open(thread.id);
  await when(theirs, (copy) => copy.view !== undefined);
  expect(queueOf(theirs.get().view)).toEqual(queue());
  await other.editFollowUp(thread.id, third!.id, "Third, but shorter");
  await until(queue, (items) => items[1]?.text === "Third, but shorter");
  await host.sync.removeFollowUp(thread.id, second!.id);
  await when(theirs, (copy) => queueOf(copy.view).length === 2);
  expect(queueOf(theirs.get().view)).toEqual([
    { id: third!.id, text: "Third, but shorter", sent: false },
    { id: fourth!.id, text: "Fourth", sent: false },
  ]);

  // What is not in this thread's queue is refused: one that was removed, the prompt that is answered, one of another
  // thread, and a blank text.
  const gone = "This follow-up is no longer queued.";
  await refused(host.sync.editFollowUp(thread.id, second!.id, "Again"), gone);
  await refused(host.sync.removeFollowUp(thread.id, second!.id), gone);
  await refused(host.sync.removeFollowUp(thread.id, second!.id - 1), gone);
  await refused(host.sync.editFollowUp(elsewhere.id, third!.id, "Mine"), gone);
  await refused(host.sync.removeFollowUp(elsewhere.id, third!.id), gone);
  await refused(host.sync.editFollowUp(thread.id, third!.id, " \n"), "Enter a prompt.");
  await refused(host.sync.editFollowUp("99", third!.id, "Mine"), "No such thread.");
  await refused(host.sync.removeFollowUp("99", third!.id), "No such thread.");

  // Each follow-up is answered on its own, in order, with the text it has now. The removed one never is.
  host.provider.script({ chunks: ["Three."] }, { chunks: ["Four."] });
  open.release();
  await host.row(thread, (row) => row.state === "idle" && row.lastLine === "Four.");
  await until(
    () => transcript(watched.view),
    (texts) => texts.length === 6,
  );
  expect(transcript(watched.view)).toEqual(["First", "One.", "Third, but shorter", "Three.", "Fourth", "Four."]);
  expect(queue()).toEqual([]);
  expect(host.requests().map((request) => request.messages.at(-1)!.content)).toEqual([
    "First",
    "Third, but shorter",
    "Fourth",
  ]);
});

test("the queued follow-ups are handed to the work under way together, and answered in one reply", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await host.watch(thread.id);
  const queue = () => queueOf(watched.view);
  await refused(host.sync.sendFollowUps(thread.id), "This thread is not working.");
  await refused(host.sync.sendFollowUps("99"), "No such thread.");
  const open = held("One", ".");
  host.provider.script(open.reply, { chunks: ["Both."] });
  await host.sync.send(thread.id, "First");
  await host.sync.send(thread.id, "Second");
  await host.sync.send(thread.id, "Third");
  await until(queue, (items) => items.length === 2);
  await host.sync.sendFollowUps(thread.id);
  await until(queue, (items) => items.every((item) => item.sent));
  expect(queue().map((item) => item.text)).toEqual(["Second", "Third"]);
  // Two that are queued after that are follow-ups again.
  await host.sync.send(thread.id, "Fourth");
  await host.sync.send(thread.id, "Fifth");
  await until(queue, (items) => items.length === 4);
  expect(queue().map((item) => item.sent)).toEqual([true, true, false, false]);

  // No tool is called, so the work takes them in where the reply ends, and with them the follow-up whose turn it is
  // then. They are answered in one reply, and the last one after it.
  host.provider.script({ chunks: ["Five."] });
  open.release();
  await host.row(thread, (row) => row.lastLine === "Five." && row.state === "idle");
  expect(host.conversations().map((messages) => messages.map((message) => message.content))).toEqual([
    ["First"],
    ["First", "One.", "Second", "Third", "Fourth"],
    ["First", "One.", "Second", "Third", "Fourth", "Both.", "Fifth"],
  ]);
  expect(queue()).toEqual([]);
});

test("stop ends the reply and keeps what there is of it, and the follow-ups stay queued", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await host.watch(thread.id);
  const open = held("The first half", " and the second.");
  host.provider.script(open.reply);
  await host.sync.send(thread.id, "First");
  await host.sync.send(thread.id, "Second");
  await until(
    () => partial(watched.view),
    (text) => text === "The first half",
  );
  // A follow-up that was handed to the work, and one that was not.
  await host.sync.sendFollowUps(thread.id);
  await host.sync.send(thread.id, "Third");
  await until(
    () => queueOf(watched.view),
    (items) => items.length === 2,
  );
  expect(queueOf(watched.view).map((item) => item.sent)).toEqual([true, false]);
  await host.sync.stopThread(thread.id);
  // The row says so by the time the call returns.
  expect(host.threads()[0]).toMatchObject({ state: "stopped", unread: false, lastLine: "" });
  await until(
    () => transcript(watched.view),
    (texts) => texts.length === 2,
  );
  expect(transcript(watched.view)).toEqual(["First", "The first half"]);
  expect(docs(watched.view)["pi.live"].runFailure).toMatchObject({ reason: "aborted" });
  // Both wait their turn again: nothing is under way that could take one in.
  await until(
    () => queueOf(watched.view),
    (items) => items.every((item) => !item.sent),
  );
  expect(queueOf(watched.view).map((item) => item.text)).toEqual(["Second", "Third"]);
  open.release();

  // Stopping a thread that does not work changes nothing.
  await host.sync.stopThread(thread.id);
  expect(host.threads()[0]).toMatchObject({ state: "stopped" });
  await refused(host.sync.stopThread("99"), "No such thread.");

  // The next prompt goes behind what was queued, which is answered first, one at a time.
  host.provider.script({ chunks: ["Two."] }, { chunks: ["Three."] }, { chunks: ["Four."] });
  await host.sync.send(thread.id, "Fourth");
  await host.row(thread, (row) => row.state === "idle" && row.lastLine === "Four.");
  await until(
    () => transcript(watched.view),
    (texts) => texts.length === 8,
  );
  expect(transcript(watched.view)).toEqual([
    "First",
    "The first half",
    "Second",
    "Two.",
    "Third",
    "Three.",
    "Fourth",
    "Four.",
  ]);
});

/** The entries `slk.stopped` of a view: when each stop was. */
const stops = (view: TranscriptView) =>
  view.items.flatMap((item) =>
    item.kind === "entry" && item.entry.kind === "slk.stopped" ? [(item.entry.data as { at: number }).at] : [],
  );

test("a stopped reply keeps when it was stopped, and a stop of a thread that does not work keeps nothing", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await host.watch(thread.id);
  const open = held("The first half");
  host.provider.script(open.reply);
  await host.sync.send(thread.id, "First");
  await until(
    () => partial(watched.view),
    (text) => text === "The first half",
  );
  const before = Date.now();
  await host.sync.stopThread(thread.id);
  const after = Date.now();
  open.release();
  await until(
    () => stops(watched.view),
    (at) => at.length === 1,
  );
  const [at] = stops(watched.view);
  expect(at).toBeGreaterThanOrEqual(before);
  expect(at).toBeLessThanOrEqual(after);
  // After what there is of the reply.
  const kinds = watched.view.items.flatMap((item) => (item.kind === "entry" ? [item.entry.kind] : []));
  expect(kinds.slice(-2)).toEqual(["pi.assistant", "slk.stopped"]);

  // Stopped again, or idle, nothing more is kept.
  await host.sync.stopThread(thread.id);
  await host.ask(thread, "Second", "Two.");
  await host.sync.stopThread(thread.id);
  await Bun.sleep(100);
  expect(stops(watched.view)).toEqual([at!]);
});

test("resume goes on with a stopped reply without a prompt, and the follow-ups wait until it has ended", async () => {
  await using host = await start();
  const thread = await host.thread(await host.project());
  const watched = await host.watch(thread.id);
  // Nothing to resume: a thread that never ran, and one that works.
  await refused(host.sync.resumeThread(thread.id), notStopped);
  await refused(host.sync.resumeThread("99"), "No such thread.");
  const open = held("The first half", " and the second.");
  host.provider.script(open.reply);
  await host.sync.send(thread.id, "First");
  await host.sync.send(thread.id, "Second");
  await host.sync.send(thread.id, "Third");
  await until(
    () => partial(watched.view),
    (text) => text === "The first half",
  );
  await refused(host.sync.resumeThread(thread.id), notStopped);
  await host.sync.stopThread(thread.id);
  open.release();
  expect(queueOf(watched.view).map((item) => item.text)).toEqual(["Second", "Third"]);

  // The reply is asked for again, and the follow-ups are answered after it, in order and one at a time.
  const again = held("The whole", " answer.");
  host.provider.script(again.reply, { chunks: ["Two."] }, { chunks: ["Three."] });
  await host.sync.resumeThread(thread.id);
  expect(host.threads()[0]).toMatchObject({ state: "working" });
  // Once: it works now.
  await refused(host.sync.resumeThread(thread.id), notStopped);
  await until(
    () => partial(watched.view),
    (text) => text === "The whole",
  );
  // The follow-ups still wait, as they were.
  expect(queueOf(watched.view).map((item) => [item.text, item.sent])).toEqual([
    ["Second", false],
    ["Third", false],
  ]);
  again.release();
  await host.row(thread, (row) => row.state === "idle" && row.lastLine === "Three.");
  // What was written before the stop is not sent: the model answers the prompt anew.
  expect(host.conversations().map((messages) => messages.map((message) => message.content))).toEqual([
    ["First"],
    ["First"],
    ["First", "The whole answer.", "Second"],
    ["First", "The whole answer.", "Second", "Two.", "Third"],
  ]);
  await until(
    () => transcript(watched.view),
    (texts) => texts.length === 7,
  );
  expect(transcript(watched.view)).toEqual([
    "First",
    "The first half",
    "The whole answer.",
    "Second",
    "Two.",
    "Third",
    "Three.",
  ]);
  expect(host.threads()[0]).toMatchObject({ unread: true, lastLine: "Three." });
  // The reply keeps when it was resumed, before what was written after.
  const kinds = watched.view.items.flatMap((item) =>
    item.kind === "entry" && item.entry.kind !== "pi.system" ? [item.entry.kind] : [],
  );
  expect(kinds.slice(0, 5)).toEqual(["pi.user", "pi.assistant", "slk.stopped", "slk.resumed", "pi.assistant"]);
  // An answered reply has nothing to resume.
  await refused(host.sync.resumeThread(thread.id), notStopped);
});

test("a reply that a stop cut off is asked for again at the next start", async () => {
  await using first = await start();
  const thread = await first.thread(await first.project());
  const watched = await first.watch(thread.id);
  first.provider.script({ chunks: Array.from({ length: 200 }, () => "slow "), everyMs: 20 });
  await first.sync.send(thread.id, "Hello");
  await until(
    () => partial(watched.view),
    (streamed) => streamed.length > 0,
  );
  expect(await first.stop({ keep: true })).toMatchObject({ stderr: "", exitCode: 0 });

  // The host asks again as it starts, so the reply is there before it.
  await using second = await start({ folder: first.folder, replies: [{ chunks: ["Hi, at last."] }] });
  const row = await second.row(thread, (row) => row.state === "idle");
  expect(row).toMatchObject({ unread: true, lastLine: "Hi, at last.", title: "Hello" });
  expect(second.conversations()).toEqual([[{ role: "user", content: "Hello" }]]);
});
