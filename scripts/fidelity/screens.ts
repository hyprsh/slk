// The screens of `bun run fidelity` (scripts/fidelity.ts): each screen's sizes, how its host is seeded through the
// scripted fake provider, and how its page is brought to the target state.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { Project } from "../../host/contract.ts";
import { desktop, duoClosed, duoOpen, inPage, phone } from "../../test/chrome.ts";
import { start } from "../../test/engine.ts";
import { newFolder, until } from "../../test/host.ts";
import { png } from "../../test/png.ts";
import type { Reply } from "../../test/provider.ts";

export { newFolder, start };

/** The sizes of the tests in Chrome: the desktop, the iPhone, and the foldable iPhone (the Duo) closed and open. */
export const sizes = { desktop, iphone: phone, "duo-closed": duoClosed, "duo-open": duoOpen };
type Size = keyof typeof sizes;
type Engine = Awaited<ReturnType<typeof start>>;
/** The build's side of a shot: its host, and its page, signed in by `open`. */
type Shot = { page: Page; engine: Engine; size: Size; open(path: string): Promise<void> };
type Screen = {
  name: string;
  sizes: Size[];
  /** The host's environment, given its folder before it starts. */
  env?: (folder: string) => Record<string, string>;
  build(shot: Shot): Promise<void>;
};

// --- Helpers ---------------------------------------------------------------------------------------------------------

const field = (page: Page) => page.getByRole("textbox", { name: "Message" });
const blur = (page: Page) => page.evaluate("document.activeElement?.blur()");
/** Scrolls what scrolls `element` so that the element's top is `y` px below the window's top. */
const alignTop = (element: Locator, y: number) =>
  inPage(
    element,
    `let scroller = element.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    scroller.scrollTop += element.getBoundingClientRect().top - ${y};`,
  );
/** The build's thread scrolled to its top. */
const toTop = (page: Page) => inPage(page.locator("[data-view]"), "element.scrollTop = 0");

const call = (name: string, args: Record<string, unknown>, text = ""): Reply => ({
  chunks: text === "" ? [] : [text],
  tool: { name, args },
});
const ask = (args: Record<string, unknown>, text = "") => call("ask_user", args, text);

/** A `bun` first on the host's PATH, for the commands of the examples: a test run and the cover exporter. */
function fakeBun(folder: string) {
  mkdirSync(join(folder, "bin"));
  writeFileSync(
    join(folder, "bin/bun"),
    `#!/bin/sh
case "$2" in
  covers) echo "Created 3 covers in public/covers/small/" ;;
  *) echo "✓ 00:00   ✓ 05:00   ✓ 10:59"; echo "✓ 11:00   ✓ 16:59   ✓ 17:00" ;;
esac
`,
  );
  chmodSync(join(folder, "bin/bun"), 0o755);
  return { PATH: `${join(folder, "bin")}:${process.env.PATH}` };
}

/** Sample project "Ridgeline" with files, commands, and a skill for completion shots. */
async function ridgeline(engine: Engine, options = {}) {
  mkdirSync(join(engine.home, "commands"), { recursive: true });
  writeFileSync(join(engine.home, "commands/test.md"), "---\ndescription: Check the journal layout\n---\nTest it.\n");
  writeFileSync(join(engine.home, "commands/summarize.md"), "---\ndescription: Summarize a conversation\n---\nSum.\n");
  mkdirSync(join(engine.folder, ".agents/skills/review"), { recursive: true });
  writeFileSync(
    join(engine.folder, ".agents/skills/review/SKILL.md"),
    "---\nname: review\ndescription: Review the current changes\n---\nReview.\n",
  );
  const project = await engine.project("Ridgeline", options);
  mkdirSync(join(project.folder, "src"));
  writeFileSync(join(project.folder, "package.json"), '{ "name": "ridgeline" }\n');
  writeFileSync(join(project.folder, "index.html"), "<main>\n  <h1>Ridgeline</h1>\n</main>\n");
  writeFileSync(join(project.folder, "journal.css"), ".hero {\n  aspect-ratio: 9 / 5;\n}\n");
  writeFileSync(join(project.folder, "entries.json"), "[]\n");
  writeFileSync(join(project.folder, "src/scene.ts"), scene);
  for (const file of ["sunset.webp", "morning.webp", "daylight.webp"])
    writeFileSync(join(project.folder, file), "RIFF\0\0\0\0WEBPVP8 ");
  return project;
}

