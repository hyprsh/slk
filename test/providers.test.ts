// Providers and Settings: which providers there are and how each is connected, a key that
// is checked before it is stored, the sign-ins by a copied code, a device code and a page that comes back, a token
// that is refreshed and written back, Settings' choices, and that no key or token leaves the host. Through a client on
// the host's WebSocket, from source and against both executables, with the stand-in of test/accounts.ts for the sites
// of the providers: the host sends every HTTPS request there, so nothing reaches a real one.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ModelChoice, ProviderState, Settings } from "../host/contract.ts";
import { startAccounts } from "./accounts.ts";
import { start } from "./engine.ts";
import { until, when } from "./host.ts";

/** A host with the stand-in of the providers' sites, and a key in the environment for `env`. */
async function withAccounts(env: Record<string, string> = {}, options: { folder?: string; title?: boolean } = {}) {
  const accounts = startAccounts();
  const host = await start({ ...options, env: { SLK_TEST_ORIGINS: accounts.url, ...env } });
  const dispose = host[Symbol.asyncDispose].bind(host);
  return Object.assign(host, {
    accounts,
    /** A provider's state as the host sent it last. */
    state: (id: string) => host.sync.settings.get()!.providers.find((one) => one.id === id)!,
    /** Waits until the settings the host sent are as `done` wants them. */
    settled: (done: (settings: Settings) => boolean) =>
      until(
        () => host.sync.settings.get()!,
        (settings) => done(settings),
      ),
    async [Symbol.asyncDispose]() {
      await dispose();
      await accounts.stop();
    },
  });
}

const providerOf = (settings: Settings, id: string) => settings.providers.find((one) => one.id === id)!;
const ids = (models: readonly ModelChoice[]) => models.map((model) => `${model.provider}/${model.id}`);

test("the providers, how each is connected, and the models offered of those that are", async () => {
  await using host = await withAccounts({ OPENROUTER_API_KEY: "sk-or-v1-key-of-the-environment-0001" });
  const settings = host.sync.settings.get()!;
  expect(settings.providers.map((one) => [one.id, one.name, one.connection, one.env, one.key])).toEqual([
    ["anthropic", "Anthropic", null, "ANTHROPIC_API_KEY", true],
    ["openai", "OpenAI", null, "OPENAI_API_KEY", true],
    ["openai-codex", "OpenAI Codex", null, "", false],
    ["openrouter", "OpenRouter", "environment", "OPENROUTER_API_KEY", true],
    ["google", "Google Gemini", null, "GEMINI_API_KEY", true],
    ["google-ai-ultra", "Google AI Ultra plan", null, "", false],
    ["xai", "xAI", null, "XAI_API_KEY", true],
  ]);
  // Claude's sign-in says what it risks before it starts.
  expect(providerOf(settings, "anthropic").signIn).toEqual({
    label: "Sign in with Claude",
    warning: expect.stringContaining("may be against Anthropic's terms"),
    client: false,
  });
  // Google's subscription needs a client of the owner's own, and Gemini's key no sign-in.
  expect(providerOf(settings, "google-ai-ultra")).toMatchObject({
    signIn: { label: "Sign in with Google", client: true },
    client: null,
  });
  expect(providerOf(settings, "google").signIn).toBe(null);
  expect(settings.providers.every((one) => one.signingIn === null)).toBe(true);
  // OpenRouter offers its own names for each maker's newest models, of its hundreds; then the tests' provider.
  const models = host.sync.models.get();
  const openrouter = models.filter((model) => model.provider === "openrouter");
  expect(openrouter.length).toBeGreaterThan(5);
  expect(openrouter.length).toBeLessThan(40);
  expect(openrouter.every((model) => model.id.startsWith("~"))).toBe(true);
  expect(ids(models)).toContain("openrouter/~anthropic/claude-opus-latest");
  expect(ids(models).slice(-3)).toEqual(["fake/scripted", "fake/title", "fake/thinking"]);
  // Anthropic is not connected, so a new thread gets the first model offered, with the usual effort.
  expect(settings).toMatchObject({
    defaultModel: { provider: models[0]!.provider, id: models[0]!.id },
    effort: "medium",
    titleAutomatic: true,
  });
  // Every model of a provider can be chosen from, offered or not.
  const catalog = (await host.sync.request("providerModels", { provider: "openrouter" })) as {
    id: string;
    name: string;
  }[];
  expect(catalog.length).toBeGreaterThan(300);
  expect(catalog).toContainEqual({ id: "anthropic/claude-opus-4.5", name: "Anthropic: Claude Opus 4.5" });
});

