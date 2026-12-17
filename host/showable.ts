import type { PermissionAsk } from "./contract.ts";
import { redact } from "./redact.ts";
import { isUnseen } from "./unseen.ts";

/**
 * The ways a command is given a secret that `redact`, which is for the messages of providers, does not look for:
 * `--password x`, `aws_secret_access_key x`, `-u name:x`, `mysql -px`, a token of GitLab's. Not every way there is.
 */
const given =
  /(?:-|_)(?:password|passwd|token|secret|key)\s+\S|\s-u\s*\S+:\S|\b(?:sshpass|mysql\w*)\s(?:.*\s)?-p|\bglpat-/i;

/**
 * Whether a notification can show `text` whole: short, without characters that hide or turn around what is read or a
 * gap that pushes it out of sight, and without a secret that is seen as one, since it is sent to Apple.
 */
export const showable = (text: string) =>
  text.length <= 500 &&
  text.split("\n").length <= 10 &&
  !/[^\P{C}\n]|\s{3,}/u.test(text) &&
  ![...text].some((character) => isUnseen(character.codePointAt(0)!)) &&
  !given.test(text) &&
  redact(text) === text;

/** What a notification or a Live Activity says of a permission, by the tool that asks. */
export const wants: Record<PermissionAsk["tool"], string> = {
  bash: "Wants to run a command",
  read: "Wants to read a file",
  write: "Wants to write a file",
  edit: "Wants to edit a file",
};

/** Hebrew, Arabic and the other letters written from right to left: a command with them is drawn in another order. */
const leftward = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/**
 * What a permission asks for, as far as a notification shows it, and whether that is the whole of what it allows: what
 * is allowed outside slk's page is only what was shown, which a change of a file is not.
 */
export function asks({ tool, command, path }: PermissionAsk) {
  const what = command ?? path ?? "";
  const text = showable(what) ? what : "";
  return { text, whole: text !== "" && !leftward.test(text) && (tool === "bash" || tool === "read") };
}

/**
 * The same for a Live Activity, which cuts what does not fit: whole only with 60 characters at most, which is two lines
 * of it, all of them ASCII, since others can be many times as wide.
 */
export function onCard(ask: PermissionAsk) {
  const { text, whole } = asks(ask);
  return { text, whole: whole && /^[ -~]{1,60}$/.test(text) };
}