const merge = [
  { title: "Keep both", description: "Show them as two trails." },
  { title: "Merge", description: "Keep the longer track." },
];
const where = {
  question: "Where should the map open?",
  options: [
    { title: "Full-screen sheet", description: "Covers the page. Back returns to the same spot." },
    { title: "Below the image", description: "Expands in place and pushes the story down." },
  ],
};

/**
 * Sample workspace: three projects, threads across inbox states (waiting, unread, read, archived), and the open
 * thread "Trail map preview", whose prompts name a thread, a file and a picture, and whose last asks `where` with
 * `question`. Returns the open thread's id.
 */
async function world(engine: Engine, { question = false } = {}) {
  const projects: Record<string, Project> = { Ridgeline: await ridgeline(engine) };
  for (const name of ["slk", "Atlas"]) projects[name] = await engine.project(name);
  const ids: Record<string, string> = {};
  const rows = [
    ["Atlas", "API rate limits", "Rate limits and retry actions", "archived"],
    ["Atlas", "Simplify sign-in", "The email sign-in flow is ready", "read"],
    ["slk", "Keyboard shortcuts", "Added shortcuts for navigation", "read"],
    ["slk", "Restore session drafts", "Where should I save unsent drafts?", "waiting"],
    ["slk", "Refine command menu", "Recent sessions now appear first", "unread"],
    ["Ridgeline", "Import GPX files", "Two tracks share a name. Merge them?", "waiting"],
    ["Ridgeline", "Trail map interactions", "Keep the map still while scrolling", "unread"],
    ["Ridgeline", "Journal landing page", "Updated the journal preview", "read"],
  ] as const;
  for (const [project, title, line, kind] of rows) {
    const thread = await engine.thread(projects[project]!);
    engine.provider.script(kind === "waiting" ? ask({ question: line, options: merge }) : { chunks: [line] });
    await engine.sync.send(thread.id, title);
    await engine.row(thread, (row) =>
      kind === "waiting" ? row.state === "waiting" : row.state === "idle" && row.unread,
    );
    // Threads are listed by when they changed: one after the other.
    await Bun.sleep(30);
    await engine.sync.updateThread(thread.id, {
      title,
      ...((kind === "read" || kind === "archived") && { unread: false }),
      ...(kind === "archived" && { archived: true }),
    });
    ids[title] = thread.id;
  }
  const current = await engine.thread(projects.Ridgeline!);
  await engine.ask(
    current,
    `/summarize the plan in @thread:${ids["Trail map interactions"]}`,
    "Readers should be able to scroll past the map without zooming it. A tap should open the interactive map with keyboard controls.",
  );
  await engine.ask(
    current,
    "Use @morning.webp with an “Open map” button.",
    "I set morning.webp as the preview and exported smaller covers for phones.",
  );
  const review = "/review the map embed in @index.html.";
  const answer =
    "The embedded map in index.html still captures scroll gestures. I’d load the map only when someone opens it.";
  if (question) {
    engine.provider.script(ask(where, answer));
    await engine.sync.send(current.id, review);
    await engine.row(current, (row) => row.state === "waiting");
  } else await engine.ask(current, review, answer);
  await engine.sync.updateThread(current.id, { title: "Trail map preview", unread: false });
  return current.id;
}

/** Sample TypeScript file for diff and thread shots. */
const scene = `const scenes = ["morning", "daylight", "sunset"] as const;

export type Scene = (typeof scenes)[number];

/** The scene of the hero for an hour of the day. */
export function sceneAt(hour: number) {
  return "sunset";
}
`;
const sceneEdit = {
  path: "src/scene.ts",
  edits: [
    {
      oldText: '  return "sunset";',
      newText:
        '  if (hour >= 5 && hour < 11) return "morning";\n  if (hour >= 11 && hour < 17) return "daylight";\n  return "sunset";',
    },
  ],
};
const mountains = "Can the mountains change with the time of day?";

