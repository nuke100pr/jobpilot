/**
 * Email sources behind one interface. The worker does not know whether mail
 * comes from Gmail, a forwarding address or a JSON file in a demo.
 */
import { readFile } from "node:fs/promises";

export interface RawEmail {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  body: string;
  receivedAt: string; // ISO
}

export interface EmailSource {
  /** New message ids since the cursor, and the cursor to store for next time. */
  listNew(cursor: string | null): Promise<{ ids: string[]; cursor: string }>;
  get(id: string): Promise<RawEmail>;
}

// ---------------- Gmail ----------------

export interface GmailOptions {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  /** How far back the first sync looks. */
  initialWindow?: string;
  fetchImpl?: typeof fetch;
}

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";

export class GmailSource implements EmailSource {
  private accessToken: { value: string; expires: number } | null = null;
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: GmailOptions) {
    this.fetch = opts.fetchImpl ?? fetch;
  }

  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.expires > Date.now() + 60_000) return this.accessToken.value;
    const res = await this.fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.opts.refreshToken, client_id: this.opts.clientId, client_secret: this.opts.clientSecret }),
    });
    if (!res.ok) throw new Error(`gmail token refresh failed: ${res.status}`);
    const data = (await res.json()) as { access_token: string; expires_in: number };
    this.accessToken = { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
    return data.access_token;
  }

  private async get_<T>(path: string): Promise<{ status: number; data: T }> {
    const res = await this.fetch(`${GMAIL}${path}`, { headers: { authorization: `Bearer ${await this.token()}` }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) return { status: 404, data: {} as T };
    if (!res.ok) throw new Error(`gmail ${path.split("?")[0]} failed: ${res.status}`);
    return { status: res.status, data: (await res.json()) as T };
  }

  async listNew(cursor: string | null): Promise<{ ids: string[]; cursor: string }> {
    const { data: profile } = await this.get_<{ historyId: string }>("/profile");
    if (cursor) {
      const ids = new Set<string>();
      let pageToken = "";
      do {
        const { status, data } = await this.get_<{ history?: Array<{ messagesAdded?: Array<{ message: { id: string; labelIds?: string[] } }> }>; nextPageToken?: string }>(
          `/history?startHistoryId=${cursor}&historyTypes=messageAdded&labelId=INBOX${pageToken ? `&pageToken=${pageToken}` : ""}`,
        );
        // 404 = the cursor is too old (Gmail keeps about a week of history): fall back to a window scan.
        if (status === 404) return this.scan(profile.historyId);
        for (const h of data.history ?? []) for (const m of h.messagesAdded ?? []) ids.add(m.message.id);
        pageToken = data.nextPageToken ?? "";
      } while (pageToken);
      return { ids: [...ids], cursor: profile.historyId };
    }
    return this.scan(profile.historyId);
  }

  private async scan(historyId: string): Promise<{ ids: string[]; cursor: string }> {
    const q = encodeURIComponent(`in:inbox newer_than:${this.opts.initialWindow ?? "14d"}`);
    const { data } = await this.get_<{ messages?: Array<{ id: string }> }>(`/messages?q=${q}&maxResults=200`);
    return { ids: (data.messages ?? []).map((m) => m.id), cursor: historyId };
  }

  async get(id: string): Promise<RawEmail> {
    const { data } = await this.get_<GmailMessage>(`/messages/${id}?format=full`);
    return parseGmailMessage(data);
  }
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
  headers?: Array<{ name: string; value: string }>;
}
export interface GmailMessage {
  id: string;
  threadId: string;
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

const b64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

function findPart(part: GmailPart | undefined, mime: string): string | null {
  if (!part) return null;
  if (part.mimeType === mime && part.body?.data) return b64(part.body.data);
  for (const p of part.parts ?? []) {
    const found = findPart(p, mime);
    if (found) return found;
  }
  return null;
}

/** HTML to readable text, keeping link targets (they carry job ids and assessment links). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

export function parseGmailMessage(m: GmailMessage): RawEmail {
  const header = (name: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
  const plain = findPart(m.payload, "text/plain");
  const html = plain ? null : findPart(m.payload, "text/html");
  return {
    id: m.id,
    threadId: m.threadId,
    from: header("from"),
    subject: header("subject"),
    snippet: m.snippet ?? "",
    body: (plain ?? (html ? htmlToText(html) : (m.snippet ?? ""))).slice(0, 40_000),
    receivedAt: new Date(Number(m.internalDate ?? Date.now())).toISOString(),
  };
}

// ---------------- JSON file (demos and local testing) ----------------

/** Reads emails from a JSON array file; the cursor is how many were already delivered. */
export class FileEmailSource implements EmailSource {
  constructor(private readonly path: string) {}
  private async all(): Promise<RawEmail[]> {
    return JSON.parse(await readFile(this.path, "utf8")) as RawEmail[];
  }
  async listNew(cursor: string | null) {
    const emails = await this.all();
    const from = Number(cursor ?? 0);
    return { ids: emails.slice(from).map((e) => e.id), cursor: String(emails.length) };
  }
  async get(id: string) {
    const found = (await this.all()).find((e) => e.id === id);
    if (!found) throw new Error(`no email ${id}`);
    return found;
  }
}
