// The model providers slk offers, and how each is connected: by a key pasted into Settings, by a sign-in to an account
// with a subscription, or by a key in the environment slk started with. Keys and sign-ins are
// kept in <home>/auth.json, which only its owner can read, and Settings' choices in <home>/settings.json. A change
// applies at once: the models are sent again to every client, and a reply that is being written keeps its model.
//
// The providers are built from pi-ai's parts, with the API implementations and the sign-ins imported with the
// program: pi-ai's own provider factories load theirs at the first request, which breaks the fallback build.
// Google's two APIs are the exception, loaded at their first request.
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type AuthEvent,
  type AuthPrompt,
  type Credential,
  type CredentialStore,
  createModels,
  createProvider,
  envApiKeyAuth,
  getSupportedThinkingLevels,
  lazyApi,
  type MutableModels,
  type Model as PiModel,
  type OAuthAuth,
  type Provider,
} from "@earendil-works/pi-ai";
import * as anthropicMessages from "@earendil-works/pi-ai/api/anthropic-messages";
import * as openaiCodexResponses from "@earendil-works/pi-ai/api/openai-codex-responses";
import * as openaiCompletions from "@earendil-works/pi-ai/api/openai-completions";
import * as openaiResponses from "@earendil-works/pi-ai/api/openai-responses";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { GOOGLE_MODELS } from "@earendil-works/pi-ai/providers/google.models";
import { GOOGLE_AI_ULTRA_MODELS } from "@earendil-works/pi-ai/providers/google-ai-ultra.models";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";
import { OPENROUTER_MODELS } from "@earendil-works/pi-ai/providers/openrouter.models";
import { XAI_MODELS } from "@earendil-works/pi-ai/providers/xai.models";
// pi-ai's sign-ins, which its package exports only behind a lazy import: imported by path, and checked on every upgrade.
import { anthropicOAuth } from "../node_modules/@earendil-works/pi-ai/dist/auth/oauth/anthropic.js";
import {
  createGoogleAiUltraOAuth,
  type GoogleAiUltraClient,
} from "../node_modules/@earendil-works/pi-ai/dist/auth/oauth/google-ai-ultra.js";
import { openaiChatGPTOAuth } from "../node_modules/@earendil-works/pi-ai/dist/auth/oauth/openai-chatgpt.js";
import { openaiCodexOAuth } from "../node_modules/@earendil-works/pi-ai/dist/auth/oauth/openai-codex.js";
import { openRouterOAuth } from "../node_modules/@earendil-works/pi-ai/dist/auth/oauth/openrouter.js";
import { xaiOAuth } from "../node_modules/@earendil-works/pi-ai/dist/auth/oauth/xai.js";
import { version } from "../package.json";
import type { Effort, Model, ModelChoice, ProviderState, Settings, SignInStep } from "./contract.ts";
import { keptSecrets, redact } from "./redact.ts";

/** The model of a new thread until Settings choose another (the owner's choice on #21), and its effort. */
const usualModel: Model = { provider: "anthropic", id: "claude-opus-5-5" };
const usualEffort: Effort = "medium";
/** How long a sign-in may wait for its user. pi-ai's own flows wait 5 to 15 minutes for theirs. */
const signInFor = 15 * 60_000;
/** The longest message of a provider that Settings shows. */
const maxMessage = 1000;

/** A request that tells whether a key is right, and costs nothing: a provider's list of models or of the key. */
type Check = (key: string) => { url: string; headers: Record<string, string> };
const bearer = (url: string) => (key: string) => ({ url, headers: { Authorization: `Bearer ${key}` } });

/**
 * A provider as slk offers it: pi-ai's provider, the environment variable its key is read from when nothing is
 * stored, the request that checks a key, the sign-in with its label, the answer slk gives where the sign-in asks for
 * a way to sign in (one that works when the browser is another device), a warning to read before it, and which of
 * its models are offered until Settings say otherwise.
 */
type Offer = {
  provider: Provider;
  env: string;
  check?: Check;
  signIn?: { label: string; method?: string; warning?: string; client?: boolean };
  offered?: (ids: string[]) => string[];
};