/** Thread with a first prompt doing reads/edits and a second running tests and returning code. */
async function focus(engine: Engine) {
  const project = await ridgeline(engine, { allowAll: true });
  const thread = await engine.thread(project);
  const run = async (prompt: string, ...replies: Reply[]) => {
    engine.provider.script(...replies);
    await engine.sync.send(thread.id, prompt);
    await engine.row(thread, (row) => row.state === "idle");
  };
  await run(
    "Build a landing page for Ridgeline.",
    ...["package.json", "index.html", "journal.css", "entries.json"].map((path) => call("read", { path })),
    call("write", {
      path: "sunset.svg",
      content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1800 1000" />\n',
    }),
    call("edit", {
      path: "index.html",
      edits: [{ oldText: "  <h1>Ridgeline</h1>", newText: '  <h1>Ridgeline</h1>\n  <section class="hero"></section>' }],
    }),
    { chunks: ["I put the journal entries just below the landscape. Open the preview to read the first three notes."] },
  );
  await run(
    mountains,
    call("edit", sceneEdit),
    call("write", { path: "src/scene.test.ts", content: 'import { sceneAt } from "./scene.ts";\n' }),
    ...Array.from({ length: 6 }, () => call("bash", { command: "bun test scene.test.ts" })),
    {
      chunks: [
        '## Choosing a scene\n\nI kept the ridgelines fixed and changed only the light. The page checks the hour every minute, so the sky updates without a reload.\n\n```ts scene.ts\nexport function sceneAt(hour: number) {\n  if (hour >= 5 && hour < 11) return "morning";\n  if (hour >= 11 && hour < 17) return "daylight";\n  return "sunset";\n}\n```',
      ],
    },
  );
  await run("Show me the three versions side by side.", {
    chunks: ["| Image | Local time | File size |\n| --- | --- | --- |\n| `morning.webp` | 05:00 – 10:59 | 556 kB |"],
  });
  await engine.sync.updateThread(thread.id, { title: "Journal landing page", unread: false });
  return thread.id;
}

const clock = {
  question: "Which clock should the journal follow?",
  options: [
    { title: "Reader’s local time", description: "Follow the clock on the reader’s device." },
    { title: "Trail’s local time", description: "Use the time zone of the featured hike." },
    { title: "Always show sunset", description: "Keep the original illustration all day." },
  ],
};
const light =
  "I kept the ridgelines fixed and changed only the light. The page checks the hour every minute, so the sky updates without a reload.";

/** A thread longer than the window whose last prompt waits on `clock`. */
async function waiting(engine: Engine) {
  const thread = await engine.thread(await engine.project("Ridgeline"));
  await engine.ask(thread, "Make the journal's header feel like the trail.", ...Array(8).fill(`${light}\n\n`));
  engine.provider.script(ask(clock, light));
  await engine.sync.send(thread.id, mountains);
  await engine.row(thread, (row) => row.state === "waiting");
  await engine.sync.updateThread(thread.id, { title: "Journal landing page", unread: false });
  return thread.id;
}

/** A thread whose reply has begun and waits: the gate is never opened, the host is stopped with it. */
async function writing(engine: Engine, prompt: string, text: string, title: string) {
  const thread = await engine.thread(await ridgeline(engine));
  engine.provider.script({ chunks: [text, Promise.withResolvers<void>().promise] });
  await engine.sync.send(thread.id, prompt);
  await engine.sync.updateThread(thread.id, { title });
  return thread.id;
}

const covers = (text = "") =>
  call(
    "bash",
    { command: "bun run covers --width 720", description: "Writes three new files to public/covers/small/." },
    text,
  );