test("a key is checked before it is stored, and its provider's models are offered to every client at once", async () => {
  await using host = await withAccounts();
  const other = host.client();
  await when(other.status, (status) => status === "connected");
  const wrong = "sk-ant-api03-a-wrong-key-of-the-test-0001";
  const right = "sk-ant-api03-the-right-key-of-the-test-0001";
  host.accounts.keys.add(right);

  // Refused with what the provider says, without the key, and nothing is stored.
  const refused = await host.sync.request("saveKey", { provider: "anthropic", key: wrong }).catch((e: Error) => e);
  expect((refused as Error).message).toBe(
    'Anthropic refused the key with 401: {"error":{"type":"authentication_error","message":"Incorrect API key provided: [redacted]"}}',
  );
  expect(existsSync(join(host.home, "auth.json"))).toBe(false);
  expect(host.sync.models.get().some((model) => model.provider === "anthropic")).toBe(false);

  await host.sync.request("saveKey", { provider: "anthropic", key: ` ${right}\n` });
  // Both clients, and at once: the usual model of a new thread is there now.
  for (const client of [host.sync, other]) {
    await when(client.models, (models) => models.some((model) => model.provider === "anthropic"));
    await until(
      () => client.settings.get()!,
      (settings) => settings.defaultModel?.id === "claude-opus-5-5",
    );
  }
  expect(host.state("anthropic").connection).toBe("key");
  // In the data folder, the key alone, trimmed, which only its owner can read.
  const file = join(host.home, "auth.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ anthropic: { type: "api_key", key: right } });
  expect(
    host.accounts.got.filter((got) => got.path === "/api.anthropic.com/v1/models").map((got) => got.apiKey),
  ).toEqual([wrong, right]);

  // A thread on it asks with the key.
  const thread = await host.thread(await host.project(), { provider: "anthropic", id: "claude-opus-5-5" });
  host.accounts.messages.push({ text: "Hello from Claude." });
  await host.sync.send(thread.id, "Hello");
  expect(await host.row(thread, (row) => row.state === "idle")).toMatchObject({ lastLine: "Hello from Claude." });
  expect(host.accounts.got.findLast((got) => got.path === "/api.anthropic.com/v1/messages")!.apiKey).toBe(right);

  // Disconnected: its models are gone for every client, and so is the key.
  await host.sync.request("disconnect", { provider: "anthropic" });
  await when(other.models, (models) => !models.some((model) => model.provider === "anthropic"));
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
  expect(host.state("anthropic").connection).toBe(null);
});

test("Gemini, by a key, answers through Google's API, which the host loads at its first request", async () => {
  await using host = await withAccounts();
  const key = "AIzaSy-the-gemini-key-of-the-test-0001";
  host.accounts.keys.add(key);
  await host.sync.request("saveKey", { provider: "google", key });
  await when(host.sync.models, (models) => models.some((model) => model.provider === "google"));
  const thread = await host.thread(await host.project(), { provider: "google", id: "gemini-2.5-flash" });
  await host.sync.send(thread.id, "Hello");
  expect(await host.row(thread, (row) => row.state !== "working")).toMatchObject({
    state: "idle",
    lastLine: "Hello from Gemini.",
  });
  // As slk: Google tells apps by their name.
  const asked = host.accounts.got.findLast((got) => got.path.includes(":streamGenerateContent"))!;
  expect(asked.userAgent).toStartWith("slk/");
});

test("Google AI Ultra signs in with the owner's own Google client, and from a phone by pasting the address", async () => {
  await using host = await withAccounts();
  const { google } = host.accounts;
  expect(
    await host.sync.request("signIn", { provider: "google-ai-ultra" }).catch((error: Error) => error.message),
  ).toBe("Add the Google client of your own first.");
  expect(
    await host.sync
      .request("saveClient", { provider: "google-ai-ultra", id: "not a client", secret: "x" })
      .catch((error: Error) => error.message),
  ).toBe("A client ID ends in .apps.googleusercontent.com.");
  await host.sync.request("saveClient", {
    provider: "google-ai-ultra",
    id: google.clientId,
    secret: google.clientSecret,
  });
  await host.settled((settings) => providerOf(settings, "google-ai-ultra").client === google.clientId);

  await host.sync.request("signIn", { provider: "google-ai-ultra" });
  const asked = await host.settled((settings) => providerOf(settings, "google-ai-ultra").signingIn?.paste != null);
  const step = providerOf(asked, "google-ai-ultra").signingIn!;
  const page = new URL(step.url!);
  expect(page.origin + page.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(page.searchParams.get("client_id")).toBe(google.clientId);
  // Google's page sends the browser back to the Mac: on a phone that address does not load, and is pasted.
  const back = new URL(page.searchParams.get("redirect_uri")!);
  expect(back.hostname).toBe("127.0.0.1");
  google.nonce = page.searchParams.get("nonce")!;
  back.searchParams.set("state", page.searchParams.get("state")!);
  back.searchParams.set("code", google.code);
  await host.sync.request("signInCode", { provider: "google-ai-ultra", code: back.href });
  await host.settled((settings) => providerOf(settings, "google-ai-ultra").connection === "sign-in");
  expect(host.sync.models.get().some((model) => model.provider === "google-ai-ultra")).toBe(true);
  const stored = JSON.parse(readFileSync(join(host.home, "auth.json"), "utf8"));
  expect(stored["google-ai-ultra"]).toMatchObject({
    type: "oauth",
    access: "ya29.google-access-token-0001",
    refresh: "1//google-refresh-token-0001",
  });
  expect(stored["google-ai-ultra-client"]).toEqual({
    type: "api_key",
    env: { clientId: google.clientId, clientSecret: google.clientSecret },
  });
  // The client's secret and the sign-in's private key are secrets too: Google's error repeats the secret.
  const sent = JSON.stringify(host.sync.messages);
  expect(sent).not.toContain(google.clientSecret);
  google.clientSecret = "GOCSPX-another-secret";
  await host.sync.request("signIn", { provider: "google-ai-ultra" });
  const again = await host.settled((settings) => providerOf(settings, "google-ai-ultra").signingIn?.paste != null);
  const second = new URL(providerOf(again, "google-ai-ultra").signingIn!.url!);
  const back2 = new URL(second.searchParams.get("redirect_uri")!);
  back2.searchParams.set("state", second.searchParams.get("state")!);
  back2.searchParams.set("code", google.code);
  const refused = await host.sync
    .request("signInCode", { provider: "google-ai-ultra", code: back2.href })
    .catch((error: Error) => error.message);
  expect(refused).toContain("Google sign-in failed: 401 invalid_client Unknown [redacted]");
  expect(JSON.stringify(host.sync.messages)).not.toContain(stored["google-ai-ultra-client"].env.clientSecret);
  expect(JSON.stringify(host.sync.messages)).not.toContain(stored["google-ai-ultra"].dpopKey.d);
  // Another client signs out: a sign-in is the client's it was made with.
  await host.sync.request("cancelSignIn", { provider: "google-ai-ultra" });
  await host.sync.request("saveClient", { provider: "google-ai-ultra", id: google.clientId, secret: "GOCSPX-x" });
  await host.settled((settings) => providerOf(settings, "google-ai-ultra").connection === null);
  // Both empty forget the client.
  await host.sync.request("saveClient", { provider: "google-ai-ultra", id: "", secret: "" });
  await host.settled((settings) => providerOf(settings, "google-ai-ultra").client === null);
});

test("a stored key outlives the host, and wins over the environment's", async () => {
  const right = "sk-or-v1-the-right-key-of-the-test-0001";
  await using first = await withAccounts({ OPENROUTER_API_KEY: "sk-or-v1-key-of-the-environment-0001" });
  expect(first.state("openrouter").connection).toBe("environment");
  first.accounts.keys.add(right);
  await first.sync.request("saveKey", { provider: "openrouter", key: right });
  await first.settled((settings) => providerOf(settings, "openrouter").connection === "key");
  await first.stop({ keep: true });
  await using second = await withAccounts({}, { folder: first.folder });
  expect(second.state("openrouter").connection).toBe("key");
  expect(second.sync.models.get().some((model) => model.provider === "openrouter")).toBe(true);
  // The environment's key is not the host's to remove: without a stored one, it is what connects the provider.
  await second.sync.request("disconnect", { provider: "openrouter" });
  await second.settled((settings) => providerOf(settings, "openrouter").connection === null);
});

test("Claude signs in by a code copied from its page, and a token that expires is refreshed once and kept", async () => {
  await using host = await withAccounts();
  host.accounts.claude.expiresIn = 1;
  await host.sync.request("signIn", { provider: "anthropic" });
  const asked = await host.settled((settings) => providerOf(settings, "anthropic").signingIn?.paste != null);
  const step = providerOf(asked, "anthropic").signingIn!;
  // The page to open, on any device, and what to paste back from it.
  const page = new URL(step.url!);
  expect(page.origin + page.pathname).toBe("https://claude.ai/oauth/authorize");
  expect(page.searchParams.get("redirect_uri")).toBe("https://platform.claude.com/oauth/code/callback");
  expect(step).toMatchObject({ code: null, paste: "code#state", error: null });

  // A code of another sign-in is refused, and the sign-in fails with the provider's words, without the code.
  const state = page.searchParams.get("state")!;
  const failed = await host.sync
    .request("signInCode", { provider: "anthropic", code: `q7z#${state}` })
    .catch((error: Error) => error);
  expect((failed as Error).message).toContain("Token exchange request failed");
  // What was pasted, however short, and the state.
  expect((failed as Error).message).toContain("Unknown [redacted]");
  expect((failed as Error).message).not.toContain("q7z");
  expect((failed as Error).message).not.toContain(state);
  // The failed sign-in no longer shows its page, whose address carries the state.
  expect(host.state("anthropic").signingIn).toMatchObject({ error: (failed as Error).message, url: null, paste: null });
  await host.sync.request("cancelSignIn", { provider: "anthropic" });
  await host.settled((settings) => providerOf(settings, "anthropic").signingIn === null);

  // A code given to a sign-in that is cancelled before it has ended says so.
  await host.sync.request("signIn", { provider: "anthropic" });
  const waiting = await host.settled((settings) => providerOf(settings, "anthropic").signingIn?.paste != null);
  const cancelledState = new URL(providerOf(waiting, "anthropic").signingIn!.url!).searchParams.get("state")!;
  host.accounts.holdTokens = true;
  // Its answer may come before that of the cancel: it is caught at once, not only once the cancel has been answered.
  const given = host.sync
    .request("signInCode", { provider: "anthropic", code: `${host.accounts.claude.code}#${cancelledState}` })
    .catch((error: Error) => error.message);
  await until(
    () => host.accounts.got.filter((got) => got.path === "/platform.claude.com/v1/oauth/token").length,
    (n) => n === 2,
  );
  await host.sync.request("cancelSignIn", { provider: "anthropic" });
  host.accounts.holdTokens = false;
  expect(await given).toBe("The sign-in was cancelled.");
  expect(existsSync(join(host.home, "auth.json"))).toBe(false);

  await host.sync.request("signIn", { provider: "anthropic" });
  const again = await host.settled((settings) => providerOf(settings, "anthropic").signingIn?.paste != null);
  const second = new URL(providerOf(again, "anthropic").signingIn!.url!).searchParams.get("state")!;
  await host.sync.request("signInCode", { provider: "anthropic", code: `${host.accounts.claude.code}#${second}` });
  await host.settled((settings) => providerOf(settings, "anthropic").connection === "sign-in");
  expect(host.state("anthropic").signingIn).toBe(null);
  const file = join(host.home, "auth.json");
  expect(JSON.parse(readFileSync(file, "utf8")).anthropic).toMatchObject({
    type: "oauth",
    access: "sk-ant-oat01-access-token-of-the-sign-in-0001",
    refresh: "sk-ant-ort01-refresh-token-of-the-sign-in-0001",
  });

  // Two threads ask at once with a token that has expired: it is refreshed once, both ask with the new one, and the
  // new tokens are in the file.
  const project = await host.project();
  const claude = { provider: "anthropic", id: "claude-opus-5-5" };
  const threads = [await host.thread(project, claude), await host.thread(project, claude)];
  await Promise.all(threads.map((thread) => host.sync.send(thread.id, "Hello")));
  for (const thread of threads) await host.row(thread, (row) => row.state === "idle");
  expect(host.accounts.refreshes()).toBe(1);
  // Not the titles', which the cheapest model of Anthropic writes.
  const asks = host.accounts.got.filter(
    (got) => got.path === "/api.anthropic.com/v1/messages" && JSON.parse(got.body).model === "claude-opus-5-5",
  );
  expect(asks.map((got) => got.authorization)).toEqual([
    "Bearer sk-ant-oat01-access-token-of-a-refresh-0001",
    "Bearer sk-ant-oat01-access-token-of-a-refresh-0001",
  ]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, "utf8")).anthropic).toMatchObject({
    access: "sk-ant-oat01-access-token-of-a-refresh-0001",
    refresh: "sk-ant-ort01-refresh-token-of-a-refresh-0001",
  });
});

