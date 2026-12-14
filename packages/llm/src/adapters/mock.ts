/**
 * A scripted provider for tests: each call is answered by a handler, so tests
 * can check fallback, retries and tool loops without network or keys.
 */
import type { GenerateResult, ProviderAdapter, ProviderRequest, StreamChunk } from "../types";

export type MockHandler = (req: ProviderRequest, callIndex: number) => Partial<GenerateResult> | Promise<Partial<GenerateResult>>;

export function mock(name: string, handler: MockHandler, embedDims = 8): ProviderAdapter & { calls: ProviderRequest[] } {
  const calls: ProviderRequest[] = [];
  const generate = async (req: ProviderRequest): Promise<GenerateResult> => {
    calls.push(req);
    const r = await handler(req, calls.length - 1);
    const toolCalls = r.toolCalls ?? [];
    return {
      text: r.text ?? "",
      toolCalls,
      usage: r.usage ?? { inputTokens: 10, outputTokens: 5 },
      provider: name,
      model: req.model,
      finishReason: r.finishReason ?? (toolCalls.length ? "tool_calls" : "stop"),
    };
  };
  return {
    name,
    calls,
    generate,
    async *stream(req): AsyncIterable<StreamChunk> {
      const result = await generate(req);
      for (const word of result.text.split(/(?<= )/)) if (word) yield { type: "text", text: word };
      yield { type: "done", result };
    },
    async embed(_model, texts) {
      // Deterministic pseudo-embeddings: same text -> same vector.
      const vectors = texts.map((t) => {
        const v = new Array<number>(embedDims).fill(0);
        for (let i = 0; i < t.length; i++) v[i % embedDims]! += t.charCodeAt(i) / 1000;
        return v;
      });
      return { vectors, usage: { inputTokens: texts.join(" ").length / 4, outputTokens: 0 } };
    },
  };
}