/** Where auth.json keeps the Google client of the owner's own, which the Google AI Ultra plan signs in with. */
const googleClientEntry = "google-ai-ultra-client";

/**
 * The sign-in to the Google AI Ultra plan with the Google client that `client` reads when it is asked for: pi-ai's,
 * whose client is fixed when it is made. Google approves a client for each app, and slk ships none.
 */
function googleAiUltraOAuth(client: () => GoogleAiUltraClient): OAuthAuth {
  const flow = () => createGoogleAiUltraOAuth(client());
  return {
    name: "Google AI Ultra plan",
    isSubscription: true,
    loginLabel: "Sign in with Google",
    login: (interaction, options) => flow().login(interaction, options),
    refresh: (credential, signal) => flow().refresh(credential, signal),
    toAuth: (credential) => flow().toAuth(credential),
  };
}

/** The providers. `googleClient` is the Google client of the owner's own, which throws while there is none. */
function offers(googleClient: () => GoogleAiUltraClient): Offer[] {
  const models = <T>(catalog: Record<string, T>) => Object.values(catalog);
  return [
    {
      provider: createProvider({
        id: "anthropic",
        name: "Anthropic",
        baseUrl: "https://api.anthropic.com",
        auth: { apiKey: envApiKeyAuth("Anthropic API key", ["ANTHROPIC_API_KEY"]), oauth: anthropicOAuth },
        models: models(ANTHROPIC_MODELS),
        api: anthropicMessages,
      }),
      env: "ANTHROPIC_API_KEY",
      check: (key) => ({
        url: "https://api.anthropic.com/v1/models",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      }),
      // The copied code: Anthropic's page shows it, so the browser may be any device's.
      signIn: {
        label: "Sign in with Claude",
        method: "copy_code",
        warning:
          "Using a Claude subscription in a third-party tool such as slk may be against Anthropic's terms, and may put your Anthropic account at risk.",
      },
    },
    {
      provider: createProvider({
        id: "openai",
        name: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        auth: { apiKey: envApiKeyAuth("OpenAI API key", ["OPENAI_API_KEY"]), oauth: openaiChatGPTOAuth },
        models: models(OPENAI_MODELS),
        api: openaiResponses,
      }),
      env: "OPENAI_API_KEY",
      check: bearer("https://api.openai.com/v1/models"),
      signIn: { label: "Sign in with ChatGPT" },
    },
    {
      provider: createProvider({
        id: "openai-codex",
        name: "OpenAI Codex",
        baseUrl: "https://chatgpt.com/backend-api",
        auth: { oauth: openaiCodexOAuth },
        models: models(OPENAI_CODEX_MODELS),
        api: openaiCodexResponses,
      }),
      env: "",
      // The device code: it is entered on OpenAI's page, on any device.
      signIn: { label: "Sign in with ChatGPT Plus or Pro", method: "device_code" },
    },
    {
      provider: createProvider({
        id: "openrouter",
        name: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        auth: { apiKey: envApiKeyAuth("OpenRouter API key", ["OPENROUTER_API_KEY"]), oauth: openRouterOAuth },
        models: models(OPENROUTER_MODELS),
        api: { "anthropic-messages": anthropicMessages, "openai-completions": openaiCompletions },
      }),
      env: "OPENROUTER_API_KEY",
      // The list of the key itself: OpenRouter's list of models answers anyone.
      check: bearer("https://openrouter.ai/api/v1/key"),
      signIn: { label: "Sign in with OpenRouter" },
      // Hundreds of models: OpenRouter's own names for each maker's newest (`~anthropic/claude-opus-latest`).
      offered: (ids) => ids.filter((id) => id.startsWith("~") && !id.includes(":")),
    },
    // Gemini by an API key of Google AI Studio.
    {
      provider: createProvider({
        id: "google",
        name: "Google Gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        auth: { apiKey: envApiKeyAuth("Gemini API key", ["GEMINI_API_KEY"]) },
        models: models(GOOGLE_MODELS),
        // Loaded at its first request: Google's SDK is 3.5 MB of memory that a host without a Gemini key does not need.
        api: lazyApi(() => import("@earendil-works/pi-ai/api/google-generative-ai")),
      }),
      env: "GEMINI_API_KEY",
      check: (key) => ({
        url: "https://generativelanguage.googleapis.com/v1beta/models",
        headers: { "x-goog-api-key": key },
      }),
    },
    // The Gemini subscription, by a sign-in with a Google client that the owner registers himself (README.md). Its
    // page comes back to the Mac; another device's browser fails to load it, and its address is pasted.
    {
      provider: createProvider({
        id: "google-ai-ultra",
        name: "Google AI Ultra plan",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        auth: { oauth: googleAiUltraOAuth(googleClient) },
        models: models(GOOGLE_AI_ULTRA_MODELS),
        // Loaded at its first request, as Gemini's.
        api: lazyApi(() => import("@earendil-works/pi-ai/api/google-interactions")),
      }),
      env: "",
      signIn: { label: "Sign in with Google", client: true },
    },
    {
      provider: createProvider({
        id: "xai",
        name: "xAI",
        baseUrl: "https://api.x.ai/v1",
        auth: { apiKey: envApiKeyAuth("xAI API key", ["XAI_API_KEY"]), oauth: xaiOAuth },
        models: models(XAI_MODELS),
        api: openaiResponses,
      }),
      env: "XAI_API_KEY",
      check: bearer("https://api.x.ai/v1/models"),
      signIn: { label: "Sign in with SuperGrok or X Premium" },
    },
  ];
}