test("a sign-in whose refresh is refused fails the thread as a sign-in to renew, and says so without the token", async () => {
  await using host = await withAccounts();
  const { claude } = host.accounts;
  claude.expiresIn = 1;
  await host.sync.request("signIn", { provider: "anthropic" });
  const asked = await host.settled((settings) => providerOf(settings, "anthropic").signingIn?.paste != null);
  const state = new URL(providerOf(asked, "anthropic").signingIn!.url!).searchParams.get("state")!;
  await host.sync.request("signInCode", { provider: "anthropic", code: `${claude.code}#${state}` });
  await host.settled((settings) => providerOf(settings, "anthropic").connection === "sign-in");
  // The provider no longer knows the refresh token, and repeats it in its error.
  const stored = claude.refresh;
  claude.refresh = "a-refresh-token-of-another-sign-in";
  const thread = await host.thread(await host.project(), { provider: "anthropic", id: "claude-opus-5-5" });
  const watched = await host.watch(thread.id);
  await host.sync.send(thread.id, "Hello");
  expect(await host.row(thread, (row) => row.state === "failed")).toMatchObject({
    failure: { kind: "sign_in", provider: "Anthropic", key: "ANTHROPIC_API_KEY" },
  });
  const detail = await until(
    () => (watched.view.docs as { "pi.live"?: { runFailure?: { detail?: string } } })["pi.live"]?.runFailure?.detail,
    (found) => found !== undefined,
  );
  expect(detail).toStartWith("OAuth refresh failed for anthropic");
  expect(JSON.stringify(host.sync.messages)).not.toContain(stored);
  // It stays connected until it is signed in again or disconnected.
  expect(host.state("anthropic").connection).toBe("sign-in");
});

