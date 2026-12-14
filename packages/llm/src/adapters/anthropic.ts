/** Anthropic Messages API adapter (Claude). */
import type { ChatMessage, GenerateResult, ProviderAdapter, ProviderRequest, StreamChunk, ToolCall } from "../types";
import { ProviderError } from "../types";
import { sseData } from "../sse";
import { postJson, safeJsonParse } from "./http";

export interface AnthropicOptions {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
}

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

function toAnthropic(messages: ChatMessage[]): { system: string; messages: Array<{ role: "user" | "assistant"; content: Block[] }> } {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const out: Array<{ role: "user" | "assistant"; content: Block[] }> = [];
  const push = (role: "user" | "assistant", block: Block) => {
    const last = out[out.length - 1];
    // Anthropic requires alternating roles: merge consecutive same-role turns.
    if (last && last.role === role) last.content.push(block);
    else out.push({ role, content: [block] });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") push("user", { type: "text", text: m.content });
    else if (m.role === "tool") push("user", { type: "tool_result", tool_use_id: m.toolCallId, content: m.content });
    else {
      if (m.content) push("assistant", { type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) push("assistant", { type: "tool_use", id: c.id, name: c.name, input: c.arguments });
    }
  }
  return { system, messages: out };
}

function finish(reason: string | undefined): GenerateResult["finishReason"] {
  if (reason === "end_turn" || reason === "stop_sequence") return "stop";
  if (reason === "tool_use") return "tool_calls";
  if (reason === "max_tokens") return "length";
  return "other";
}

export function anthropic(opts: AnthropicOptions): ProviderAdapter {
  const base = (opts.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const headers = { "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01" };

  const body = (req: ProviderRequest, stream: boolean) => {
    const { system, messages } = toAnthropic(req.messages);
    return {
      model: req.model,
      max_tokens: req.maxTokens ?? 2048,
      temperature: req.temperature ?? 0.2,
      system: req.json ? `${system}\n\nReply with a single JSON object and nothing else.` : system,
      messages,
      ...(req.tools?.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
      ...(stream ? { stream: true } : {}),
    };
  };

  return {
    name: "anthropic",

    async generate(req) {
      const res = await postJson("anthropic", `${base}/v1/messages`, headers, body(req, false), { timeoutMs, signal: req.signal });
      const data = (await res.json()) as { content: Block[]; stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number } };
      const text = data.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      const toolCalls: ToolCall[] = data.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, arguments: b.input }] : []));
      return {
        text,
        toolCalls,
        usage: { inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 },
        provider: "anthropic",
        model: req.model,
        finishReason: finish(data.stop_reason),
      };
    },

    async *stream(req): AsyncIterable<StreamChunk> {
      const res = await postJson("anthropic", `${base}/v1/messages`, headers, body(req, true), { timeoutMs, signal: req.signal });
      let text = "";
      let stop: string | undefined;
      const usage = { inputTokens: 0, outputTokens: 0 };
      const tools = new Map<number, { id: string; name: string; json: string }>();
      for await (const { data } of sseData(res.body!)) {
        const ev = safeJsonParse(data) as {
          type?: string;
          index?: number;
          message?: { usage?: { input_tokens?: number } };
          content_block?: { type: string; id?: string; name?: string };
          delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
          usage?: { output_tokens?: number };
        };
        switch (ev.type) {
          case "message_start":
            usage.inputTokens = ev.message?.usage?.input_tokens ?? 0;
            break;
          case "content_block_start":
            if (ev.content_block?.type === "tool_use") tools.set(ev.index ?? 0, { id: ev.content_block.id ?? "", name: ev.content_block.name ?? "", json: "" });
            break;
          case "content_block_delta":
            if (ev.delta?.type === "text_delta" && ev.delta.text) {
              text += ev.delta.text;
              yield { type: "text", text: ev.delta.text };
            } else if (ev.delta?.type === "input_json_delta") {
              const t = tools.get(ev.index ?? 0);
              if (t) t.json += ev.delta.partial_json ?? "";
            }
            break;
          case "message_delta":
            stop = ev.delta?.stop_reason;
            usage.outputTokens = ev.usage?.output_tokens ?? usage.outputTokens;
            break;
          case "error":
            throw new ProviderError(`anthropic stream error: ${data}`, "anthropic", null, true);
        }
      }
      const toolCalls = [...tools.values()].map((t) => ({ id: t.id, name: t.name, arguments: safeJsonParse(t.json) }));
      yield { type: "done", result: { text, toolCalls, usage, provider: "anthropic", model: req.model, finishReason: finish(stop) } };
    },

    async embed() {
      throw new ProviderError("anthropic does not offer an embeddings API; map the embed alias to another provider", "anthropic", null, false);
    },
  };
}
