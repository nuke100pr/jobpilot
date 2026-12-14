import { ProviderError } from "../types";

/** fetch() with a timeout, mapping failures to ProviderError with a retry hint. */
export async function postJson(provider: string, url: string, headers: Record<string, string>, body: unknown, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<Response> {
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal });
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    const msg = timeout.aborted ? `timed out after ${opts.timeoutMs}ms` : (err as Error).message;
    throw new ProviderError(`${provider}: ${msg}`, provider, null, true);
  }
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 500);
    const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
    throw new ProviderError(`${provider}: HTTP ${res.status} ${text}`, provider, res.status, retryable);
  }
  return res;
}

export function safeJsonParse(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