test("xAI and Codex sign in by a code entered on their page, and a sign-in can be cancelled", async () => {
  await using host = await withAccounts();
  for (const [provider, code] of [
    ["xai", "XAI-CODE"],
    ["openai-codex", "CODEX-CODE"],
  ] as const) {
    await host.sync.request("signIn", { provider });
    const shown = await host.settled((settings) => providerOf(settings, provider).signingIn?.code != null);
    const step = providerOf(shown, provider).signingIn!;
    // Nothing to paste back: the page is told the code, on any device.
    expect(step).toMatchObject({ code, paste: null, error: null });
    expect(step.url).toStartWith("https://");
    host.accounts.approve(provider);
    await host.settled((settings) => providerOf(settings, provider).connection === "sign-in");
  }
  expect(host.sync.models.get().some((model) => model.provider === "xai")).toBe(true);
  expect(host.sync.models.get().some((model) => model.provider === "openai-codex")).toBe(true);
  expect(Object.keys(JSON.parse(readFileSync(join(host.home, "auth.json"), "utf8")))).toEqual(["xai", "openai-codex"]);

  // Cancelled: the sign-in ends, and what was stored stays.
  await host.sync.request("disconnect", { provider: "xai" });
  await host.sync.request("signIn", { provider: "xai" });
  await host.settled((settings) => providerOf(settings, "xai").signingIn?.code != null);
  await host.sync.request("cancelSignIn", { provider: "xai" });
  await host.settled((settings) => providerOf(settings, "xai").signingIn === null);
  await Bun.sleep(1500);
  expect(host.state("xai").connection).toBe(null);
});

