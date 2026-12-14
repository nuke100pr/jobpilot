/**
 * AWS Bedrock adapter using the Converse API, which gives one request shape
 * for every model family on Bedrock (Claude, Llama, Mistral, Nova...).
 * The AWS SDK is loaded lazily so it is only needed when Bedrock is configured.
 */
import type { ChatMessage, GenerateResult, ProviderAdapter, ProviderRequest, StreamChunk, ToolCall } from "../types";
import { ProviderError } from "../types";

export interface BedrockOptions {
  region: string;
}

type ContentBlock =
  | { text: string }
  | { toolUse: { toolUseId: string; name: string; input: Record<string, unknown> } }
  | { toolResult: { toolUseId: string; content: Array<{ text: string }> } };

function toConverse(messages: ChatMessage[]) {
  const system = messages.filter((m) => m.role === "system").map((m) => ({ text: m.content }));
  const out: Array<{ role: "user" | "assistant"; content: ContentBlock[] }> = [];
  const push = (role: "user" | "assistant", block: ContentBlock) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(block);
    else out.push({ role, content: [block] });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") push("user", { text: m.content });
    else if (m.role === "tool") push("user", { toolResult: { toolUseId: m.toolCallId, content: [{ text: m.content }] } });
    else {
      if (m.content) push("assistant", { text: m.content });
      for (const c of m.toolCalls ?? []) push("assistant", { toolUse: { toolUseId: c.id, name: c.name, input: c.arguments } });
    }
  }
  return { system, messages: out };
}

export function bedrock(opts: BedrockOptions): ProviderAdapter {
  let clientPromise: Promise<{ send: (cmd: unknown) => Promise<unknown>; Converse: new (input: unknown) => unknown }> | null = null;
  const client = () =>
    (clientPromise ??= import("@aws-sdk/client-bedrock-runtime")
      .then((m) => ({ send: (cmd: unknown) => new m.BedrockRuntimeClient({ region: opts.region }).send(cmd as never), Converse: m.ConverseCommand as never }))
      .catch(() => {
        throw new ProviderError("bedrock: install @aws-sdk/client-bedrock-runtime to use Bedrock", "bedrock", null, false);
      }));

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    const { send, Converse } = await client();
    const { system, messages } = toConverse(req.messages);
    let out: {
      output?: { message?: { content?: Array<{ text?: string; toolUse?: { toolUseId: string; name: string; input: Record<string, unknown> } }> } };
      stopReason?: string;
      usage?: { inputTokens?: number; outputTokens?: number };
    };
    try {
      out = (await send(
        new Converse({
          modelId: req.model,
          system: req.json ? [...system, { text: "Reply with a single JSON object and nothing else." }] : system,
          messages,
          inferenceConfig: { temperature: req.temperature ?? 0.2, maxTokens: req.maxTokens ?? 2048 },
          ...(req.tools?.length ? { toolConfig: { tools: req.tools.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.parameters } } })) } } : {}),
        }),
      )) as typeof out;
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number }; message?: string };
      const status = e.$metadata?.httpStatusCode ?? null;
      const retryable = e.name === "ThrottlingException" || (status !== null && status >= 500);
      throw new ProviderError(`bedrock: ${e.message ?? String(err)}`, "bedrock", status, retryable);
    }
    const blocks = out.output?.message?.content ?? [];
    const toolCalls: ToolCall[] = blocks.flatMap((b) => (b.toolUse ? [{ id: b.toolUse.toolUseId, name: b.toolUse.name, arguments: b.toolUse.input }] : []));
    return {
      text: blocks.map((b) => b.text ?? "").join(""),
      toolCalls,
      usage: { inputTokens: out.usage?.inputTokens ?? 0, outputTokens: out.usage?.outputTokens ?? 0 },
      provider: "bedrock",
      model: req.model,
      finishReason: out.stopReason === "tool_use" ? "tool_calls" : out.stopReason === "max_tokens" ? "length" : "stop",
    };
  }

  return {
    name: "bedrock",
    generate,
    // v1: Bedrock replies arrive whole and are emitted as one chunk. ConverseStream is a drop-in upgrade.
    async *stream(req): AsyncIterable<StreamChunk> {
      const result = await generate(req);
      if (result.text) yield { type: "text", text: result.text };
      yield { type: "done", result };
    },
    async embed() {
      throw new ProviderError("bedrock embeddings are not wired up in v1; map the embed alias to another provider", "bedrock", null, false);
    },
  };
}
