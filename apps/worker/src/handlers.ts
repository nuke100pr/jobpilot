/**
 * Job handlers. Each is idempotent: running it twice for the same input has
 * the same effect as once, because pg-boss retries failed jobs and a crash
 * mid-job means the job runs again.
 */
import { formatDigest, type EmailSource, type Notifier, type PendingItem, type RawEmail } from "@jobpilot/adapters";
import type { ExtractedEmail, ParsedJob } from "@jobpilot/contracts";
import { prefilterEmail } from "@jobpilot/core";
import { HttpError, type ServiceClient } from "./clients";

export interface WorkerDeps {
  api: ServiceClient;
  agents: ServiceClient;
  enqueue: (name: string, data: object, opts?: { singletonKey?: string }) => Promise<void>;
  emailSourceFor: (conn: { userId: string; refreshToken: string }) => EmailSource;
  notifiers: Notifier[];
  timezone: string;
  log?: (msg: string, extra?: object) => void;
}

const log = (deps: WorkerDeps, msg: string, extra?: object) => (deps.log ?? ((m, e) => console.log(m, e ?? "")))(msg, extra);

// ---------- parse-job ----------

export async function parseJob(deps: WorkerDeps, data: { userId: string; jobId: string }, final: boolean): Promise<void> {
  const job = await deps.api.call<{ url: string; jdText: string; parseStatus: string }>("GET", `/internal/jobs/${data.jobId}`);
  if (job.parseStatus === "parsed") return; // already done by an earlier attempt
  try {
    const parsed = await deps.agents.call<ParsedJob>("POST", "/internal/parse-job", { actingUser: data.userId, body: { url: job.url, text: job.jdText }, timeoutMs: 90_000 });
    await deps.api.call("PUT", `/internal/jobs/${data.jobId}/parsed`, { body: parsed });
  } catch (err) {
    if (final) await deps.api.call("PUT", `/internal/jobs/${data.jobId}/parse-failed`, { body: {} });
    throw err;
  }
}

// ---------- email sync ----------

/** For every connected mailbox: find new messages, drop obvious non-recruiting mail, queue the rest. */
export async function syncMailboxes(deps: WorkerDeps, connections: Array<{ userId: string; refreshToken: string; cursor: string | null }>): Promise<{ queued: number; skipped: number }> {
  let queued = 0;
  let skipped = 0;
  for (const conn of connections) {
    try {
      const source = deps.emailSourceFor(conn);
      const { ids, cursor } = await source.listNew(conn.cursor);
      const { seen } = ids.length ? await deps.api.call<{ seen: string[] }>("GET", `/internal/emails/seen?ids=${ids.slice(0, 500).join(",")}`, { actingUser: conn.userId }) : { seen: [] };
      const fresh = ids.filter((id) => !seen.includes(id));
      const { domains } = await deps.api.call<{ domains: string[] }>("GET", "/internal/known-domains", { actingUser: conn.userId });
      const known = new Set(domains);
      for (const id of fresh) {
        const email = await source.get(id);
        const verdict = prefilterEmail(email, known);
        if (!verdict.keep) {
          skipped++;
          continue;
        }
        // singletonKey: the same message is never queued twice, even across overlapping syncs.
        await deps.enqueue("process-email", { userId: conn.userId, email }, { singletonKey: `${conn.userId}:${email.id}` });
        queued++;
      }
      // Store the cursor only after everything is queued: a crash before this point re-scans, it never skips.
      await deps.api.call("PUT", "/internal/gmail/cursor", { body: { userId: conn.userId, cursor } });
    } catch (err) {
      log(deps, "mailbox sync failed", { userId: conn.userId, error: (err as Error).message });
    }
  }
  return { queued, skipped };
}