test("OpenRouter's sign-in finishes when its page comes back to the Mac, and gives a key", async () => {
  await using host = await withAccounts();
  await host.sync.request("signIn", { provider: "openrouter" });
  const shown = await host.settled((settings) => providerOf(settings, "openrouter").signingIn?.paste != null);
  const back = new URL(new URL(providerOf(shown, "openrouter").signingIn!.url!).searchParams.get("callback_url")!);
  // The browser of the Mac, sent back by OpenRouter's page.
  expect(back.hostname).toBe("127.0.0.1");
  expect((await fetch(`${back}?code=openrouter-code`)).status).toBe(200);
  await host.settled((settings) => providerOf(settings, "openrouter").connection === "sign-in");
  expect(JSON.parse(readFileSync(join(host.home, "auth.json"), "utf8")).openrouter).toMatchObject({
    type: "oauth",
    access: "sk-or-v1-key-of-the-sign-in-0001",
  });
});

test("Settings choose the model and the effort of new threads, the titles' model and the models offered", async () => {
  await using host = await withAccounts({}, { title: true });
  // The cheapest model of the default model's provider writes the titles.
  expect(host.sync.settings.get()!).toMatchObject({
    defaultModel: { provider: "fake", id: "scripted" },
    titleModel: { provider: "fake", id: "title" },
    titleAutomatic: true,
  });
  const update = (args: object) => host.sync.request("updateSettings", args);
  await update({ defaultModel: { provider: "fake", id: "thinking" }, effort: "high" });
  await update({ titleModel: { provider: "fake", id: "scripted" } });
  expect(
    await host.settled((settings) => settings.effort === "high" && settings.titleModel?.id === "scripted"),
  ).toMatchObject({
    defaultModel: { provider: "fake", id: "thinking" },
    titleAutomatic: false,
  });
  // The chosen model writes the title.
  const thread = await host.thread(await host.project());
  host.provider.script({ chunks: ["Hi."] }, { chunks: ["A greeting"] });
  await host.sync.send(thread.id, "Hello");
  await host.row(thread, (row) => row.title === "A greeting");
  expect(host.provider.requests.map((request) => request.model)).toEqual(["scripted", "scripted"]);
  await update({ titleModel: null });
  await host.settled((settings) => settings.titleAutomatic && settings.titleModel?.id === "title");

  // A model that is not offered is refused, and so is one that a provider does not have.
  await expect(update({ defaultModel: { provider: "anthropic", id: "claude-opus-5-5" } })).rejects.toThrow(
    "That model is not offered.",
  );
  await expect(update({ offered: { provider: "openrouter", models: ["no/such-model"] } })).rejects.toThrow(
    "No such model: no/such-model",
  );
  await expect(update({ effort: "most" })).rejects.toThrow("The effort is not one slk knows.");
  await expect(update({ offered: { provider: "nobody", models: null } })).rejects.toThrow("slk has no such provider.");

  // OpenRouter, connected: one more model offered, found among all of its, then the usual ones again.
  host.accounts.keys.add("sk-or-v1-the-right-key-of-the-test-0001");
  await host.sync.request("saveKey", { provider: "openrouter", key: "sk-or-v1-the-right-key-of-the-test-0001" });
  const usual = await when(host.sync.models, (models) => models.some((model) => model.provider === "openrouter"));
  const offered = providerOf(host.sync.settings.get()!, "openrouter").offered;
  await update({ offered: { provider: "openrouter", models: [...offered, "anthropic/claude-opus-4.5"] } });
  await when(host.sync.models, (models) => ids(models).includes("openrouter/anthropic/claude-opus-4.5"));
  await update({ offered: { provider: "openrouter", models: null } });
  expect(ids(await when(host.sync.models, (models) => models.length === usual.length))).toEqual(ids(usual));
  // A thread keeps a model that is no longer offered.
  expect(host.threads()[0]!.model).toEqual({ provider: "fake", id: "scripted" });
});

