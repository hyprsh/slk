// A stand-in for the sites of the real providers and of their sign-ins, for the tests of host/providers.ts: the host,
// under SLK_TEST, sends every HTTPS request here, as `<address>/<host name><path>` (SLK_TEST_ORIGINS). It checks
// keys, answers Anthropic's and Gemini's APIs, signs in by a copied code (Claude), by a device code (xAI, Codex) and by a page that comes back to the Mac
// (OpenRouter), refreshes tokens, and answers Anthropic's messages API. Nothing of it reaches a real provider.

/** A JSON Web Token without a signature that anyone checks, holding `claims`: Codex's tokens carry its account. */
const jwt = (claims: object) =>
  `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2lnbmF0dXJlLW9mLXRoZS10ZXN0`;

/** A request the stand-in got: its host name and path, its headers that carry credentials, and its body. */
type Got = {
  path: string;
  authorization: string | null;
  apiKey: string | null;
  body: string;
  userAgent: string | null;
};

/** Anthropic's stream of a message whose text is `text`. */
function anthropicStream(text: string) {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_test",
        type: "message",
        role: "assistant",
        content: [],
        model: "claude-opus-5-5",
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

/**
 * Starts the stand-in. `keys` are the API keys each provider takes; a request with another is refused with a message
 * that repeats it, as some providers do. `claude` is the sign-in by copied code: the code the page shows, the tokens
 * it gives and those a refresh gives, each refresh new ones, and how long a token lasts. `devices` are the device
 * sign-ins, which wait until `approve`. `messages` scripts the answers of Anthropic's messages API, a text or an error.
 */
export function startAccounts() {
  const got: Got[] = [];
  const keys = new Set<string>();
  let refreshes = 0;
  const claude = {
    code: "claude-code-from-the-page",
    access: "sk-ant-oat01-access-token-of-the-sign-in-0001",
    refresh: "sk-ant-ort01-refresh-token-of-the-sign-in-0001",
    /** The lifetime of the tokens, in seconds: under 5 minutes, pi-ai refreshes before the next request. */
    expiresIn: 3600,
  };
  const approved = new Set<string>();
  /**
   * Google: the client of the owner's own that its token endpoint takes, the code its page gives, and the nonce the
   * sign-in asked for, which the ID token must carry.
   */
  const google = {
    clientId: "1234-test.apps.googleusercontent.com",
    clientSecret: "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t",
    code: "google-code-from-the-page",
    nonce: "",
  };
  /** While true, Claude's tokens are not answered: a sign-in waits for its exchange. */
  const hold = { tokens: false };
  const messages: ({ text: string } | { status: number; message: string })[] = [];

  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const refuse = (key: string | null) =>
    json({ error: { type: "authentication_error", message: `Incorrect API key provided: ${key}` } }, 401);
  const bearer = (request: Request) => request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    development: false,
    async fetch(request) {
      const url = new URL(request.url);
      const body = await request.text();
      got.push({
        path: url.pathname,
        authorization: request.headers.get("authorization"),
        apiKey: request.headers.get("x-api-key"),
        body,
        userAgent: request.headers.get("user-agent"),
      });
      const form = () => new URLSearchParams(body);
      switch (url.pathname) {
        // The checks of a key.
        case "/api.anthropic.com/v1/models": {
          const key = request.headers.get("x-api-key");
          return key && keys.has(key) ? json({ data: [] }) : refuse(key);
        }
        case "/generativelanguage.googleapis.com/v1beta/models": {
          const key = request.headers.get("x-goog-api-key");
          return key && keys.has(key) ? json({ models: [] }) : refuse(key);
        }
        case "/api.openai.com/v1/models":
        case "/api.x.ai/v1/models":
        case "/openrouter.ai/api/v1/key": {
          const key = bearer(request);
          return key && keys.has(key) ? json({ data: {} }) : refuse(key);
        }
        // Claude: the copied code for tokens, and a refresh token for new ones.
        case "/platform.claude.com/v1/oauth/token": {
          while (hold.tokens) await Bun.sleep(5);
          const asked = JSON.parse(body) as { grant_type: string; code?: string; refresh_token?: string };
          if (asked.grant_type === "authorization_code" && asked.code === claude.code) {
            return json({ access_token: claude.access, refresh_token: claude.refresh, expires_in: claude.expiresIn });
          }
          if (asked.grant_type === "refresh_token" && asked.refresh_token === claude.refresh) {
            refreshes += 1;
            claude.access = `sk-ant-oat01-access-token-of-a-refresh-${String(refreshes).padStart(4, "0")}`;
            claude.refresh = `sk-ant-ort01-refresh-token-of-a-refresh-${String(refreshes).padStart(4, "0")}`;
            claude.expiresIn = 3600;
            return json({ access_token: claude.access, refresh_token: claude.refresh, expires_in: 3600 });
          }
          return json(
            { error: "invalid_grant", error_description: `Unknown ${asked.code ?? asked.refresh_token}` },
            400,
          );
        }
        // xAI: a device code, then its tokens once approved.
        case "/auth.x.ai/oauth2/device/code":
          return json({
            device_code: "xai-device",
            user_code: "XAI-CODE",
            verification_uri: "https://accounts.x.ai/device",
            expires_in: 600,
            interval: 1,
          });
        case "/auth.x.ai/oauth2/token":
          if (!approved.has("xai")) return json({ error: "authorization_pending" }, 400);
          return json({
            access_token: "xai-access-token-0001",
            refresh_token: "xai-refresh-token-0001",
            expires_in: 3600,
          });
        // Codex: a device code, then an authorization code and its verifier, then tokens for those.
        case "/auth.openai.com/api/accounts/deviceauth/usercode":
          return json({ device_auth_id: "codex-device", user_code: "CODEX-CODE", interval: "1" });
        case "/auth.openai.com/api/accounts/deviceauth/token":
          if (!approved.has("openai-codex")) return json({ error: { code: "deviceauth_authorization_pending" } }, 400);
          return json({ authorization_code: "codex-authorization", code_verifier: "codex-verifier" });
        case "/auth.openai.com/oauth/token":
          if (form().get("code") !== "codex-authorization") return json({ error: "invalid_grant" }, 400);
          return json({
            access_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "account-1" } }),
            refresh_token: "codex-refresh-token-0001",
            expires_in: 3600,
          });
        // Google: tokens for the code its page sent back, to the owner's client, with a proof of the sign-in's key.
        case "/oauth2.googleapis.com/token": {
          const asked = form();
          if (asked.get("client_id") !== google.clientId || asked.get("client_secret") !== google.clientSecret) {
            return json({ error: "invalid_client", error_description: `Unknown ${asked.get("client_secret")}` }, 401);
          }
          if (!request.headers.get("dpop") || asked.get("code") !== google.code) {
            return json({ error: "invalid_grant", error_description: "Bad code" }, 400);
          }
          const now = Math.floor(Date.now() / 1000);
          return json({
            access_token: "ya29.google-access-token-0001",
            refresh_token: "1//google-refresh-token-0001",
            expires_in: 3599,
            scope: "openid email profile https://www.googleapis.com/auth/generative-language.peruserquota",
            id_token: jwt({
              iss: "https://accounts.google.com",
              aud: google.clientId,
              nonce: google.nonce,
              exp: now + 3600,
            }),
          });
        }
        // OpenRouter: a key for the code its page sent back.
        case "/openrouter.ai/api/v1/auth/keys": {
          const asked = JSON.parse(body) as { code: string };
          if (asked.code !== "openrouter-code") return json({ error: { message: "Invalid code" } }, 400);
          return json({ key: "sk-or-v1-key-of-the-sign-in-0001" });
        }
        // Anthropic's messages API, for a key or a token that is current.
        case "/api.anthropic.com/v1/messages": {
          const token = bearer(request) ?? request.headers.get("x-api-key");
          if (token !== claude.access && !(token && keys.has(token))) return refuse(token);
          const next = messages.shift() ?? { text: "Hi." };
          if ("status" in next) {
            return json({ type: "error", error: { type: "authentication_error", message: next.message } }, next.status);
          }
          return new Response(anthropicStream(next.text), { headers: { "content-type": "text/event-stream" } });
        }
      }
      // Gemini's API, which streams a message for a key that is right.
      if (/^\/generativelanguage\.googleapis\.com\/v1beta\/models\/[\w.-]+:streamGenerateContent$/.test(url.pathname)) {
        const key = request.headers.get("x-goog-api-key");
        if (!key || !keys.has(key)) return refuse(key);
        const answer = {
          candidates: [
            { content: { role: "model", parts: [{ text: "Hello from Gemini." }] }, finishReason: "STOP", index: 0 },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
        };
        return new Response(`data: ${JSON.stringify(answer)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return json({ error: `the stand-in has no ${url.pathname}` }, 404);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    got,
    keys,
    claude,
    google,
    messages,
    refreshes: () => refreshes,
    get holdTokens() {
      return hold.tokens;
    },
    set holdTokens(value: boolean) {
      hold.tokens = value;
    },
    approve: (provider: string) => void approved.add(provider),
    stop: () => server.stop(true),
  };
}