/** A thread whose tool call waits on a permission. */
async function permission(shot: Shot, reply: Reply) {
  const { engine, page } = shot;
  const thread = await engine.thread(await ridgeline(engine));
  engine.provider.script(reply);
  await engine.sync.send(thread.id, "Speed up the journal on mobile.");
  await engine.row(thread, (row) => row.state === "waiting");
  await engine.sync.updateThread(thread.id, { title: "Responsive covers", unread: false });
  await shot.open(`/thread/${thread.id}`);
  await page.locator(".permission").waitFor();
}

/** Whether the device keeps the lists and the thread (web/kept.ts), as a text to run in the page. */
const kept = (thread: string) => `(async () => {
  if (!(await indexedDB.databases()).some((database) => database.name === "slk")) return false;
  return await new Promise((resolve) => {
    const request = indexedDB.open("slk");
    request.onsuccess = () => {
      const keys = request.result.transaction("kept").objectStore("kept").getAllKeys();
      keys.onsuccess = () => {
        request.result.close();
        resolve(keys.result.includes("lists") && keys.result.includes("thread:${thread}"));
      };
    };
  });
})()`;

/** The palette and the switcher open from a key in the main column. */
async function key(page: Page, keys: string) {
  await page
    .locator("main")
    .first()
    .click({ position: { x: 5, y: 5 } });
  await page.keyboard.press(keys);
}

/** The world's open thread, once its page has the menus' script (a dialog's trigger on a phone, a popover's else). */
async function opened(shot: Shot, question = false) {
  await shot.open(`/thread/${await world(shot.engine, { question })}`);
  await shot.page
    .locator('[data-slot="dialog-trigger"], [data-slot="popover-trigger"]')
    .first()
    .waitFor({ state: "attached" });
}

// --- The screens -----------------------------------------------------------------------------------------------------