test("no key or token leaves the host: not in an answer, a message, the database or the log", async () => {
  await using host = await withAccounts();
  const key = "opaque-key-without-a-shape-0001";
  const { claude } = host.accounts;
  // Of no shape that host/redact.ts knows by: only that they are stored can take them out.
  claude.access = "opaque-access-token-of-the-test-0001";
  claude.refresh = "opaque-refresh-token-of-the-test-0001";
  const secrets = [key, claude.access, claude.refresh];
  host.accounts.keys.add(key);
  await host.sync.request("saveKey", { provider: "xai", key });
  await host.sync.request("signIn", { provider: "anthropic" });
  const asked = await host.settled((settings) => providerOf(settings, "anthropic").signingIn?.paste != null);
  const state = new URL(providerOf(asked, "anthropic").signingIn!.url!).searchParams.get("state")!;
  await host.sync.request("signInCode", { provider: "anthropic", code: `${claude.code}#${state}` });
  await host.settled((settings) => providerOf(settings, "anthropic").connection === "sign-in");
  // A provider that repeats them in its error, which the host keeps, shows and logs.
  host.accounts.messages.push({
    status: 401,
    message: `Your token ${claude.access} with ${claude.refresh} and ${key} was refused.`,
  });
  const thread = await host.thread(await host.project(), { provider: "anthropic", id: "claude-opus-5-5" });
  const watched = await host.watch(thread.id);
  await host.sync.send(thread.id, "Hello");
  await host.row(thread, (row) => row.state === "failed");
  const detail = await until(
    () => (watched.view.docs as { "pi.live"?: { runFailure?: { detail?: string } } })["pi.live"]?.runFailure?.detail,
    (found) => found !== undefined,
  );
  expect(detail).toContain("Your token [redacted] with [redacted] and [redacted] was refused.");
  // An answer to a key that is refused.
  const refused = await host.sync
    .request("saveKey", { provider: "openai", key: `${key}-other` })
    .catch((error: Error) => error.message);
  expect(refused).toContain("Incorrect API key provided: [redacted]");
  // A short one too: what the user gave is a secret, however short.
  const short = await host.sync
    .request("saveKey", { provider: "openai", key: "abc123" })
    .catch((error: Error) => error.message);
  expect(short).toContain("Incorrect API key provided: [redacted]");
  expect(short).not.toContain("abc123");

  const { stdout, stderr } = await host.stop({ keep: true });
  const wal = `${host.home}/slk.db-wal`;
  const database = readFileSync(`${host.home}/slk.db`, "latin1") + (existsSync(wal) ? readFileSync(wal, "latin1") : "");
  const everywhere = {
    sent: JSON.stringify(host.sync.messages),
    database,
    log: stdout + stderr,
    refused: String(refused),
  };
  for (const [where, text] of Object.entries(everywhere)) {
    for (const secret of secrets) {
      expect({ where, secret, found: text.includes(secret) }).toEqual({ where, secret, found: false });
    }
  }
  expect(everywhere.sent).toContain("Your token [redacted] with [redacted] and [redacted] was refused.");
});

