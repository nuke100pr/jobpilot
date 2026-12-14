/**
 * The few Backend API calls the agent server makes itself: memory, quota and
 * usage. Everything about applications goes through MCP tools instead.
 */
import type { MemoryMessage } from "@jobpilot/contracts";
import type { CallRecord } from "@jobpilot/llm";

export class ApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly auth: { token: string; actingUser?: string },
  ) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.auth.token}`, "content-type": "application/json" };
    if (this.auth.actingUser) headers["x-acting-user"] = this.auth.actingUser;
    const res = await fetch(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.statusText);
    return (await res.json()) as T;
  }

  me() {
    return this.req<{ id: string; email: string; name: string }>("GET", "/me");
  }
  memory(threadId: string, limit = 20) {
    return this.req<{ messages: MemoryMessage[] }>("GET", `/memory/${encodeURIComponent(threadId)}?limit=${limit}`);
  }
  remember(threadId: string, messages: MemoryMessage[]) {
    return this.req("POST", `/memory/${encodeURIComponent(threadId)}`, { messages });
  }
  quota() {
    return this.req<{ remaining: number }>("GET", "/llm/quota");
  }
  usage(records: Omit<CallRecord, "userId">[]) {
    return this.req("POST", "/llm/usage", { records });
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
