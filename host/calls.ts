// What a call of a tool is and does, in words. The page's lines of calls (web/activity.ts) and the Live Activity of the
// iOS app (host/live.ts) say it alike: the host and the client both import this file, so it imports nothing.

/** A call, as far as it is told in words. */
type Call = {
  name: string;
  args: Readonly<Record<string, unknown>>;
  state: "pending" | "waiting" | "running" | "done" | "failed" | "declined";
  result?: { image: boolean } | undefined;
};

/**
 * What a call is, for the wording and the counting:
 * - `read`: the tool `read`, on anything but a picture.
 * - `image`: the tool `read`, when what the model got was a picture. Until the call has its result, a picture is told
 *   by the end of the file's name.
 * - `change`: the tools `edit` and `write`.
 * - `test`: the tool `bash` with a command that runs tests (`isTestRun`).
 * - `command`: the tool `bash` with any other command.
 * - `search`: the tool `web_search`.
 * - `page`: the tool `web_fetch`.
 * - `other`: a tool this file does not know.
 */
export type Kind = "read" | "image" | "change" | "test" | "command" | "search" | "page" | "other";

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function kindOf(call: Pick<Call, "name" | "args" | "result">): Kind {
  if (call.name === "read") {
    const image = call.result ? call.result.image : /\.(png|jpe?g|gif|webp|bmp)$/i.test(text(call.args.path));
    return image ? "image" : "read";
  }
  if (call.name === "edit" || call.name === "write") return "change";
  if (call.name === "bash") return isTestRun(text(call.args.command)) ? "test" : "command";
  if (call.name === "web_search") return "search";
  if (call.name === "web_fetch") return "page";
  return "other";
}

/** What may stand before a program's name in a command: its start, a space, what joins two commands, or a path. */
const before = String.raw`(?:^|[\s;&|(/])`;
/** And after a word of it: its end, a space, or what joins two commands. */
const after = String.raw`(?=$|[\s;&|)])`;
/** The options between a program and what it is to do: any, and the common ones that take a value (`--prefix app`). */
const options = String.raw`(?:(?:--prefix|--filter|--cwd|--dir|--workspace|-C|-F|-w)[=\s]+[^\s;&|-][^\s;&|]*\s+|-[^\s;&|]*\s+)*`;
const testRuns = [
  // A program that only runs tests. `[j]est`: the word alone has the build keep Bun's own test runner, 1.5 MB, since a
  // dependency looks up a name of Bun's at run time, and `Bun.jest` is one.
  new RegExp(`${before}(?:pytest|vitest|[j]est|mocha|rspec|phpunit|ctest|tox)${after}`),
  // A program with `test` as its subcommand or as a script of the project: `bun test`, `cargo test -p core`,
  // `go test ./...`, `npm run test`, `make -C app test`, and a script named after it, `bun run test:unit`.
  new RegExp(
    `${before}(?:bun|npm|pnpm|yarn|deno|cargo|go|swift|dotnet|mix|make|gradle|gradlew|mvn|rake|playwright)\\s+${options}(?:run\\s+)?test(?=$|[\\s;&|):])`,
  ),
  // Node's own runner: `--test` among the words of one command.
  new RegExp(`${before}node\\s+(?:[^\\s;&|]+\\s+)*--test${after}`),
];
/**
 * Whether a command runs tests: one of the patterns above is in its text, anywhere, also after `cd app &&` and inside
 * a pipe. The text is not parsed as a shell does, so a command that only names a test run in a string counts too.
 */
export const isTestRun = (command: string) => testRuns.some((pattern) => pattern.test(command));

/** A step of a plan (the tool `plan`): what is done in it, how far it is, and the file it is about, where it names one. */
export type Step = { title: string; state: "open" | "active" | "done"; file: string | null };

/**
 * The steps of a call of `plan`, by its arguments: each call has the whole list, so the last call of a reply that is
 * done is its plan. One that failed was not taken as the plan, and one that the model still writes has only some steps.
 */
export function stepsOf(args: Call["args"]): Step[] {
  const steps: Step[] = [];
  for (const given of Array.isArray(args.steps) ? (args.steps as unknown[]) : []) {
    const { title, state, file } = (given ?? {}) as Record<string, unknown>;
    const named = text(title).trim().replace(/\s+/g, " ");
    if (named === "") continue;
    const known = state === "active" || state === "done" ? state : "open";
    steps.push({ title: named, state: known, file: text(file).trim() || null });
  }
  return steps;
}

/** The last part of a path: the file's name. */
const fileOf = (path: unknown) => text(path).replace(/\/+$/, "").split("/").at(-1) ?? "";
/** A command, a query, an address or a step on one line, cut after 60 characters. */
export function commandOf(command: unknown) {
  const line = text(command).trim().replace(/\s+/g, " ");
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

/** What a call does, as it is said while it is under way, after it, and of what it would do: "Reading", "Read", "read". */
const verbs: Record<Kind, [doing: string, did: string, todo: string]> = {
  read: ["Reading", "Read", "read"],
  image: ["Inspecting", "Inspected", "inspect"],
  change: ["Editing", "Edited", "edit"],
  test: ["Running", "Ran", "run"],
  command: ["Running", "Ran", "run"],
  search: ["Searching the web", "Searched the web", "search the web"],
  page: ["Reading", "Read", "read"],
  other: ["Calling", "Called", "call"],
};
/**
 * A call in a few words: "Reading index.html" until it has ended, "Read index.html" after. A file is its name
 * without its folders, a command its text on one line, a search "Searching the web for" its query, a page its address
 * without `https://`, and a tool this file does not know its name. While the model
 * still writes the call there may be neither yet: then "Reading a file", "Running a command". A call that waits for
 * a permission "Wants to read index.html", and one that was declined "Did not read index.html". A question is in
 * a line only until it is asked, and when it could not be: "Asking a question", "Asked a question". A plan is
 * "Planning the steps", "Planned the steps".
 */
export function describe(call: Call): string {
  const kind = kindOf(call);
  const ended = call.state === "done" || call.state === "failed";
  if (call.name === "ask_user") return ended ? "Asked a question" : "Asking a question";
  if (call.name === "plan") return ended ? "Planned the steps" : "Planning the steps";
  const form = ended ? 1 : 0;
  const [doing, did, todo] = call.name === "write" ? ["Writing", "Wrote", "write"] : verbs[kind];
  const verb =
    call.state === "waiting" ? `Wants to ${todo}` : call.state === "declined" ? `Did not ${todo}` : [doing, did][form]!;
  if (kind === "search") {
    const query = commandOf(call.args.query);
    return query ? `${verb} for ${query}` : verb;
  }
  const subject =
    kind === "test" || kind === "command"
      ? commandOf(call.args.command) || "a command"
      : kind === "page"
        ? commandOf(text(call.args.url).replace(/^https?:\/\//i, "")) || "a page"
        : kind === "other"
          ? call.name
          : fileOf(call.args.path) || (kind === "image" ? "an image" : "a file");
  return `${verb} ${subject}`;
}