test("what a request for the providers carries is checked", async () => {
  await using host = await withAccounts();
  const refused = (method: string, args: unknown) =>
    host.sync.request(method, args).then(
      () => "no error",
      (error: Error) => error.message,
    );
  expect(await refused("saveKey", { provider: "anthropic" })).toBe("The key must be a text.");
  expect(await refused("saveKey", { provider: "anthropic", key: "x".repeat(4097) })).toBe(
    "The key is longer than 4096 characters.",
  );
  expect(await refused("saveKey", { provider: "anthropic", key: " " })).toBe("Paste a key.");
  expect(await refused("saveKey", { provider: "openai-codex", key: "a key" })).toBe("OpenAI Codex takes no key.");
  expect(await refused("saveKey", { provider: "nobody", key: "a key" })).toBe("slk has no such provider.");
  expect(await refused("signIn", { provider: "anthropic", key: "a key" })).toBe("Unknown argument: key");
  expect(await refused("signInCode", { provider: "xai", code: "a code" })).toBe(
    "This sign-in does not wait for a code.",
  );
  expect(await refused("updateSettings", { offered: { provider: "openrouter", models: "all" } })).toBe(
    "The models must be a list.",
  );
  expect(await refused("updateSettings", { titleModel: { provider: "fake" } })).toBe("The model must be a text.");
  expect(await refused("providerModels", {})).toBe("The provider must be a text.");
  // None of it changed anything.
  expect(host.sync.settings.get()!.providers.every((one: ProviderState) => one.connection === null)).toBe(true);
});