export async function processEmail(deps: WorkerDeps, data: { userId: string; email: RawEmail }): Promise<{ outcome: string }> {
  const { email, userId } = data;
  const extracted = await deps.agents.call<ExtractedEmail>("POST", "/internal/classify-email", {
    actingUser: userId,
    body: { from: email.from, subject: email.subject, body: email.body, receivedAt: email.receivedAt },
    timeoutMs: 90_000,
  });
  const result = await deps.api.call<{ outcome: string; applicationIds: string[] }>("POST", "/internal/emails", {
    actingUser: userId,
    body: { gmailId: email.id, threadId: email.threadId, from: email.from, subject: email.subject, snippet: email.snippet, body: email.body, receivedAt: email.receivedAt, extracted },
  });
  log(deps, "email processed", { userId, gmailId: email.id, classification: extracted.classification, outcome: result.outcome });
  return result;
}

// ---------- notifications ----------

async function linksByUser(deps: WorkerDeps): Promise<Map<string, Array<{ provider: string; externalId: string }>>> {
  const { items } = await deps.api.call<{ items: Array<{ provider: string; externalId: string; userId: string }> }>("GET", "/internal/chat-links");
  const map = new Map<string, Array<{ provider: string; externalId: string }>>();
  for (const l of items) map.set(l.userId, [...(map.get(l.userId) ?? []), l]);
  return map;
}

async function notify(deps: WorkerDeps, links: Array<{ provider: string; externalId: string }>, text: string): Promise<number> {
  let sent = 0;
  for (const link of links) {
    const n = deps.notifiers.find((x) => x.provider === link.provider);
    if (!n) continue;
    await n.send(link.externalId, text);
    sent++;
  }
  return sent;
}

export async function sendDueReminders(deps: WorkerDeps): Promise<number> {
  const { items } = await deps.api.call<{ items: Array<{ id: string; userId: string; text: string; company: string | null; title: string | null }> }>("GET", "/internal/reminders/due");
  if (!items.length) return 0;
  const links = await linksByUser(deps);
  let sent = 0;
  for (const r of items) {
    const about = r.company ? ` (${r.title} at ${r.company})` : "";
    sent += await notify(deps, links.get(r.userId) ?? [], `Reminder: ${r.text}${about}`);
    // Marked sent even without a chat link: it still shows in the web app's pending list.
    await deps.api.call("POST", `/internal/reminders/${r.id}/sent`, { body: {} });
  }
  return sent;
}

export async function sendDigests(deps: WorkerDeps): Promise<number> {
  const links = await linksByUser(deps);
  let sent = 0;
  for (const [userId, userLinks] of links) {
    try {
      const pending = await deps.api.call<{ due: PendingItem[]; reminders: Array<{ text: string; dueAt: string }>; emailsToReview: number }>("GET", "/pending?days=1", { actingUser: userId });
      const text = formatDigest(pending, deps.timezone);
      if (text) sent += await notify(deps, userLinks, text);
    } catch (err) {
      log(deps, "digest failed", { userId, error: (err as Error).message });
    }
  }
  return sent;
}

// ---------- chat from Telegram / Slack ----------

/** One incoming chat message: link the account, or answer through the agent server as that user. */
export async function handleIncomingChat(deps: WorkerDeps, msg: { provider: "telegram" | "slack"; externalId: string; text: string }): Promise<string> {
  const link = msg.text.trim().match(/^\/?(?:start|link)\s+(\d{6})$/i);
  if (link) {
    try {
      await deps.api.call("POST", "/internal/chat-links/claim", { body: { provider: msg.provider, externalId: msg.externalId, code: link[1] } });
      return "Linked! You'll get reminders and a morning digest here, and you can tell me about your applications.";
    } catch {
      return "That code is invalid or expired. Get a new one in JobPilot > Settings > Chat apps.";
    }
  }
  let userId: string;
  try {
    ({ userId } = await deps.api.call<{ userId: string }>("GET", `/internal/chat-links/${msg.provider}/${encodeURIComponent(msg.externalId)}`));
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return "Hi! Link this chat first: in JobPilot open Settings > Chat apps, get a code, and send /link <code> here.";
    throw err;
  }
  const { token } = await deps.api.call<{ token: string }>("POST", "/internal/sessions", { body: { userId } });
  return deps.agents.chat("/chat", token, { threadId: `${msg.provider}:${msg.externalId}`, message: msg.text.slice(0, 4000) }, deps.timezone);
}
