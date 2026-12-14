/**
 * One adapter for every provider that speaks the OpenAI Chat Completions
 * format: OpenAI, Groq, Gemini (OpenAI-compatible endpoint), DeepSeek,
 * OpenRouter, Cerebras and a local Ollama. Swapping between them is a
 * base URL and a model name.
 */
import type { ChatMessage, GenerateResult, ProviderAdapter, ProviderRequest, StreamChunk, ToolCall } from "../types";
import { sseData } from "../sse";
import { postJson, safeJsonParse } from "./http";

export interface OpenAICompatibleOptions {
  name: string;
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
}

type OAIMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> }
  | { role: "tool"; tool_call_id: string; content: string };

function toOpenAI(messages: ChatMessage[]): OAIMessage[] {
  return messages.map((m) => {
    switch (m.role) {
      case "assistant":
        return {
          role: "assistant",
          content: m.content || null,
          ...(m.toolCalls?.length
            ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) }
            : {}),
        };
      case "tool":
        return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      default:
        return { role: m.role, content: m.content };
    }
  });
}

function finish(reason: string | null | undefined): GenerateResult["finishReason"] {
  if (reason === "stop") return "stop";
  if (reason === "tool_calls" || reason === "function_call") return "tool_calls";
  if (reason === "length") return "length";
  return "other";
}

export function openAICompatible(opts: OpenAICompatibleOptions): ProviderAdapter {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const headers = { ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}), ...opts.extraHeaders };
  const base = opts.baseUrl.replace(/\/+$/, "");

  const body = (req: ProviderRequest, stream: boolean) => ({
    model: req.model,
    messages: toOpenAI(req.messages),
    temperature: req.temperature ?? 0.2,
    ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
    ...(req.tools?.length
      ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: "auto" }
      : {}),
    ...(req.json ? { response_format: { type: "json_object" } } : {}),
    ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
  });

  return {
    name: opts.name,

    async generate(req) {
      const res = await postJson(opts.name, `${base}/chat/completions`, headers, body(req, false), { timeoutMs, signal: req.signal });
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }; finish_reason?: string }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const choice = data.choices?.[0];
      return {
        text: choice?.message?.content ?? "",
        toolCalls: (choice?.message?.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: safeJsonParse(c.function.arguments) })),
        usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
        provider: opts.name,
        model: req.model,
        finishReason: finish(choice?.finish_reason),
      };
    },

    async *stream(req): AsyncIterable<StreamChunk> {
      const res = await postJson(opts.name, `${base}/chat/completions`, headers, body(req, true), { timeoutMs, signal: req.signal });
      let text = "";
      let finishReason: GenerateResult["finishReason"] = "other";
      const usage = { inputTokens: 0, outputTokens: 0 };
      const partial = new Map<number, { id: string; name: string; args: string }>();
      for await (const { data } of sseData(res.body!)) {
        if (data === "[DONE]") break;
        const chunk = safeJsonParse(data) as {
          choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }> }; finish_reason?: string }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        if (chunk.usage) {
          usage.inputTokens = chunk.usage.prompt_tokens ?? 0;
          usage.outputTokens = chunk.usage.completion_tokens ?? 0;
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.delta?.content) {
          text += choice.delta.content;
          yield { type: "text", text: choice.delta.content };
        }
        for (const tc of choice.delta?.tool_calls ?? []) {
          const cur = partial.get(tc.index) ?? { id: "", name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          partial.set(tc.index, cur);
        }
        if (choice.finish_reason) finishReason = finish(choice.finish_reason);
      }
      const toolCalls: ToolCall[] = [...partial.values()].map((p, i) => ({ id: p.id || `call_${i}`, name: p.name, arguments: safeJsonParse(p.args) }));
      yield { type: "done", result: { text, toolCalls, usage, provider: opts.name, model: req.model, finishReason: toolCalls.length ? "tool_calls" : finishReason } };
    },

    async embed(model, texts, signal) {
      const res = await postJson(opts.name, `${base}/embeddings`, headers, { model, input: texts }, { timeoutMs, signal });
      const data = (await res.json()) as { data: Array<{ embedding: number[]; index: number }>; usage?: { prompt_tokens?: number } };
      const vectors = [...data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      return { vectors, usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: 0 } };
    },
  };
}
