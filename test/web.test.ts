// What `web_search` and `web_fetch` add to the request of each provider (host/web.ts): the
// provider's own tools, in the shape its API takes. The requests themselves are tested in test/tools.test.ts.
import { expect, test } from "bun:test";
import { withWebTools } from "../host/web.ts";

const tools = (provider: string, api: string, kind: "search" | "fetch") =>
  withWebTools(provider, api, kind, { model: "m" }).tools;

// A search may read a page too, where the results are not enough, as for what changes by the hour.
test("each provider gets its own tools to search and to read a page", () => {
  expect(tools("anthropic", "anthropic-messages", "search")).toEqual([
    { type: "web_search_20250305", name: "web_search", max_uses: 5 },
    { type: "web_fetch_20250910", name: "web_fetch", max_uses: 2, max_content_tokens: 50_000 },
  ]);
  expect(tools("anthropic", "anthropic-messages", "fetch")).toEqual([
    { type: "web_fetch_20250910", name: "web_fetch", max_uses: 2, max_content_tokens: 50_000 },
  ]);
  for (const kind of ["search", "fetch"] as const) {
    expect(tools("openai", "openai-responses", kind)).toEqual([{ type: "web_search" }]);
    expect(tools("openai-codex", "openai-codex-responses", kind)).toEqual([
      { type: "web_search", external_web_access: true },
    ]);
  }
  expect(tools("google-ai-ultra", "google-interactions", "search")).toEqual([
    { type: "google_search" },
    { type: "url_context" },
  ]);
  expect(tools("google-ai-ultra", "google-interactions", "fetch")).toEqual([{ type: "url_context" }]);
  expect(tools("xai", "openai-responses", "search")).toEqual([{ type: "web_search" }, { type: "x_search" }]);
  expect(tools("xai", "openai-responses", "fetch")).toEqual([{ type: "web_search" }]);
  // OpenRouter's own, whichever API its model speaks.
  for (const api of ["openai-completions", "anthropic-messages"]) {
    expect(tools("openrouter", api, "search")).toEqual([
      { type: "openrouter:web_search" },
      { type: "openrouter:web_fetch" },
    ]);
    expect(tools("openrouter", api, "fetch")).toEqual([{ type: "openrouter:web_fetch" }]);
  }
});

test("Gemini's tools go in the SDK's config, which keeps the abort signal", () => {
  const abortSignal = new AbortController().signal;
  const payload = { model: "gemini", contents: [], config: { abortSignal, systemInstruction: "x" } };
  const search = withWebTools("google", "google-generative-ai", "search", payload);
  expect(search.config).toEqual({
    abortSignal,
    systemInstruction: "x",
    tools: [{ googleSearch: {} }, { urlContext: {} }],
  });
  expect(search.config!.abortSignal).toBe(abortSignal);
  expect(withWebTools("google", "google-generative-ai", "fetch", payload).config!.tools).toEqual([{ urlContext: {} }]);
});

test("an API without tools of the web is refused", () => {
  expect(() => tools("other", "bedrock-converse-stream", "search")).toThrow("The web is not available");
  // Chat completions are OpenRouter's alone: another provider's endpoint would not know its tools.
  expect(() => tools("other", "openai-completions", "fetch")).toThrow("The web is not available");
});