/**
 * An OpenAI-compatible chat completions endpoint and the ids of its models. Those in `thinking` take an effort, and
 * those in `textOnly` take no pictures.
 */
export type Endpoint = {
  provider: string;
  url: string;
  models: string[];
  thinking?: string[];
  cheap?: string[];
  textOnly?: string[];
};

/**
 * A provider of OpenAI-compatible endpoints, which is what the tests' fake provider is: always connected, and not in
 * Settings. Its models in `cheap` cost less than the others, which makes one of them the titles' model.
 */
function endpoint({ provider, url, models: ids, thinking, cheap, textOnly }: Endpoint): Provider {
  const list = ids.map((id): PiModel<"openai-completions"> => {
    const price = cheap?.includes(id) === true ? 0.1 : 1;
    return {
      id,
      name: id,
      api: "openai-completions",
      provider,
      baseUrl: url,
      reasoning: thinking?.includes(id) === true,
      input: textOnly?.includes(id) === true ? ["text"] : ["text", "image"],
      cost: { input: price, output: price, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 32_000,
    };
  });
  const auth = { apiKey: { name: provider, resolve: async () => ({ auth: { apiKey: "none" } }) } };
  return createProvider({ id: provider, baseUrl: url, auth, models: list, api: openaiCompletions });
}

/**
 * Writes a file whole, `0600`, synced, and renamed over the one before, and syncs the rename: a reader finds the old
 * file or the new one, and after a crash of the system the new one is there once this has returned. A refreshed
 * sign-in must not be lost: its provider may no longer take the refresh token before it.
 */
function writeWhole(path: string, text: string) {
  const next = `${path}.new`;
  rmSync(next, { force: true });
  // With node:fs, because Bun.write ignores `mode`. `wx`: the file is new, whatever was there.
  const file = openSync(next, "wx", 0o600);
  try {
    writeFileSync(file, text);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(next, path);
  const folder = openSync(dirname(path), "r");
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

/**
 * pi-ai's credential store, in <home>/auth.json: each provider's key or sign-in, in pi-ai's shape. Read at the first
 * use, and written whole after every change. Changes are made one at a time: pi-ai refreshes a sign-in's token inside
 * `modify`, so two requests never both spend a refresh token, and the new token is stored before anyone uses it.
 * `all` is the credentials, and `changed` is called after each change.
 */
function fileCredentials(path: string, changed: () => void) {
  let kept: Map<string, Credential> | null = null;
  let last: Promise<void> = Promise.resolve();

  /** The credentials, read from the file at the first call. A file that is not slk's makes this throw. */
  function all(): Map<string, Credential> {
    if (kept) return kept;
    const read: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    if (typeof read !== "object" || read === null || Array.isArray(read)) throw new Error(`${path} is not slk's.`);
    // A file that others could read, written by hand or restored, is made the owner's alone.
    if (existsSync(path)) chmodSync(path, 0o600);
    const found = new Map<string, Credential>();
    for (const [id, credential] of Object.entries(read)) {
      const type = (credential as { type?: unknown } | null)?.type;
      if (type !== "api_key" && type !== "oauth") throw new Error(`${path} is not slk's.`);
      found.set(id, credential as Credential);
    }
    kept = found;
    remember(found);
    return found;
  }

  /** Has host/redact.ts take every stored secret out of what the host shows, keeps or logs. */
  function remember(credentials: Map<string, Credential>) {
    const texts: string[] = [];
    for (const credential of credentials.values()) {
      if (credential.type === "api_key") {
        texts.push(String(credential.key ?? ""));
        // A Google client's id and secret.
        for (const value of Object.values(credential.env ?? {})) texts.push(String(value));
      } else {
        texts.push(String(credential.access), String(credential.refresh));
        // The private key that Google binds a sign-in's refresh token to.
        const key = credential.dpopKey as { d?: unknown } | undefined;
        if (typeof key?.d === "string") texts.push(key.d);
      }
    }
    keptSecrets(texts);
  }

  function save(id: string, credential: Credential | undefined) {
    const next = new Map(all());
    if (credential) next.set(id, credential);
    else next.delete(id);
    // The secrets are known to redact before they are anywhere else.
    remember(next);
    writeWhole(path, `${JSON.stringify(Object.fromEntries(next), null, 2)}\n`);
    kept = next;
    changed();
  }

  function queue<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work);
    last = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  const store: CredentialStore = {
    read: async (id) => all().get(id),
    list: async () => [...all()].map(([providerId, { type }]) => ({ providerId, type })),
    // A change that was cancelled while it waited is not made: a sign-in cancelled meanwhile stores nothing.
    modify: (id, change, options) =>
      queue(async () => {
        options?.signal?.throwIfAborted();
        const next = await change(all().get(id));
        if (next !== undefined) save(id, next);
        return all().get(id);
      }),
    delete: (id) => queue(async () => save(id, undefined)),
  };
  /** Settles once every change asked for so far is written: a refreshed token is not lost when the host ends. */
  const written = () => last;
  return { store, all, written };
}

/** What Settings chose, as <home>/settings.json keeps it. Nothing there: the usual choice. */
type Chosen = {
  defaultModel?: Model;
  effort?: Effort;
  titleModel?: Model;
  /** The models offered of each provider whose list was changed. */
  offered?: Record<string, string[]>;
  /** The id of this installation, which Sign in with ChatGPT asks for. Made at its first sign-in. */
  device?: string;
};

/** A sign-in under way: what the user sees of it, and the code it waits for, if it waits for one. */
type Run = {
  step: SignInStep;
  abort: AbortController;
  /** Settles when the sign-in has ended, however. */
  done: Promise<void>;
  waiting: { resolve: (code: string) => void; reject: (reason: unknown) => void } | undefined;
  /** What the user pasted, which the provider's errors may repeat, until the sign-in has ended. */
  pasted: string[];
  /** How it ended, once it has. */
  ended: "signed-in" | "failed" | undefined;
};

/** Has `fetch` send every HTTPS request to `base` instead, as `<base>/<host name><path>`: the tests' fake providers. */
function routeTo(base: string) {
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
      const url = new URL(request.url);
      if (url.protocol !== "https:") return real(request);
      return real(new Request(`${base}/${url.hostname}${url.pathname}${url.search}`, request));
    },
    { preconnect: real.preconnect },
  );
}

