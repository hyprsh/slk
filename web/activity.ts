// What the agent did with its tools, in words: the one line that stands for a run of tool calls, and the row of each
// call in the list under it. Counted and named from the calls alone, so no model is asked for a label.
// Without the DOM and without React.
import type { Call } from "./transcript.ts";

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
const options = String.raw`(?:(?:--prefix|--filter|--cwd|--dir|--workspace|-C|-F|-w)[=\s]+[^\s;&|]+\s+|-[^\s;&|]*\s+)*`;
const testRuns = [
  // A program that only runs tests.
  new RegExp(`${before}(?:pytest|vitest|jest|mocha|rspec|phpunit|ctest|tox)${after}`),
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

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The line of calls that have ended, as the design words it: "Explored 4 files, made 3 changes", "Edited 2 files, ran
 * 6 tests", "Read 2 files". The rule:
 *
 * 1. A call that failed counts as failed and as nothing else. So every other number is of calls that did their work.
 * 2. Files that were looked at are counted once each, by the path as the call gives it. Without a change among the
 *    calls they are "read N files" and "inspected N images"; with one, files and images together are "explored N
 *    files".
 * 3. Changes: when files were looked at too, "made N changes", one for each `edit` and `write`; otherwise "edited N
 *    files", each file once.
 * 4. Commands: "ran N tests", one for each command that runs tests (`isTestRun`), whatever number of tests it ran, and
 *    "ran N commands" for the others. Both together are "ran N tests and N commands".
 * 5. The web: "searched the web N times" and "read N pages", one for each call.
 * 6. Calls of a tool that this file does not know: "N other calls".
 * 7. Then "N failed"; when nothing else is said, "N calls failed".
 * 8. Last, "N declined" for the calls that the user did not allow, which are not failed, and "N calls declined" when
 *    nothing else is said.
 *
 * The parts are joined by commas in this order, and the first letter is a capital.
 */
export function summarize(calls: readonly Call[]): string {
  const seen = { read: new Set<string>(), image: new Set<string>(), change: new Set<string>() };
  const made = { change: 0, test: 0, command: 0, search: 0, page: 0, other: 0 };
  let failed = 0;
  let declined = 0;
  for (const call of calls) {
    const kind = kindOf(call);
    if (call.state === "failed") failed += 1;
    else if (call.state === "declined") declined += 1;
    else {
      if (kind !== "read" && kind !== "image") made[kind] += 1;
      if (kind === "read" || kind === "image" || kind === "change") seen[kind].add(text(call.args.path));
    }
  }
  const looked = seen.read.size + seen.image.size;
  const parts: string[] = [];
  if (made.change > 0 && looked > 0)
    parts.push(`explored ${count(looked, "file")}`, `made ${count(made.change, "change")}`);
  else {
    if (seen.read.size > 0) parts.push(`read ${count(seen.read.size, "file")}`);
    if (seen.image.size > 0) parts.push(`inspected ${count(seen.image.size, "image")}`);
    if (made.change > 0) parts.push(`edited ${count(seen.change.size, "file")}`);
  }
  const ran = [made.test > 0 && count(made.test, "test"), made.command > 0 && count(made.command, "command")];
  if (made.test + made.command > 0) parts.push(`ran ${ran.filter(Boolean).join(" and ")}`);
  if (made.search > 0) parts.push(`searched the web ${count(made.search, "time")}`);
  if (made.page > 0) parts.push(`read ${count(made.page, "page")}`);
  if (made.other > 0) parts.push(count(made.other, "other call"));
  if (failed > 0) parts.push(parts.length > 0 ? `${failed} failed` : `${count(failed, "call")} failed`);
  if (declined > 0) parts.push(parts.length > 0 ? `${declined} declined` : `${count(declined, "call")} declined`);
  const line = parts.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** The last part of a path: the file's name. */
const fileOf = (path: unknown) => text(path).replace(/\/+$/, "").split("/").at(-1) ?? "";
/** A command, a query or an address on one line, cut after 60 characters. */
function commandOf(command: unknown) {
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
 * a line only until it is asked, and when it could not be: "Asking a question", "Asked a question".
 */
export function describe(call: Call): string {
  const kind = kindOf(call);
  const ended = call.state === "done" || call.state === "failed";
  if (call.name === "ask_user") return ended ? "Asked a question" : "Asking a question";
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

/** What the line of a run of calls says while its calls wait for the user, and nothing else of it is under way. */
export const waitingForPermission = "Waiting for permission";

/**
 * The line of calls that the thread is still working on: the first call that has not ended, and between two calls,
 * while the model is asked what to do next, "Thinking…". A call that waits for a permission is not under way: the
 * line says that the thread waits, once that is all it does.
 */
export function working(calls: readonly Call[]): string {
  const current = calls.find((call) => call.state === "pending" || call.state === "running");
  if (current) return describe(current);
  return calls.some((call) => call.state === "waiting") ? waitingForPermission : "Thinking…";
}

/** A line of a diff: its number in the file before and in the file after, where it has one, and its text. */
export type DiffLine = { before: number | undefined; after: number | undefined; sign: " " | "+" | "-"; text: string };

/**
 * The lines of a patch in the unified format, as `edit` leaves one in its result's details, in order. Between two
 * places of the file there is a line without a number or a text.
 */
export function diffOf(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let before = 0;
  let after = 0;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      if (lines.length > 0) lines.push({ before: undefined, after: undefined, sign: " ", text: "" });
      before = Number(hunk[1]);
      after = Number(hunk[2]);
    } else if (before === 0 && after === 0) {
      // The two lines that name the file.
    } else if (line.startsWith("+")) lines.push({ before: undefined, after: after++, sign: "+", text: line.slice(1) });
    else if (line.startsWith("-")) lines.push({ before: before++, after: undefined, sign: "-", text: line.slice(1) });
    else if (line.startsWith(" ")) lines.push({ before: before++, after: after++, sign: " ", text: line.slice(1) });
    // Anything else is a remark of the format, such as that a file does not end in a line break.
  }
  return lines;
}

/** The content a `write` puts into a file, as the lines of a diff that adds them all. An empty file has none. */
export const written = (content: string): DiffLine[] =>
  content === ""
    ? []
    : content
        .replace(/\n$/, "")
        .split("\n")
        .map((text, index) => ({ before: undefined, after: index + 1, sign: "+", text }));

/** How many lines there are in a text, which may end in a line break: none in an empty one. */
export const lineCount = (content: string) =>
  content === "" ? 0 : content.split("\n").length - (content.endsWith("\n") ? 1 : 0);

/**
 * How many lines a change adds and takes away, as the design writes it: "+3 −1". Of the patch of an edit, or of the
 * content of a file that was written, whose lines are all added. Counted without the lines being put together.
 */
export function changed(change: { patch: string } | { content: string }): string {
  let added = 0;
  let removed = 0;
  if ("content" in change) added = lineCount(change.content);
  else {
    let inside = false;
    for (const line of change.patch.split("\n")) {
      if (line.startsWith("@@")) inside = true;
      else if (inside && line.startsWith("+")) added += 1;
      else if (inside && line.startsWith("-")) removed += 1;
    }
  }
  return [added > 0 && `+${added}`, removed > 0 && `−${removed}`].filter(Boolean).join(" ");
}