export const screens: Screen[] = [
  {
    name: "thread",
    sizes: ["desktop", "iphone", "duo-closed", "duo-open"],
    async build(shot) {
      const { page, size } = shot;
      await opened(shot, true);
      await field(page).click();
      await page.keyboard.type("/test keyboard navigation in @index.html");
      await page.keyboard.press("Escape");
      await blur(page);
      if (!size.startsWith("duo")) await toTop(page);
    },
  },
  {
    name: "code",
    sizes: ["desktop"],
    env: fakeBun,
    async build({ page, engine, open }) {
      await open(`/thread/${await focus(engine)}`);
      await alignTop(page.getByRole("heading", { name: mountains }), 70);
    },
  },
  {
    name: "streaming",
    sizes: ["desktop"],
    async build({ page, engine, open }) {
      const text = "At the last switchback, the trail leaves the redwoods and turns west. We stopped there,";
      await open(
        `/thread/${await writing(engine, "Write the opening for the Mount Tam entry.", text, "Mount Tam opening")}`,
      );
      await page.getByText("At the last switchback").waitFor();
    },
  },
  {
    name: "composer-queue",
    sizes: ["desktop"],
    async build(shot) {
      await queued(shot);
    },
  },
  {
    name: "composer-models",
    sizes: ["desktop"],
    async build(shot) {
      await queued(shot);
      await shot.page.getByRole("button", { name: "Choose model" }).click();
      await shot.page.getByRole("menu").waitFor();
    },
  },
  {
    name: "attach-composer",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      await attaching(shot);
      const [chooser] = await Promise.all([
        shot.page.waitForEvent("filechooser"),
        shot.page.getByRole("button", { name: "Attach" }).click(),
      ]);
      await chooser.setFiles({ name: "sunset.png", mimeType: "image/png", buffer: png(1800, 1000) });
      await shot.page.getByText("1,800 × 1,000").waitFor();
      await blur(shot.page);
    },
  },
  {
    name: "attach-large",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      await attaching(shot);
      const [chooser] = await Promise.all([
        shot.page.waitForEvent("filechooser"),
        shot.page.getByRole("button", { name: "Attach" }).click(),
      ]);
      await chooser.setFiles({ name: "sunset.webp", mimeType: "image/png", buffer: png(1800, 1000) });
      await shot.page.getByRole("button", { name: "Preview sunset.webp" }).click();
      await shot.page.getByRole("dialog", { name: "sunset.webp" }).waitFor();
    },
  },
  {
    name: "attach-sent",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open }) {
      const thread = await engine.thread(await ridgeline(engine));
      const answer = await fetch(`${engine.url}/api/upload?thread=${thread.id}&name=sunset.png`, {
        method: "POST",
        headers: { Cookie: engine.cookie },
        body: png(1800, 1000),
      });
      const { id } = (await answer.json()) as { id: string };
      engine.provider.script({
        chunks: ["The horizon sits a little low for a phone’s crop. I’d keep the sun inside the middle third."],
      });
      await engine.sync.send(thread.id, "Review the crop of this cover on small screens.", [id]);
      await engine.row(thread, (row) => row.state === "idle");
      await engine.sync.updateThread(thread.id, { title: "Cover crop", unread: false });
      await open(`/thread/${thread.id}`);
      await page.getByRole("button", { name: "Open sunset.png" }).waitFor();
    },
  },
  {
    name: "attach-reply",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open }) {
      const project = await ridgeline(engine);
      writeFileSync(join(project.folder, "sunset.png"), png(1800, 1000));
      const thread = await engine.thread(project);
      await engine.ask(
        thread,
        "Turn the trail notes into journal entries.",
        "I’ll pair each landscape with the opening lines of the story.\n\n![The last light on Mount Tam](sunset.png)",
      );
      await engine.sync.updateThread(thread.id, { title: "Prepare the launch", unread: false });
      await open(`/thread/${thread.id}`);
      await page.getByRole("img", { name: "The last light on Mount Tam" }).waitFor();
    },
  },
  {
    name: "start-thread",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open }) {
      await open(`/project/${(await engine.project("Field guide")).id}/new`);
      await page.getByRole("heading", { name: "Start a thread" }).waitFor();
      await field(page).waitFor();
    },
  },
  {
    name: "empty",
    sizes: ["desktop", "iphone"],
    async build({ page, open }) {
      await open("/");
      await page.getByRole("button", { name: "Add your first project" }).waitFor();
    },
  },
  {
    name: "tools-collapsed",
    sizes: ["desktop"],
    env: fakeBun,
    async build({ page, engine, open }) {
      await open(`/thread/${await focus(engine)}`);
      await alignTop(page.getByRole("heading", { name: mountains }), 150);
    },
  },
  {
    name: "tools-expanded",
    sizes: ["desktop"],
    env: fakeBun,
    async build({ page, engine, open }) {
      await open(`/thread/${await focus(engine)}`);
      await page.locator(".activity > button").nth(1).click();
      const calls = page.locator(".calls > div");
      await calls.filter({ hasText: "Edited scene.ts" }).getByRole("button").click();
      await calls.filter({ hasText: "Ran bun test" }).first().getByRole("button").click();
      await page.locator(".diff .tok-keyword").first().waitFor();
      await alignTop(page.getByRole("heading", { name: mountains }), 70);
    },
  },
  {
    name: "permission-command",
    sizes: ["desktop", "iphone"],
    env: fakeBun,
    build: (shot) => permission(shot, covers("I can make smaller copies of these covers and keep the originals.")),
  },
  {
    name: "permission-file",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      writeFileSync(join(shot.engine.folder, "scene.ts"), scene);
      await permission(shot, call("edit", { ...sceneEdit, path: "../scene.ts" }, "I’ll edit the shared scene."));
      await shot.page.locator(".permission .diff").waitFor();
    },
  },
  {
    name: "question-card",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open, size }) {
      await open(`/thread/${await waiting(engine)}`);
      await alignTop(page.locator('[data-question="waiting"]'), size === "desktop" ? 220 : 120);
    },
  },
  {
    name: "question-pill",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open }) {
      await open(`/thread/${await waiting(engine)}`);
      await page.locator('[data-question="waiting"]').waitFor();
      await toTop(page);
      await page.getByRole("button", { name: /^Jump to question/ }).waitFor();
    },
  },
  {
    name: "error",
    sizes: ["desktop", "iphone"],
    env: () => ({ SLK_TEST_RETRY_MS: "20" }),
    build: failed,
  },
  {
    name: "error-details",
    sizes: ["desktop"],
    env: () => ({ SLK_TEST_RETRY_MS: "20" }),
    async build(shot) {
      await failed(shot);
      await shot.page.getByRole("button", { name: "Details" }).click();
    },
  },
  {
    name: "stopped",
    sizes: ["desktop"],
    async build({ page, engine, open }) {
      const text = "At the last switchback, the trail leaves the redwoods and turns west. We stopped there,";
      const thread = await writing(engine, "Write the opening for the Mount Tam entry.", text, "Mount Tam opening");
      await open(`/thread/${thread}`);
      await page.getByText("At the last switchback").waitFor();
      await engine.sync.stopThread(thread);
      await page.getByRole("button", { name: "Resume" }).waitFor();
    },
  },
  {
    name: "logo-menu",
    sizes: ["desktop"],
    async build(shot) {
      await opened(shot);
      await shot.page.getByRole("button", { name: /^slk menu/ }).click();
    },
  },
  {
    name: "row-actions",
    sizes: ["desktop"],
    async build(shot) {
      await opened(shot);
      await shot.page.getByRole("button", { name: /^slk menu/ }).click();
      await shot.page.getByRole("button", { name: "Actions for Import GPX files" }).click();
    },
  },
  {
    name: "palette",
    sizes: ["desktop"],
    async build(shot) {
      await opened(shot);
      await key(shot.page, "ControlOrMeta+K");
      await shot.page.getByPlaceholder("Find a thread or run a command…").waitFor();
    },
  },
  {
    name: "switcher",
    sizes: ["desktop"],
    async build(shot) {
      await opened(shot);
      await key(shot.page, "ControlOrMeta+J");
      await shot.page.getByPlaceholder("Switch threads…").waitFor();
    },
  },
  {
    name: "settings",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open }) {
      await engine.project("Ridgeline");
      await open("/settings");
      await page.getByRole("main").getByRole("region", { name: "Providers" }).waitFor();
    },
  },
  {
    name: "new-project",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open }) {
      await engine.project("Ridgeline");
      await open("/projects/new");
      await page.getByLabel("Project name").waitFor();
    },
  },
  {
    name: "project-settings",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      const project = await ridgeline(shot.engine);
      await shot.open(`/project/${project.id}/settings`);
      await shot.page.getByLabel("Project name").waitFor();
    },
  },
  {
    name: "threads-sheet",
    sizes: ["iphone", "duo-closed"],
    async build(shot) {
      await threads(shot);
    },
  },
  {
    name: "threads-search",
    sizes: ["iphone"],
    async build(shot) {
      await threads(shot);
      await shot.page
        .getByRole("dialog", { name: "Threads" })
        .getByRole("textbox", { name: "Search threads" })
        .fill("ridge");
    },
  },
  {
    name: "actions-sheet",
    sizes: ["iphone"],
    async build(shot) {
      await opened(shot, true);
      await shot.page.getByRole("banner").getByRole("button", { name: "Actions" }).click();
      await shot.page.getByRole("menu", { name: "Actions" }).waitFor();
    },
  },
  {
    name: "prompts-sheet",
    sizes: ["iphone", "duo-closed"],
    async build(shot) {
      const { page } = shot;
      await opened(shot, true);
      await page.getByRole("banner").getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menu", { name: "Actions" }).getByRole("menuitem", { name: "Your prompts" }).click();
      await page.getByRole("menu", { name: "Your prompts" }).getByRole("menuitem", { name: /^1 / }).waitFor();
    },
  },
  {
    name: "complete-commands",
    sizes: ["desktop"],
    async build(shot) {
      await opened(shot);
      await field(shot.page).click();
      await shot.page.keyboard.type("/");
      await shot.page.getByRole("listbox").waitFor();
    },
  },
  {
    name: "complete-files",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      await opened(shot);
      await field(shot.page).click();
      const text = shot.size === "iphone" ? "/test keyboard navigation in @index.html @" : "Look at @";
      await shot.page.keyboard.type(text);
      await shot.page.getByRole("option", { name: /index\.html/ }).waitFor();
    },
  },
  {
    name: "offline",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open, size }) {
      const thread = await engine.thread(await engine.project("Ridgeline"));
      await engine.ask(
        thread,
        "Make the header sticky",
        "Done. The header now stays at the top while the page scrolls.",
      );
      await open(`/thread/${thread.id}`);
      await page.getByText("Done. The header").waitFor();
      await engine.stop({ keep: true });
      await page.getByRole("status").getByText("Reconnecting…").waitFor();
      if (size === "desktop") {
        await field(page).click();
        await page.keyboard.type("Also make it translucent");
      }
    },
  },
  {
    name: "update",
    sizes: ["desktop", "iphone"],
    async build({ page, engine, open }) {
      const thread = await engine.thread(await engine.project("Ridgeline"));
      await engine.ask(
        thread,
        "Make the header sticky",
        "Done. The header now stays at the top while the page scrolls.",
      );
      await open(`/thread/${thread.id}`);
      await until(
        () => page.evaluate(kept(thread.id)),
        (done) => done === true,
      );
      await page.addInitScript(`new MutationObserver(() => {
        const build = document.querySelector('meta[name="slk-build"]');
        if (build) build.content = "0000000000000000";
      }).observe(document, { childList: true, subtree: true });`);
      await page.reload();
      await page.getByRole("status").getByRole("button", { name: "Reload" }).waitFor();
      await page.getByText("Done. The header").waitFor();
    },
  },
  {
    name: "rich-markdown",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      await hike(shot);
    },
  },
  {
    name: "rich-cite",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      await hike(shot);
      await shot.page.getByRole("button", { name: "Source 1" }).click();
      await shot.page.getByRole("note").waitFor();
    },
  },
  {
    name: "rich-tasks",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      await hike(shot);
      const box = shot.page.getByRole("checkbox", { name: "Add the photo from Juniper Pass" });
      await box.click();
      await until(
        () => box.isChecked(),
        (checked) => checked,
      );
      await shot.page.locator("details summary").click();
      await alignTop(shot.page.getByRole("heading", { name: "Before publishing" }), 80);
      await blur(shot.page);
    },
  },
  {
    name: "rich-gallery",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      await versions(shot);
      await shot.page.getByRole("button", { name: "Sort by Local time" }).click();
      await alignTop(shot.page.getByRole("heading", { name: "Show me the three versions side by side." }), 70);
      await blur(shot.page);
    },
  },
  {
    name: "rich-lightbox",
    sizes: ["desktop", "iphone"],
    async build(shot) {
      await versions(shot);
      await shot.page.getByRole("button", { name: "Enlarge Morning" }).click();
      await shot.page.keyboard.press("ArrowRight");
      await shot.page.getByRole("dialog", { name: "Daylight" }).waitFor();
    },
  },
];

