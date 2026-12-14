/** HTTP clients for the API and agent server, authenticated as the worker service. */

export class ServiceClient {
  constructor(
    private readonly baseUrl: string,
    private readonly serviceToken: string,
  ) {}

  async call<T>(method: string, path: string, opts: { actingUser?: string; body?: unknown; bearer?: string; timeoutMs?: number } = {}): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${opts.bearer ?? this.serviceToken}`, "content-type": "application/json" };
    if (opts.actingUser) headers["x-acting-user"] = opts.actingUser;
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new HttpError(res.status, `${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
    }
    return (await res.json()) as T;
  }

  /** POST and read a server-sent-events reply, returning the final answer text. */
  async chat(path: string, bearer: string, body: unknown, timezone: string): Promise<string> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-timezone": timezone },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok || !res.body) throw new HttpError(res.status, `chat failed: ${res.status}`);
    const raw = await res.text();
    let answer = "";
    for (const block of raw.split(/\n\n/)) {
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      if (!data) continue;
      const parsed = JSON.parse(data) as { text?: string; message?: string };
      if (event === "done") answer = parsed.text ?? answer;
      if (event === "error") answer = parsed.message ?? "Something went wrong.";
    }
    return answer || "Done.";
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
