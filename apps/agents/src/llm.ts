/**
 * One LLM gateway per request, bound to the caller: quota is checked against
 * their account before each call, and every call's tokens and cost are
 * reported back to the API for llm_calls. Provider adapters are shared.
 */
import { buildAdapter, createLLM, loadConfig, QuotaExceededError, type CallRecord, type LLM, type ProviderAdapter } from "@jobpilot/llm";
import type { ApiClient } from "./apiClient";

const config = loadConfig();
const adapters: Record<string, ProviderAdapter> = {};
for (const name of new Set(Object.values(config.aliases).flatMap((targets) => targets.map((t) => t.provider)))) {
  adapters[name] = buildAdapter(name, config, process.env);
}

export function llmFor(api: ApiClient, userId: string, overrideAdapters?: Record<string, ProviderAdapter>): LLM & { flush(): Promise<void> } {
  const pending: CallRecord[] = [];
  let quotaCheckedAt = 0;
  const llm = createLLM({
    config,
    adapters: overrideAdapters ?? adapters,
    hooks: {
      async beforeCall() {
        // One quota check per request burst is enough; agent loops make several calls.
        if (Date.now() - quotaCheckedAt < 30_000) return;
        const { remaining } = await api.quota();
        if (remaining <= 0) throw new QuotaExceededError(userId);
        quotaCheckedAt = Date.now();
      },
      onCall(record) {
        pending.push(record);
      },
    },
  });
  return Object.assign(llm, {
    async flush() {
      if (!pending.length) return;
      const batch = pending.splice(0).map(({ userId: _u, ...r }) => r);
      await api.usage(batch).catch((e) => console.error("usage report failed", e));
    },
  });
}

export { config as llmConfig };