/** Rich Markdown write-up with footnotes, a picture, a quote, and a task list. */
async function hike({ page, engine, open }: Shot) {
  const project = await engine.project("Ridgeline");
  writeFileSync(join(project.folder, "route.png"), png(1800, 660));
  const thread = await engine.thread(project);
  await engine.ask(
    thread,
    "Write up Sunday’s hike for Ridgeline.",
    [
      "We left **Cedar Hollow** in the fog, following the sound of the creek.[^1] At **Juniper Pass**, a sliver of blue appeared between the pines.",
      "![The route from Cedar Hollow to Lark Lake](route.png)",
      "> “We thought it was sky until a trout jumped and left a ring in it.”[^2]",
      "## Before publishing",
      "- [x] Include the route sketch\n- [ ] Add the photo from Juniper Pass\n- [ ] Ask Mara if we can quote her notebook",
      "[^1]: **Cedar Hollow**, June 8 · 7:10 am. “Fog all the way down to the ferns. We could hear the creek beside us but never saw it.” (`notes/cedar-hollow.md`)",
      "[^2]: **Juniper Pass**, June 8 · 9:35 am. Mara’s notebook.",
    ].join("\n\n"),
  );
  await engine.sync.updateThread(thread.id, { title: "Trail notes", unread: false });
  await open(`/thread/${thread.id}`);
  await page.getByRole("button", { name: "Source 2" }).waitFor();
  await page.getByRole("img", { name: "The route from Cedar Hollow to Lark Lake" }).waitFor();
  await toTop(page);
}

