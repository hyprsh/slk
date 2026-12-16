// A scripted fake model provider for the tests: an OpenAI-compatible chat completions endpoint on a local port that
// answers each request with the next reply scripted for its model, as a stream of server-sent events, and records the
// requests.

export type Reply = {
  /** The model whose next request gets this reply. Without it, `scripted`. */
  model?: string;
  /**
   * The text, in the chunks it is streamed in. A promise among them is a gate: what follows waits for it. A function
   * is called when its chunk is sent, for a text of that moment (`bun run measure` sends the time).
   */
  chunks: (string | Promise<unknown> | (() => string))[];
  /** Pause before each chunk after the first. */
  everyMs?: number;
  /** Finish with this tool call, or with these, instead of `stop`. */
  tool?: Tool | Tool[];
  /** After the chunks, fail with this error in place of an end: one that the engine does not ask again after. */
  fail?: string;
  /**
   * Answer the request with this HTTP status and an error with `message`, and these `headers` (`Retry-After`), in place
   * of a stream: as a provider does for a rate limit, an overload, a rejected key or a prompt that is too long.
   */
  error?: { status: number; message: string; headers?: Record<string, string> };
  /** After the chunks, cut the connection without an end, as a dropped one is. */
  drop?: boolean;
};

type Tool = { name: string; args: Record<string, unknown> };

const event = (choices: unknown[], extra: Record<string, unknown> = {}) =>
  `data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 0, model: "fake", choices, ...extra })}\n\n`;
const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
  event([{ index: 0, delta, finish_reason: finish }]);

async function* stream(reply: Reply, id: string, done: () => void) {
  yield chunk({ role: "assistant", content: "" });
  for (const [i, content] of reply.chunks.entries()) {
    if (i > 0 && reply.everyMs) await Bun.sleep(reply.everyMs);
    if (typeof content === "string") yield chunk({ content });
    else if (typeof content === "function") yield chunk({ content: content() });
    else await content;
  }
  if (reply.drop) {
    // After what was sent has left: a cut stream loses what it had not sent yet.
    await Bun.sleep(20);
    throw new Error("fake provider: the connection is dropped");
  }
  if (reply.fail !== undefined) {
    yield `data: ${JSON.stringify({ error: { message: reply.fail, type: "invalid_request_error" } })}\n\n`;
    return done();
  }
  const tools = reply.tool === undefined ? [] : [reply.tool].flat();
  for (const [index, tool] of tools.entries()) {
    const call = { index, id: `${id}${index === 0 ? "" : `_${index}`}`, type: "function" };
    yield chunk({ tool_calls: [{ ...call, function: { name: tool.name, arguments: "" } }] });
    yield chunk({ tool_calls: [{ index, function: { arguments: JSON.stringify(tool.args) } }] });
  }
  yield chunk({}, tools.length > 0 ? "tool_calls" : "stop");
  yield event([], { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  yield "data: [DONE]\n\n";
  done();
}

/** A message of a request: its text, or its parts when it has an image. */
export type Message = {
  role: string;
  content: string | null | { type: string; text?: string; image_url?: { url: string } }[];
  /** Of the result of a tool call: the call's id. */
  tool_call_id?: string;
};
/** The body of a request, as far as the tests read it. */
type Recorded = { model?: string; messages: Message[]; tools?: unknown[] };

/**
 * Starts the provider. `url` is the base URL to give an OpenAI client, `script` queues replies, `requests` holds the
 * bodies of the requests received, oldest first, and `answered` those whose reply is sent to its end.
 */
export function startProvider() {
  const replies: Reply[] = [];
  const requests: Recorded[] = [];
  const answered: Recorded[] = [];
  let calls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // Not Bun's development mode, which prints the error of a stream that is cut (`drop`).
    development: false,
    routes: {
      "/v1/chat/completions": {
        POST: async (request) => {
          const body = (await request.json()) as Recorded;
          requests.push(body);
          // Each model has its own queue: a thread's next reply and the title of another one are asked for at once.
          const index = replies.findIndex((reply) => (reply.model ?? "scripted") === (body.model ?? "scripted"));
          const [reply] = index < 0 ? [] : replies.splice(index, 1);
          if (!reply) return Response.json({ error: { message: "fake provider: no reply scripted" } }, { status: 500 });
          if (reply.error) {
            const { status, message, headers } = reply.error;
            return Response.json({ error: { message, type: "error", code: null } }, { status, headers });
          }
          const events = stream(reply, `call_${++calls}`, () => void answered.push(body));
          return new Response(events, { headers: { "content-type": "text/event-stream" } });
        },
      },
    },
    fetch: () => new Response("Not found", { status: 404 }),
  });
  return {
    url: `http://127.0.0.1:${server.port}/v1`,
    script: (...scripted: Reply[]) => void replies.push(...scripted),
    requests,
    answered,
    stop: () => server.stop(true),
  };
}
