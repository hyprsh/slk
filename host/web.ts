// The web for the agent: what `web_search` and `web_fetch` ask of the thread's own provider, which searches and reads
// pages with tools of its own. Each call is one request of its own, with no tool of slk's and
// one of the provider's, so that what the provider's tool leaves in a reply, which pi-ai drops, never has to be sent
// back: the model of the thread gets the answer as the call's result.

export type WebKind = "search" | "fetch";

/** A request's body, as pi-ai built it for the API, before it is sent. */
type Payload = Record<string, unknown> & { tools?: unknown[]; config?: Record<string, unknown> };

/**
 * The provider's tools for `kind`, added to the body pi-ai built: by the provider where it has tools of its own
 * whatever the API (OpenRouter, xAI), else by the API. Throws for an API that has none. A search may read a page too,
 * where the results are not enough, as for what changes by the hour. OpenAI's and xAI's search reads pages itself, and
 * is what they fetch with; xAI's also searches X.
 */
export function withWebTools(provider: string, api: string, kind: WebKind, payload: Payload): Payload {
  const add = (...tools: unknown[]) => ({ ...payload, tools: [...(payload.tools ?? []), ...tools] });
  /** The search, then the page, or the page alone. */
  const both = (search: unknown, page: unknown) => (kind === "search" ? [search, page] : [page]);
  // And the tests' fake provider (host/main.ts), which speaks chat completions as OpenRouter does.
  if (provider === "openrouter" || provider === "fake")
    return add(...both({ type: "openrouter:web_search" }, { type: "openrouter:web_fetch" }));
  if (provider === "xai") return add({ type: "web_search" }, ...(kind === "search" ? [{ type: "x_search" }] : []));
  switch (api) {
    case "anthropic-messages":
      return add(
        ...both(
          { type: "web_search_20250305", name: "web_search", max_uses: 5 },
          { type: "web_fetch_20250910", name: "web_fetch", max_uses: 2, max_content_tokens: 50_000 },
        ),
      );
    case "openai-responses":
      return add({ type: "web_search" });
    // The ChatGPT backend takes the shape Codex sends: live pages, not its cache.
    case "openai-codex-responses":
      return add({ type: "web_search", external_web_access: true });
    // The tools are in the SDK's config, beside the abort signal.
    case "google-generative-ai": {
      const config = payload.config ?? {};
      const tools = both({ googleSearch: {} }, { urlContext: {} });
      return {
        ...payload,
        config: { ...config, tools: [...((config.tools as unknown[] | undefined) ?? []), ...tools] },
      };
    }
    case "google-interactions":
      return add(...both({ type: "google_search" }, { type: "url_context" }));
  }
  throw new Error(`The web is not available with this model's API (${api}).`);
}

/** The instructions of a call's request. */
export const webPrompt = (kind: WebKind, today: string) =>
  kind === "search"
    ? `Today is ${today}. Search the web and answer the query from what you find: concise and factual, with exact names, numbers and dates. Where the results do not answer it, such as for what changes by the hour, open the best page and read it. Then list every source you used, one per line, as "- title: URL".`
    : `Today is ${today}. Read the web page at the URL and answer the request from that page alone. Keep exact text, code and numbers where they matter. If the page cannot be read, say so and why.`;

/** The user's message of a call's request. */
export const webMessage = (kind: WebKind, args: { query?: string; url?: string; prompt?: string }) =>
  kind === "search"
    ? String(args.query ?? "")
    : `URL: ${String(args.url ?? "")}\n\n${args.prompt?.trim() || "Give the page's main content."}`;
