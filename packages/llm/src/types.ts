/**
 * The battery slot. App code depends on these types only; providers are
 * adapters behind them. Nothing outside packages/llm talks to a provider.
 */

export type ModelAlias = "fast" | "smart" | "embed";

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface GenerateRequest {
  model: Exclude<ModelAlias, "embed">;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  /** Ask the provider for a single JSON object as the reply. */
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Used for quotas and cost attribution. */
  userId?: string;
  signal?: AbortSignal;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface GenerateResult {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  provider: string;
  model: string;
  finishReason: "stop" | "tool_calls" | "length" | "other";
}

export type StreamChunk = { type: "text"; text: string } | { type: "done"; result: GenerateResult };

/** What an adapter receives: the alias is already resolved to a concrete model. */
export interface ProviderRequest extends Omit<GenerateRequest, "model" | "userId"> {
  model: string;
}

export interface ProviderAdapter {
  readonly name: string;
  generate(req: ProviderRequest): Promise<GenerateResult>;
  stream(req: ProviderRequest): AsyncIterable<StreamChunk>;
  embed(model: string, texts: string[], signal?: AbortSignal): Promise<{ vectors: number[][]; usage: Usage }>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly status: number | null,
    /** Worth retrying the same provider (rate limits, 5xx, network). */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export class QuotaExceededError extends Error {
  constructor(readonly userId: string) {
    super("Daily AI quota reached. It resets at midnight UTC.");
    this.name = "QuotaExceededError";
  }
}

export class AllProvidersFailedError extends Error {
  constructor(
    readonly alias: string,
    readonly errors: Error[],
  ) {
    super(`All providers failed for "${alias}": ${errors.map((e) => e.message).join(" | ")}`);
    this.name = "AllProvidersFailedError";
  }
}
