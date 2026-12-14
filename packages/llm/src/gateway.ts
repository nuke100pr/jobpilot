/**
 * The gateway: resolves an alias to its targets, enforces quotas, retries
 * transient failures with backoff, falls back to the next provider, and
 * reports every attempt (tokens, cost, latency) to a hook for logging.
 */
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { LLMConfig, Target } from "./config";
import { anthropic } from "./adapters/anthropic";
import { bedrock } from "./adapters/bedrock";
import { openAICompatible } from "./adapters/openaiCompatible";
import {
  AllProvidersFailedError,
  ProviderError,
  type ChatMessage,
  type GenerateRequest,
  type GenerateResult,
  type ModelAlias,
  type ProviderAdapter,
  type StreamChunk,
  type ToolSpec,
} from "./types";

export interface CallRecord {
  userId?: string;
  alias: ModelAlias;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
}

export interface GatewayHooks {
  /** Throw QuotaExceededError to block the call. */
  beforeCall?: (info: { userId?: string; alias: ModelAlias }) => Promise<void> | void;
  onCall?: (record: CallRecord) => Promise<void> | void;
}

export interface LLM {
  generate(req: GenerateRequest): Promise<GenerateResult>;
  stream(req: GenerateRequest): AsyncIterable<StreamChunk>;
  embed(texts: string[], opts?: { userId?: string; signal?: AbortSignal }): Promise<{ vectors: number[][]; model: string }>;
  /** Generate a reply that must match a zod schema; retries once with the validation error. */
  generateObject<T extends z.ZodTypeAny>(req: Omit<GenerateRequest, "json" | "tools"> & { schema: T; schemaName?: string }): Promise<z.infer<T>>;
}

export interface GatewayOptions {
  config: LLMConfig;
  hooks?: GatewayHooks;
  env?: NodeJS.ProcessEnv;
  /** Inject adapters by provider name (tests, custom providers). */
  adapters?: Record<string, ProviderAdapter>;
  sleep?: (ms: number) => Promise<void>;
}

export function buildAdapter(name: string, config: LLMConfig, env: NodeJS.ProcessEnv): ProviderAdapter {
  const p = config.providers[name];
  if (!p) throw new Error(`No provider "${name}" in LLM config`);
  switch (p.kind) {
    case "openai-compatible":
      return openAICompatible({ name, baseUrl: p.baseUrl, apiKey: p.apiKeyEnv ? env[p.apiKeyEnv] : undefined, timeoutMs: p.timeoutMs });
    case "anthropic":
      return anthropic({ apiKey: env[p.apiKeyEnv] ?? "", baseUrl: p.baseUrl, timeoutMs: p.timeoutMs });
    case "bedrock":
      return bedrock({ region: env[p.regionEnv] ?? "us-east-1" });
  }
}

const cost = (t: Target, inTok: number, outTok: number) => (inTok * t.inputPer1M + outTok * t.outputPer1M) / 1_000_000;

