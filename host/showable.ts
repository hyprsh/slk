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