/** Thread with three folder pictures as a gallery and a sortable table. */
async function versions({ page, engine, open }: Shot) {
  const project = await ridgeline(engine);
  for (const [name, width] of [
    ["morning.png", 1800],
    ["daylight.png", 1700],
    ["sunset.png", 1600],
  ] as const)
    writeFileSync(join(project.folder, name), png(width, 1000));
  const thread = await engine.thread(project);
  await engine.ask(
    thread,
    "Show me the three versions side by side.",
    [
      "![Morning](morning.png)\n![Daylight](daylight.png)\n![Sunset](sunset.png)",
      "| Image | Local time | Palette | File size |\n| --- | --- | --- | ---: |\n| `daylight.webp` | 11:00 – 16:59 | Sand and pine green | 560 kB |\n| `sunset.webp` | 17:00 – 04:59 | Sunset orange and umber | 534 kB |\n| `morning.webp` | 05:00 – 10:59 | Mist blue and slate | 556 kB |",
    ].join("\n\n"),
  );
  await engine.sync.updateThread(thread.id, { title: "Journal landing page", unread: false });
  await open(`/thread/${thread.id}`);
  for (const name of ["Morning", "Daylight", "Sunset"]) await page.getByRole("img", { name }).waitFor();
}

/** A working thread with two follow-ups queued and a third typed in the composer. */
async function queued({ page, engine, open }: Shot) {
  const text = "I’ll pair each landscape with the opening lines of the story.";
  await open(
    `/thread/${await writing(engine, "Turn the trail notes into journal entries.", text, "Prepare the launch")}`,
  );
  await page.getByText(text).waitFor();
  await field(page).click();
  for (const follow of ["/summarize", "Use @morning.webp as the cover."]) {
    await page.keyboard.type(follow);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
  }
  await page.getByText("Queued · 2").waitFor();
  await page.keyboard.type("/review the crop of @sunset.webp on small screens.");
  await page.keyboard.press("Escape");
  await blur(page);
}

