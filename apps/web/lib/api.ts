"use client";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
export const AGENTS_URL = process.env.NEXT_PUBLIC_AGENTS_URL ?? "http://localhost:4100";

const KEY = "jobpilot.token";

export const getToken = () => (typeof window === "undefined" ? null : window.localStorage.getItem(KEY));
export const setToken = (t: string | null) => (t ? window.localStorage.setItem(KEY, t) : window.localStorage.removeItem(KEY));

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, init: { method?: string; body?: unknown; base?: string } = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${init.base ?? API_URL}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.status === 401) {
    setToken(null);
    if (!location.pathname.startsWith("/login")) location.href = "/login";
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  return data as T;
}

export type ChatEvent =
  | { type: "agent"; name: string; reason: string }
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; ok: boolean; preview: string }
  | { type: "done"; text: string }
  | { type: "error"; message: string };

/** POST /chat and yield server-sent events as they arrive. */
export async function* chatStream(threadId: string, message: string): AsyncGenerator<ChatEvent> {
  const res = await fetch(`${AGENTS_URL}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${getToken()}`, "x-timezone": Intl.DateTimeFormat().resolvedOptions().timeZone },
    body: JSON.stringify({ threadId, message }),
  });
  if (!res.ok || !res.body) {
    yield { type: "error", message: ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "chat failed" };
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .join("\n");
      if (data) yield JSON.parse(data) as ChatEvent;
    }
  }
}

export const STATUSES = ["saved", "applied", "assessment", "interview", "offer", "rejected", "ghosted", "withdrawn"] as const;
export const STATUS_LABEL: Record<string, string> = {
  saved: "Saved",
  applied: "Applied",
  assessment: "Assessment",
  interview: "Interview",
  offer: "Offer",
  rejected: "Rejected",
  ghosted: "Ghosted",
  withdrawn: "Withdrawn",
};

export const fmtDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
export const fmtDay = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");
