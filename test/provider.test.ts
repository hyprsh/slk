import { afterAll, expect, test } from "bun:test";
import { startProvider } from "./provider.ts";

const provider = startProvider();
afterAll(() => provider.stop());

/** Posts a chat completion. Returns the pieces the response arrived in and the choice of each event in it. */
async function complete() {
  const response = await fetch(`${provider.url}/chat/completions`, { method: "POST", body: "{}" });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const pieces = await Array.fromAsync(response.body!.pipeThrough(new TextDecoderStream()));
  const events = pieces.join("").trimEnd().split("\n\n");
  expect(events.pop()).toBe("data: [DONE]");
  return { pieces, choices: events.map((event) => JSON.parse(event.replace(/^data: /, "")).choices[0]) };
}

test("streams the scripted chunks at the scripted interval", async () => {
  provider.script({ chunks: ["Hel", "lo", "!"], everyMs: 20 });
  const start = performance.now();
  const { pieces, choices } = await complete();
  expect(performance.now() - start).toBeGreaterThan(30);
  // Streamed, not sent in one piece at the end.
  expect(pieces.length).toBeGreaterThan(1);
  expect(choices.map((choice) => choice?.delta.content ?? "").join("")).toBe("Hello!");
  expect(choices.map((choice) => choice?.finish_reason).filter(Boolean)).toEqual(["stop"]);
});

test("finishes with the scripted tool call", async () => {
  provider.script({ chunks: ["Reading."], tool: { name: "read", args: { path: "a.txt" } } });
  const { choices } = await complete();
  const calls = choices.flatMap((choice) => choice?.delta.tool_calls ?? []);
  expect(calls[0].function.name).toBe("read");
  expect(JSON.parse(calls.map((call) => call.function.arguments).join(""))).toEqual({ path: "a.txt" });
  expect(choices.map((choice) => choice?.finish_reason).filter(Boolean)).toEqual(["tool_calls"]);
});

test("answers 500 when no reply is scripted", async () => {
  const response = await fetch(`${provider.url}/chat/completions`, { method: "POST", body: "{}" });
  expect(response.status).toBe(500);
});