/** Composer setup for attachment shots: queued on desktop, plain working thread on phone. */
async function attaching(shot: Shot) {
  if (shot.size === "desktop") return queued(shot);
  const text = "I’ll pair each landscape with the opening lines of the story.";
  await shot.open(
    `/thread/${await writing(shot.engine, "Turn the trail notes into journal entries.", text, "Prepare the launch")}`,
  );
  await shot.page.getByText(text).waitFor();
}

/** A reply whose connection dropped on every retry attempt. */
async function failed({ page, engine, open }: Shot) {
  const thread = await engine.thread(await engine.project("Ridgeline"));
  const drop = { chunks: ["I’ll upload the three images to staging and leave the live site unchanged."], drop: true };
  engine.provider.script(drop, drop, drop, drop);
  await engine.sync.send(thread.id, "Publish the new covers to staging.");
  await engine.row(thread, (row) => row.state === "failed");
  await engine.sync.updateThread(thread.id, { title: "Publish trail covers", unread: false });
  await open(`/thread/${thread.id}`);
  await page.locator(".failure").waitFor();
}

/** The Threads sheet, from the phone's logo. */
async function threads(shot: Shot) {
  const { page } = shot;
  await opened(shot, true);
  await page
    .getByRole("banner")
    .getByRole("button", { name: /^slk menu/ })
    .click();
  await page.getByRole("dialog", { name: "Threads" }).waitFor();
}