/**
 * The providers of a host whose data folder is `home`. `endpoints` are the tests' providers, and `origins` the address
 * of the tests' stand-in for every provider's site: both only under SLK_TEST. Nothing is read before it is asked for.
 */
export function createProviders(home: string, test: { endpoints?: Endpoint[]; origins?: string } = {}) {
  if (test.origins) routeTo(test.origins);
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const credentials = fileCredentials(join(home, "auth.json"), changed);
  // slk's own name for the providers: Google tells apps by it.
  const models: MutableModels = createModels({
    credentials: credentials.store,
    identity: { userAgent: { custom: `slk/${version}` } },
  });
  /** The Google client of the owner's own, if he gave one. */
  function googleClient(): GoogleAiUltraClient | undefined {
    const stored = credentials.all().get(googleClientEntry);
    const env = stored?.type === "api_key" ? stored.env : undefined;
    return env?.clientId && env.clientSecret ? { clientId: env.clientId, clientSecret: env.clientSecret } : undefined;
  }
  const list = offers(() => {
    const client = googleClient();
    if (!client) throw new Error("Add the Google client of your own in Settings first.");
    return client;
  });
  for (const { provider } of list) models.setProvider(provider);
  const extra = (test.endpoints ?? []).map(endpoint);
  for (const provider of extra) models.setProvider(provider);
  const runs = new Map<string, Run>();
  /**
   * The last change asked for of each provider's connection: a key whose check ends after a later key, sign-in or
   * disconnect is not stored.
   */
  const attempts = new Map<string, number>();
  const attempt = (id: string) => {
    const next = (attempts.get(id) ?? 0) + 1;
    attempts.set(id, next);
    return next;
  };

  const settingsPath = join(home, "settings.json");
  let chosen: Chosen | undefined;
  /** What Settings chose, read from the file at the first call. */
  function choices(): Chosen {
    chosen ??= existsSync(settingsPath) ? (JSON.parse(readFileSync(settingsPath, "utf8")) as Chosen) : {};
    return chosen;
  }
  function choose(change: Chosen) {
    const next = { ...choices(), ...change };
    writeWhole(settingsPath, `${JSON.stringify(next, null, 2)}\n`);
    chosen = next;
  }

  function offer(id: string) {
    const found = list.find((one) => one.provider.id === id);
    if (!found) throw new Error("slk has no such provider.");
    return found;
  }

  /** How a provider is connected now, if it is. */
  function connection({ provider, env }: Offer): ProviderState["connection"] {
    const stored = credentials.all().get(provider.id);
    if (stored) return stored.type === "oauth" ? "sign-in" : "key";
    return env !== "" && process.env[env] ? "environment" : null;
  }

  /** The ids of a provider's models that are offered. */
  function offeredIds(one: Offer): string[] {
    const ids = one.provider.getModels().map((model) => String(model.id));
    return choices().offered?.[one.provider.id] ?? one.offered?.(ids) ?? ids;
  }

  const choice = (model: ReturnType<Provider["getModels"]>[number]): ModelChoice => ({
    provider: String(model.provider),
    id: String(model.id),
    name: String(model.name),
    efforts: getSupportedThinkingLevels(model),
    images: model.input.includes("image"),
  });

  /** The models a thread can ask: those offered of every connected provider, in the providers' order. */
  function offered(): ModelChoice[] {
    const choices: ModelChoice[] = [];
    for (const one of list) {
      if (connection(one) === null) continue;
      const ids = new Set(offeredIds(one));
      for (const model of one.provider.getModels()) if (ids.has(String(model.id))) choices.push(choice(model));
    }
    for (const provider of extra) for (const model of provider.getModels()) choices.push(choice(model));
    return choices;
  }

  const same = (a: Model, b: Model) => a.provider === b.provider && a.id === b.id;

  /** The model of a new thread: the one Settings chose, or the usual one, if it is offered; else the first offered. */
  function defaultModel(models: readonly ModelChoice[]): Model | null {
    const wanted = choices().defaultModel ?? usualModel;
    const found = models.find((model) => same(model, wanted)) ?? models[0];
    return found ? { provider: found.provider, id: found.id } : null;
  }

  /**
   * The model that writes the titles: the one Settings chose, if it is offered; else the cheapest offered model of the
   * default model's provider, by pi-ai's prices.
   */
  function titleModel(offeredNow = offered()): Model | null {
    const wanted = choices().titleModel;
    if (wanted && offeredNow.some((model) => same(model, wanted))) return wanted;
    const provider = defaultModel(offeredNow)?.provider;
    let cheapest: { model: Model; price: number } | undefined;
    for (const model of offeredNow) {
      if (model.provider !== provider) continue;
      const cost = models.getModel(model.provider, model.id)!.cost;
      const price = Number(cost.input) + Number(cost.output);
      if (!cheapest || price < cheapest.price) cheapest = { model: { provider: model.provider, id: model.id }, price };
    }
    return cheapest?.model ?? null;
  }

  /** A provider's message without secrets, `extra` among them, and not longer than Settings shows. */
  const clean = (text: string, extra: readonly string[] = []) => {
    const without = redact(text, extra);
    return without.length > maxMessage ? `${without.slice(0, maxMessage)}…` : without;
  };

  /** The parts of what the user pasted, any of which a provider's error may repeat: a code, a state, an address. */
  const partsOf = (pasted: readonly string[]) =>
    pasted
      .flatMap((text) => {
        // As pi-ai's flows read it: an address with a code and a state, `code#state`, a query, or the code alone.
        const value = text.trim();
        const query = (params: URLSearchParams) => ["code", "state"].map((name) => params.get(name) ?? "");
        try {
          return [value, ...query(new URL(value).searchParams)];
        } catch {
          if (value.includes("#")) return [value, ...value.split("#")];
          return [value, ...(value.includes("=") ? query(new URLSearchParams(value)) : [])];
        }
      })
      .flatMap((part) => {
        try {
          return [part, decodeURIComponent(part.replaceAll("+", " ")), decodeURIComponent(part)];
        } catch {
          return [part];
        }
      })
      .filter((part) => part !== "");

  /** Starts a provider's sign-in, which ends an earlier one of it. Its steps are in the settings, as they come. */
  function startSignIn(id: string) {
    const one = offer(id);
    if (!one.signIn) throw new Error(`${one.provider.name} has no sign-in.`);
    if (one.signIn.client && !googleClient()) throw new Error("Add the Google client of your own first.");
    const { method } = one.signIn;
    cancelSignIn(id);
    attempt(id);
    const abort = new AbortController();
    const run: Run = {
      step: {
        url: null,
        instructions: "",
        code: null,
        paste: null,
        notes: [],
        progress: "Starting…",
        error: null,
        expires: Date.now() + signInFor,
      },
      abort,
      done: Promise.resolve(),
      waiting: undefined,
      pasted: [],
      ended: undefined,
    };
    const show = (step: Partial<SignInStep>) => {
      if (runs.get(id) !== run) return;
      run.step = { ...run.step, ...step };
      changed();
    };
    const timer = setTimeout(() => abort.abort(new Error("timeout")), signInFor);
    runs.set(id, run);
    const interaction = {
      signal: abort.signal,
      async prompt(prompt: AuthPrompt): Promise<string> {
        // The way to sign in: the one that works from a phone.
        if (prompt.type === "select") {
          if (method && prompt.options.some((option) => option.id === method)) return method;
          throw new Error(`slk cannot answer "${prompt.message}"`);
        }
        if (prompt.type !== "manual_code") throw new Error(`slk cannot answer "${prompt.message}"`);
        // What the user pastes: the code the provider's page shows, or the address it sent the browser to. A flow
        // whose page can come back to this Mac by itself withdraws the question when it does.
        if (prompt.signal?.aborted || abort.signal.aborted) throw new Error("Login cancelled");
        return new Promise((resolve, reject) => {
          const waiting = { resolve, reject };
          run.waiting = waiting;
          show({ paste: prompt.placeholder ?? "", progress: null });
          prompt.signal?.addEventListener("abort", () => {
            if (run.waiting !== waiting) return;
            run.waiting = undefined;
            show({ paste: null });
            reject(prompt.signal!.reason);
          });
        });
      },
      notify(event: AuthEvent) {
        if (event.type === "auth_url") show({ url: event.url, instructions: event.instructions ?? "", progress: null });
        else if (event.type === "device_code") {
          show({
            url: event.verificationUri,
            code: event.userCode,
            progress: null,
            ...(event.expiresInSeconds !== undefined && { expires: Date.now() + event.expiresInSeconds * 1000 }),
          });
        } else if (event.type === "info") {
          const links = (event.links ?? []).map((link) => ({ text: link.label ?? link.url, url: link.url }));
          show({ notes: [...run.step.notes, { text: event.message, url: null }, ...links] });
        } else show({ progress: event.message });
      },
    };
    const options = {
      agentName: "slk",
      getDeviceId: () => {
        if (!choices().device) choose({ device: randomUUID() });
        return choices().device!;
      },
    };
    run.done = models
      .login(id, "oauth", interaction, options)
      .then(
        () => {
          run.ended = "signed-in";
          if (runs.get(id) !== run) return;
          runs.delete(id);
          changed();
        },
        (error: unknown) => {
          run.ended = "failed";
          const timedOut = abort.signal.reason instanceof Error && abort.signal.reason.message === "timeout";
          // Without the stack that pi-ai's Claude sign-in puts into its message.
          const message = timedOut
            ? "The sign-in took too long. Start it again."
            : errorText(error).replace(/; stack=[\s\S]*/, "");
          // What the sign-in showed is of no more use, and the page's address carries the sign-in's state.
          show({
            error: clean(message, partsOf(run.pasted)),
            url: null,
            code: null,
            instructions: "",
            paste: null,
            progress: null,
          });
        },
      )
      .finally(() => {
        clearTimeout(timer);
        run.pasted = [];
      });
  }

  function cancelSignIn(id: string) {
    const run = runs.get(id);
    if (!run) return;
    runs.delete(id);
    run.abort.abort(new Error("cancelled"));
    changed();
  }

  /** The state of every provider, as Settings shows it. */
  function states(): ProviderState[] {
    return list.map((one) => ({
      id: one.provider.id,
      name: one.provider.name,
      connection: connection(one),
      env: one.env,
      key: one.check !== undefined,
      signIn: one.signIn
        ? { label: one.signIn.label, warning: one.signIn.warning ?? "", client: one.signIn.client === true }
        : null,
      client: one.signIn?.client ? (googleClient()?.clientId ?? null) : null,
      signingIn: runs.get(one.provider.id)?.step ?? null,
      offered: offeredIds(one),
    }));
  }

  return {
    /** pi-ai's models, with the credentials of every provider. */
    models,
    /** Reads the stored keys and sign-ins, and Settings' choices: a file that is not slk's ends the host at its start. */
    load() {
      credentials.all();
      choices();
    },
    offered,
    /** The model that writes the titles, if any provider is connected. */
    titleModel: () => titleModel() ?? undefined,
    /** The name of a provider, as a person knows it, and the environment variable its key is read from. */
    describe(id: string): { name: string; env: string } {
      const found = list.find((one) => one.provider.id === id);
      return found ? { name: found.provider.name, env: found.env } : { name: id, env: "" };
    },
    /** What Settings show: the providers, and the models of new threads and of the titles. */
    settings(): Settings {
      const offeredNow = offered();
      return {
        providers: states(),
        defaultModel: defaultModel(offeredNow),
        effort: choices().effort ?? usualEffort,
        titleModel: titleModel(offeredNow),
        titleAutomatic: choices().titleModel === undefined,
        version,
        home,
      };
    },
    /** Every model of a provider, offered or not, by id and name: for Settings to choose from. */
    catalog(id: string) {
      return offer(id)
        .provider.getModels()
        .map((model) => ({ id: String(model.id), name: String(model.name) }));
    },

    /**
     * Stores a key for a provider, once one request with it was answered. A key the provider refuses is not stored,
     * and the provider's message says why, without the key.
     */
    async saveKey(id: string, key: string) {
      const one = offer(id);
      if (!one.check) throw new Error(`${one.provider.name} takes no key.`);
      const given = key.trim();
      if (given === "") throw new Error("Paste a key.");
      cancelSignIn(id);
      const mine = attempt(id);
      const { url, headers } = one.check(given);
      let response: Response;
      try {
        response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
      } catch (error) {
        throw new Error(clean(`${one.provider.name} could not be reached: ${errorText(error)}`, [given]), {
          cause: error,
        });
      }
      if (!response.ok) {
        const body = (await response.text().catch(() => "")).trim();
        throw new Error(clean(`${one.provider.name} refused the key with ${response.status}: ${body}`, [given]));
      }
      await credentials.store.modify(id, async () => {
        if (attempts.get(id) !== mine) throw new Error("The provider was changed meanwhile: paste the key again.");
        return { type: "api_key", key: given };
      });
    },
    /**
     * Stores the Google client of the owner's own, which the Google AI Ultra plan signs in with: its id and its secret.
     * Both empty forget it.
     */
    async saveClient(id: string, clientId: string, clientSecret: string) {
      const one = offer(id);
      if (!one.signIn?.client) throw new Error(`${one.provider.name} takes no client.`);
      const [given, secret] = [clientId.trim(), clientSecret.trim()];
      const forget = given === "" && secret === "";
      if (!forget && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(given)) {
        throw new Error("A client ID ends in .apps.googleusercontent.com.");
      }
      if (!forget && (secret === "" || /\s/.test(secret))) throw new Error("Paste the client secret.");
      // A sign-in belongs to the client it was made with: another client cannot refresh it.
      cancelSignIn(id);
      attempt(id);
      await models.logout(id);
      if (forget) return credentials.store.delete(googleClientEntry);
      await credentials.store.modify(googleClientEntry, async () => ({
        type: "api_key",
        env: { clientId: given, clientSecret: secret },
      }));
    },
    /** Forgets a provider's stored key or sign-in. A key in the environment is not the host's to forget. */
    async disconnect(id: string) {
      offer(id);
      cancelSignIn(id);
      attempt(id);
      await models.logout(id);
    },
    startSignIn,
    /**
     * Gives the sign-in what the user pasted, and returns when the sign-in has ended. Throws why it failed.
     */
    async signInCode(id: string, code: string) {
      const run = runs.get(id);
      if (!run?.waiting) throw new Error("This sign-in does not wait for a code.");
      const { resolve } = run.waiting;
      run.waiting = undefined;
      run.pasted.push(code);
      run.step = { ...run.step, paste: null, progress: "Checking…" };
      changed();
      resolve(code.trim());
      await run.done;
      if (run.ended === "signed-in") return;
      throw new Error(runs.get(id) === run ? (run.step.error ?? "The sign-in failed.") : "The sign-in was cancelled.");
    },
    cancelSignIn: (id: string) => {
      offer(id);
      cancelSignIn(id);
    },

    /**
     * Changes what Settings chose: the model and the effort of new threads, the model of the titles (`null`: the
     * cheapest of the default's provider), and which models of a provider are offered (`null`: the usual ones).
     */
    update(change: {
      defaultModel?: Model;
      effort?: Effort;
      titleModel?: Model | null;
      offered?: { provider: string; models: readonly string[] | null };
    }) {
      const offeredNow = offered();
      const isOffered = (model: Model) => offeredNow.some((one) => same(one, model));
      if (change.defaultModel && !isOffered(change.defaultModel)) throw new Error("That model is not offered.");
      if (change.titleModel && !isOffered(change.titleModel)) throw new Error("That model is not offered.");
      const next: Chosen = {};
      if (change.defaultModel) next.defaultModel = change.defaultModel;
      if (change.effort) next.effort = change.effort;
      if (change.titleModel !== undefined) next.titleModel = change.titleModel ?? undefined;
      if (change.offered) {
        const { provider, models: ids } = change.offered;
        const known = new Set(
          offer(provider)
            .provider.getModels()
            .map((model) => String(model.id)),
        );
        const unknown = ids?.find((id) => !known.has(id));
        if (unknown !== undefined) throw new Error(`No such model: ${unknown.slice(0, 200)}`);
        const all = { ...choices().offered };
        if (ids === null) delete all[provider];
        else all[provider] = [...new Set(ids)];
        next.offered = all;
      }
      choose(next);
      changed();
    },

    /** Calls `listener` after the providers, their connections or Settings' choices changed. Returns what ends that. */
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Ends every sign-in under way, and settles once what was asked of the credentials is written. */
    close() {
      for (const id of [...runs.keys()]) cancelSignIn(id);
      return credentials.written();
    },
  };
}

/** The message of an error, and of what caused it, which is where pi-ai keeps a provider's words. */
function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause === undefined ? "" : `: ${errorText(error.cause)}`;
  return `${error.message}${cause}`;
}

export type Providers = ReturnType<typeof createProviders>;
