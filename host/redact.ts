// Takes secrets out of a text that the host keeps, sends to a client or writes to its log: a provider's error message.
// A provider may repeat what it was sent, a proxy may name itself with its credentials, and a
// message is shown in a thread's Details, stored in the database and sent to every client of the thread.

/** What stands where a secret was. */
const removed = "[redacted]";

/** The names of a field, a header or a parameter that holds a secret. */
const secretName =
  /^[\w-]*(?:api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|secret|password|passwd|token|key|sig|signature|authorization|cookie|authorization[-_]?code|code[-_]?verifier|device[-_]?code)$/i;
const named = String(secretName.source).slice(1, -1);

/** Value inside `\"...\"` or `\'...\'` (escaped JSON/log strings), preserving escaped quotes like `\\\"`. */
const escapedDouble = String.raw`(?:\\\\\\"|\\\\|\\[^"\\\n]|[^"\\\n])*`;
const escapedSingle = String.raw`(?:\\\\\\'|\\\\|\\[^'\\\n]|[^'\\\n])*`;

/**
 * Secrets by their shape, each with what replaces it: the name of a field or a scheme stays, its value goes. A value
 * in quotes goes to its closing quote, an `Authorization` header's to the end of its line.
 */
const shapes: [RegExp, string][] = [
  // The user and the password of a URL (greedy to the last `@` in the authority so passwords with `@` do not leak).
  [/\b([a-z][\w+.-]*:\/\/)[^\s/?#"\\]+@/gi, `$1${removed}@`],
  // An Authorization header's credentials, whatever their scheme: in quotes to the closing one, else to the line's end.
  [
    new RegExp(`\\b((?:proxy-)?authorization)(\\\\?["']?\\s*[:=]\\s*\\\\")${escapedDouble}(?=\\\\")`, "gi"),
    `$1$2${removed}`,
  ],
  [
    new RegExp(`\\b((?:proxy-)?authorization)(\\\\?["']?\\s*[:=]\\s*\\\\')${escapedSingle}(?=\\\\')`, "gi"),
    `$1$2${removed}`,
  ],
  [/\b((?:proxy-)?authorization)(["']?\s*[:=]\s*")(?:\\.|[^"\\\n])*(?=")/gi, `$1$2${removed}`],
  [/\b((?:proxy-)?authorization)(["']?\s*[:=]\s*')(?:\\.|[^'\\\n])*(?=')/gi, `$1$2${removed}`],
  [/\b((?:proxy-)?authorization)(\s*[:=]\s*)(?![\\"']|\[redacted\])[^\n]*/gi, `$1$2${removed}`],
  [/\b(bearer)\s+[\w.~+/=-]{8,}/gi, `$1 ${removed}`],
  // A field or a parameter that holds a key, a token, a secret or a password, in JSON, a header, a query or a form.
  [new RegExp(`\\b(${named})(\\\\?["']?\\s*[:=]\\s*\\\\")${escapedDouble}(?=\\\\")`, "gi"), `$1$2${removed}`],
  [new RegExp(`\\b(${named})(\\\\?["']?\\s*[:=]\\s*\\\\')${escapedSingle}(?=\\\\')`, "gi"), `$1$2${removed}`],
  [new RegExp(`\\b(${named})(["']?\\s*[:=]\\s*")(?:\\\\.|[^"\\\\\\n])*(?=")`, "gi"), `$1$2${removed}`],
  [new RegExp(`\\b(${named})(["']?\\s*[:=]\\s*')(?:\\\\.|[^'\\\\\\n])*(?=')`, "gi"), `$1$2${removed}`],
  [new RegExp(`\\b(${named})(\\s*[:=]\\s*)(?![\\\\"'\\s]|\\[redacted\\])[^\\s"'\\\\,;}&]+`, "gi"), `$1$2${removed}`],
  // Keys by the way providers begin them: OpenAI's and Anthropic's `sk-`, Google's `AIza`, GitHub's, Slack's, AWS's.
  [/\b(?:sk|pk|rk)-[\w-]{8,}/g, removed],
  [/\bAIza[\w-]{20,}/g, removed],
  [/\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,})/g, removed],
  [/\bxox[abprs]-[\w-]{10,}/g, removed],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, removed],
  // A JSON Web Token, which a subscription's sign-in is.
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, removed],
];

/**
 * The secrets the host itself knows, which are replaced wherever they are, whatever their shape: the value of every
 * variable of its environment whose name says it holds a key, a token, a secret or a password, as the providers' keys
 * do (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`), of 8 characters or more: a shorter one would take words out of a
 * message. Read at the first use, which is not on the start's path.
 */
let known: string[] | undefined;
/**
 * The keys and the tokens of the providers that slk keeps in its data folder (host/providers.ts), and those it kept
 * before: a request made with a key that was replaced since may still fail with it. Kept while the host runs.
 */
const kept = new Set<string>();

/** Tells what follows of the secrets slk keeps, whenever they change. */
export function keptSecrets(texts: readonly string[]) {
  for (const text of texts) if (text.length >= 8) kept.add(text);
}

/**
 * `text` without the secrets that it holds, and without `extra`, secrets that only the caller knows, which go however
 * short they are.
 */
export function redact(text: string, extra: readonly string[] = []): string {
  known ??= Object.entries(process.env)
    .filter(([name, value]) => /(KEY|TOKEN|SECRET|PASSWORD)$/i.test(name) && value !== undefined && value.length >= 8)
    .map(([, value]) => String(value));
  // Longest first, so that a secret that holds another goes whole.
  const secrets = [...known, ...kept, ...extra.filter((secret) => secret !== "")].sort((a, b) => b.length - a.length);
  let clean = text;
  for (const secret of secrets) clean = clean.replaceAll(secret, removed);
  for (const [shape, replacement] of shapes) clean = clean.replace(shape, replacement);
  return clean;
}

/**
 * A value of JSON without its secrets: each text redacted, and the whole value of a field whose name says it holds a
 * secret replaced. Taken apart and put together, so that it stays JSON.
 */
export function redactJson(value: unknown): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(redactJson);
  if (value === null || typeof value !== "object") return value;
  const clean: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(value)) clean[name] = secretName.test(name) ? removed : redactJson(field);
  return clean;
}
