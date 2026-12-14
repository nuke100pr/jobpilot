/**
 * Which battery is plugged in. Code asks for an alias ("fast", "smart",
 * "embed"); this config maps each alias to an ordered list of targets: the
 * first is used, the rest are fallbacks.
 *
 * Pick a profile with LLM_PROFILE, or give a full config as JSON in
 * LLM_CONFIG (inline) or LLM_CONFIG_FILE (a path).
 */
import { readFileSync } from "node:fs";
import { z } from "zod";

export const ProviderConfig = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("openai-compatible"), baseUrl: z.string().url(), apiKeyEnv: z.string().optional(), timeoutMs: z.number().optional() }),
  z.object({ kind: z.literal("anthropic"), apiKeyEnv: z.string(), baseUrl: z.string().url().optional(), timeoutMs: z.number().optional() }),
  z.object({ kind: z.literal("bedrock"), regionEnv: z.string().default("AWS_REGION") }),
]);
export type ProviderConfig = z.infer<typeof ProviderConfig>;

export const Target = z.object({
  provider: z.string(),
  model: z.string(),
  /** USD per 1M tokens, used for cost tracking. */
  inputPer1M: z.number().default(0),
  outputPer1M: z.number().default(0),
});
export type Target = z.infer<typeof Target>;

export const LLMConfig = z.object({
  providers: z.record(ProviderConfig),
  aliases: z.object({
    fast: z.array(Target).min(1),
    smart: z.array(Target).min(1),
    embed: z.array(Target).min(1),
  }),
  retries: z.number().int().min(0).max(5).default(2),
});
export type LLMConfig = z.infer<typeof LLMConfig>;

const PROVIDERS: Record<string, ProviderConfig> = {
  ollama: { kind: "openai-compatible", baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434/v1", timeoutMs: 120_000 },
  groq: { kind: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", apiKeyEnv: "GROQ_API_KEY" },
  gemini: { kind: "openai-compatible", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKeyEnv: "GEMINI_API_KEY" },
  openai: { kind: "openai-compatible", baseUrl: "https://api.openai.com/v1", apiKeyEnv: "OPENAI_API_KEY" },
  deepseek: { kind: "openai-compatible", baseUrl: "https://api.deepseek.com/v1", apiKeyEnv: "DEEPSEEK_API_KEY" },
  openrouter: { kind: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY" },
  anthropic: { kind: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" },
  bedrock: { kind: "bedrock", regionEnv: "AWS_REGION" },
};

/**
 * Ready-made profiles. Model names change often: override them with
 * LLM_CONFIG / LLM_CONFIG_FILE rather than editing code.
 */
export const PROFILES: Record<string, LLMConfig> = {
  /** Everything on your own machine: free, private, slower. */
  local: {
    providers: PROVIDERS,
    retries: 1,
    aliases: {
      fast: [{ provider: "ollama", model: "llama3.2", inputPer1M: 0, outputPer1M: 0 }],
      smart: [{ provider: "ollama", model: "qwen2.5:7b", inputPer1M: 0, outputPer1M: 0 }],
      embed: [{ provider: "ollama", model: "nomic-embed-text", inputPer1M: 0, outputPer1M: 0 }],
    },
  },
  /** Free hosted tiers, chained so one provider's rate limit falls through to the next. */
  free: {
    providers: PROVIDERS,
    retries: 1,
    aliases: {
      fast: [
        { provider: "groq", model: "llama-3.1-8b-instant", inputPer1M: 0, outputPer1M: 0 },
        { provider: "gemini", model: "gemini-flash-lite-latest", inputPer1M: 0, outputPer1M: 0 },
      ],
      smart: [
        { provider: "gemini", model: "gemini-flash-latest", inputPer1M: 0, outputPer1M: 0 },
        { provider: "groq", model: "llama-3.3-70b-versatile", inputPer1M: 0, outputPer1M: 0 },
      ],
      embed: [{ provider: "gemini", model: "text-embedding-004", inputPer1M: 0, outputPer1M: 0 }],
    },
  },
  /** Low-cost paid models for real users. */
  cheap: {
    providers: PROVIDERS,
    retries: 2,
    aliases: {
      fast: [
        { provider: "gemini", model: "gemini-flash-lite-latest", inputPer1M: 0.1, outputPer1M: 0.4 },
        { provider: "groq", model: "llama-3.1-8b-instant", inputPer1M: 0.05, outputPer1M: 0.08 },
      ],
      smart: [
        { provider: "deepseek", model: "deepseek-chat", inputPer1M: 0.28, outputPer1M: 0.42 },
        { provider: "gemini", model: "gemini-flash-latest", inputPer1M: 0.3, outputPer1M: 2.5 },
      ],
      embed: [{ provider: "gemini", model: "text-embedding-004", inputPer1M: 0.01, outputPer1M: 0 }],
    },
  },
  /** Claude first, OpenAI and Bedrock as fallbacks. */
  premium: {
    providers: PROVIDERS,
    retries: 2,
    aliases: {
      fast: [
        { provider: "anthropic", model: "claude-haiku-4-5", inputPer1M: 1, outputPer1M: 5 },
        { provider: "openai", model: "gpt-4o-mini", inputPer1M: 0.15, outputPer1M: 0.6 },
      ],
      smart: [
        { provider: "anthropic", model: "claude-sonnet-4-5", inputPer1M: 3, outputPer1M: 15 },
        { provider: "bedrock", model: "anthropic.claude-3-5-sonnet-20240620-v1:0", inputPer1M: 3, outputPer1M: 15 },
        { provider: "openai", model: "gpt-4o", inputPer1M: 2.5, outputPer1M: 10 },
      ],
      embed: [{ provider: "openai", model: "text-embedding-3-small", inputPer1M: 0.02, outputPer1M: 0 }],
    },
  },
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LLMConfig {
  if (env.LLM_CONFIG) return LLMConfig.parse(JSON.parse(env.LLM_CONFIG));
  if (env.LLM_CONFIG_FILE) return LLMConfig.parse(JSON.parse(readFileSync(env.LLM_CONFIG_FILE, "utf8")));
  const profile = env.LLM_PROFILE ?? "local";
  const config = PROFILES[profile];
  if (!config) throw new Error(`Unknown LLM_PROFILE "${profile}". Use one of: ${Object.keys(PROFILES).join(", ")}`);
  return config;
}