export function createLLM(opts: GatewayOptions): LLM {
  const env = opts.env ?? process.env;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const cache = new Map<string, ProviderAdapter>(Object.entries(opts.adapters ?? {}));
  const adapter = (name: string) => {
    let a = cache.get(name);
    if (!a) cache.set(name, (a = buildAdapter(name, opts.config, env)));
    return a;
  };
  const retries = opts.config.retries;

  /** Try each target in order; retry retryable errors on the same target first. */
  async function withFallback<T>(alias: ModelAlias, userId: string | undefined, run: (a: ProviderAdapter, t: Target) => Promise<{ value: T; inTok: number; outTok: number }>): Promise<T> {
    await opts.hooks?.beforeCall?.({ userId, alias });
    const errors: Error[] = [];
    for (const target of opts.config.aliases[alias]) {
      for (let attempt = 0; attempt <= retries; attempt++) {
        const started = Date.now();
        try {
          const { value, inTok, outTok } = await run(adapter(target.provider), target);
          await opts.hooks?.onCall?.({ userId, alias, provider: target.provider, model: target.model, inputTokens: inTok, outputTokens: outTok, costUsd: cost(target, inTok, outTok), latencyMs: Date.now() - started, ok: true });
          return value;
        } catch (err) {
          const e = err as Error;
          await opts.hooks?.onCall?.({ userId, alias, provider: target.provider, model: target.model, inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: Date.now() - started, ok: false, error: e.message.slice(0, 300) });
          errors.push(e);
          const retryable = e instanceof ProviderError && e.retryable;
          if (!retryable || attempt === retries) break; // next target
          await sleep(Math.min(8000, 500 * 2 ** attempt) * (0.75 + Math.random() * 0.5)); // backoff with jitter
        }
      }
    }
    throw new AllProvidersFailedError(alias, errors);
  }

  const llm: LLM = {
    generate(req) {
      return withFallback(req.model, req.userId, async (a, t) => {
        const r = await a.generate({ ...req, model: t.model });
        return { value: r, inTok: r.usage.inputTokens, outTok: r.usage.outputTokens };
      });
    },

    async *stream(req) {
      // Fallback is only possible until the first chunk reaches the user; after that, errors surface.
      await opts.hooks?.beforeCall?.({ userId: req.userId, alias: req.model });
      const errors: Error[] = [];
      for (const target of opts.config.aliases[req.model]) {
        const started = Date.now();
        let emitted = false;
        try {
          for await (const chunk of adapter(target.provider).stream({ ...req, model: target.model })) {
            emitted = true;
            if (chunk.type === "done") {
              const u = chunk.result.usage;
              await opts.hooks?.onCall?.({ userId: req.userId, alias: req.model, provider: target.provider, model: target.model, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd: cost(target, u.inputTokens, u.outputTokens), latencyMs: Date.now() - started, ok: true });
            }
            yield chunk;
          }
          return;
        } catch (err) {
          const e = err as Error;
          await opts.hooks?.onCall?.({ userId: req.userId, alias: req.model, provider: target.provider, model: target.model, inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: Date.now() - started, ok: false, error: e.message.slice(0, 300) });
          if (emitted) throw e;
          errors.push(e);
        }
      }
      throw new AllProvidersFailedError(req.model, errors);
    },

    embed(texts, o) {
      let model = "";
      return withFallback("embed", o?.userId, async (a, t) => {
        const r = await a.embed(t.model, texts, o?.signal);
        model = `${t.provider}/${t.model}`;
        return { value: { vectors: r.vectors, model }, inTok: r.usage.inputTokens, outTok: 0 };
      });
    },

    async generateObject({ schema, schemaName, ...req }) {
      const jsonSchema = JSON.stringify(zodToJsonSchema(schema, { $refStrategy: "none" }));
      const messages: ChatMessage[] = [
        ...req.messages,
        { role: "system", content: `Reply with one JSON object${schemaName ? ` (${schemaName})` : ""} matching this JSON Schema, and nothing else:\n${jsonSchema}` },
      ];
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await llm.generate({ ...req, messages, json: true });
        const parsed = schema.safeParse(extractJson(r.text));
        if (parsed.success) return parsed.data;
        messages.push({ role: "assistant", content: r.text }, { role: "user", content: `That JSON did not match the schema: ${parsed.error.message.slice(0, 800)}. Reply again with corrected JSON only.` });
      }
      throw new Error(`Model output did not match ${schemaName ?? "the schema"} after a retry`);
    },
  };
  return llm;
}

/** Models sometimes wrap JSON in prose or code fences; take the outermost object. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1]! : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Convert a zod schema into a ToolSpec. */
export function tool(name: string, description: string, schema: z.ZodTypeAny): ToolSpec {
  const params = zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>;
  delete params.$schema;
  return { name, description, parameters: params };
}
