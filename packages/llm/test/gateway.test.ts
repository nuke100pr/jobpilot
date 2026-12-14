import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { anthropic, createLLM, mock, openAICompatible, ProviderError, QuotaExceededError, type CallRecord, type LLMConfig } from "../src";

const config = (fast: Array<{ provider: string; model: string }>): LLMConfig => ({
  providers: {},
  retries: 1,
  aliases: {
    fast: fast.map((t) => ({ ...t, inputPer1M: 1, outputPer1M: 2 })),
    smart: fast.map((t) => ({ ...t, inputPer1M: 1, outputPer1M: 2 })),
    embed: [{ provider: "a", model: "e", inputPer1M: 0, outputPer1M: 0 }],
  },
});
const noSleep = async () => {};

describe("gateway", () => {
  it("falls back to the next provider when one is down", async () => {
    const down = mock("a", () => {
      throw new ProviderError("a: HTTP 503", "a", 503, true);
    });
    const up = mock("b", () => ({ text: "hello" }));
    const records: CallRecord[] = [];
    const llm = createLLM({ config: config([{ provider: "a", model: "m1" }, { provider: "b", model: "m2" }]), adapters: { a: down, b: up }, sleep: noSleep, hooks: { onCall: (r) => void records.push(r) } });
    const r = await llm.generate({ model: "fast", messages: [{ role: "user", content: "hi" }] });
    expect(r.text).toBe("hello");
    expect(r.provider).toBe("b");
    expect(down.calls.length).toBe(2); // first try + 1 retry
    expect(records.map((x) => [x.provider, x.ok])).toEqual([["a", false], ["a", false], ["b", true]]);
    expect(records[2]!.costUsd).toBeCloseTo((10 * 1 + 5 * 2) / 1e6);
  });

  it("does not retry a non-retryable error on the same provider", async () => {
    const bad = mock("a", () => {
      throw new ProviderError("a: HTTP 401", "a", 401, false);
    });
    const up = mock("b", () => ({ text: "ok" }));
    const llm = createLLM({ config: config([{ provider: "a", model: "m" }, { provider: "b", model: "m" }]), adapters: { a: bad, b: up }, sleep: noSleep });
    await llm.generate({ model: "fast", messages: [{ role: "user", content: "x" }] });
    expect(bad.calls.length).toBe(1);
  });

  it("blocks calls over quota before any provider is called", async () => {
    const a = mock("a", () => ({ text: "no" }));
    const llm = createLLM({
      config: config([{ provider: "a", model: "m" }]),
      adapters: { a },
      hooks: {
        beforeCall: ({ userId }) => {
          throw new QuotaExceededError(userId!);
        },
      },
    });
    await expect(llm.generate({ model: "fast", userId: "u1", messages: [] })).rejects.toBeInstanceOf(QuotaExceededError);
    expect(a.calls.length).toBe(0);
  });

  it("generateObject validates and retries with the error", async () => {
    const a = mock("a", (_req, i) => ({ text: i === 0 ? '{"score": "high"}' : 'Sure! ```json\n{"score": 87}\n```' }));
    const llm = createLLM({ config: config([{ provider: "a", model: "m" }]), adapters: { a } });
    const out = await llm.generateObject({ model: "fast", messages: [{ role: "user", content: "rate" }], schema: z.object({ score: z.number() }) });
    expect(out).toEqual({ score: 87 });
    expect(a.calls.length).toBe(2);
  });
});

// ---- real HTTP adapters against a fake server ----

let server: Server;
let baseUrl = "";
let lastBody: Record<string, unknown> = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      lastBody = JSON.parse(raw || "{}");
      const stream = lastBody.stream === true;
      if (req.url === "/v1/chat/completions" && !stream) {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "find_applications", arguments: '{"query":"razorpay"}' } }] } }],
            usage: { prompt_tokens: 12, completion_tokens: 7 },
          }),
        );
      } else if (req.url === "/v1/chat/completions" && stream) {
        res.setHeader("content-type", "text/event-stream");
        res.write('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n');
        res.write('data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n');
        res.end("data: [DONE]\n\n");
      } else if (req.url === "/v1/messages") {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            content: [
              { type: "text", text: "Looking it up." },
              { type: "tool_use", id: "t1", name: "list_pending", input: {} },
            ],
            stop_reason: "tool_use",
            usage: { input_tokens: 20, output_tokens: 9 },
          }),
        );
      } else if (req.url === "/v1/embeddings") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }], usage: { prompt_tokens: 4 } }));
      } else if (req.url === "/fail/chat/completions") {
        res.statusCode = 429;
        res.end("slow down");
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("openai-compatible adapter", () => {
  it("maps tool calls and usage", async () => {
    const a = openAICompatible({ name: "groq", baseUrl: `${baseUrl}/v1`, apiKey: "k" });
    const r = await a.generate({ model: "m", messages: [{ role: "user", content: "x" }], tools: [{ name: "find_applications", description: "d", parameters: { type: "object" } }] });
    expect(r.toolCalls).toEqual([{ id: "c1", name: "find_applications", arguments: { query: "razorpay" } }]);
    expect(r.usage).toEqual({ inputTokens: 12, outputTokens: 7 });
    expect((lastBody.tools as unknown[]).length).toBe(1);
  });

  it("streams text chunks", async () => {
    const a = openAICompatible({ name: "groq", baseUrl: `${baseUrl}/v1` });
    const chunks: string[] = [];
    let done;
    for await (const c of a.stream({ model: "m", messages: [{ role: "user", content: "x" }] })) {
      if (c.type === "text") chunks.push(c.text);
      else done = c.result;
    }
    expect(chunks.join("")).toBe("Hello");
    expect(done!.usage).toEqual({ inputTokens: 3, outputTokens: 2 });
  });

  it("orders embeddings by index", async () => {
    const a = openAICompatible({ name: "openai", baseUrl: `${baseUrl}/v1` });
    const r = await a.embed("e", ["a", "b"]);
    expect(r.vectors).toEqual([[1, 0], [0, 1]]);
  });

  it("marks 429 as retryable", async () => {
    const a = openAICompatible({ name: "groq", baseUrl: `${baseUrl}/fail` });
    await expect(a.generate({ model: "m", messages: [] })).rejects.toMatchObject({ status: 429, retryable: true });
  });
});

describe("anthropic adapter", () => {
  it("splits system messages and maps tool use", async () => {
    const a = anthropic({ apiKey: "k", baseUrl: baseUrl });
    const r = await a.generate({
      model: "claude",
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "pending?" },
      ],
    });
    expect(lastBody.system).toBe("be brief");
    expect(r.text).toBe("Looking it up.");
    expect(r.toolCalls[0]).toEqual({ id: "t1", name: "list_pending", arguments: {} });
    expect(r.finishReason).toBe("tool_calls");
  });
});
