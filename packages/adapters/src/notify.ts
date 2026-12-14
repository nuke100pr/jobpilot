/** Notification channels behind one interface. Adding WhatsApp or email is a new adapter. */

export interface Notifier {
  readonly provider: "telegram" | "slack" | "console";
  send(externalId: string, text: string): Promise<void>;
}

export class TelegramNotifier implements Notifier {
  readonly provider = "telegram" as const;
  constructor(
    private readonly botToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}
  async send(chatId: string, text: string): Promise<void> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    if (!res.ok) throw new Error(`telegram sendMessage failed: ${res.status}`);
  }
}

export class SlackNotifier implements Notifier {
  readonly provider = "slack" as const;
  constructor(
    private readonly botToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}
  /** externalId is the Slack user id; posting to it opens the bot's DM with them. */
  async send(userId: string, text: string): Promise<void> {
    const res = await this.fetchImpl("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${this.botToken}` },
      body: JSON.stringify({ channel: userId, text }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) throw new Error(`slack chat.postMessage failed: ${data.error}`);
  }
}

export class ConsoleNotifier implements Notifier {
  readonly provider = "console" as const;
  readonly sent: Array<{ to: string; text: string }> = [];
  async send(to: string, text: string): Promise<void> {
    this.sent.push({ to, text });
    console.log(`[notify ${to}] ${text}`);
  }
}

export interface PendingItem {
  company: string;
  title: string;
  nextAction: string | null;
  nextActionAt: string | null;
}

/** The morning digest, as plain text that reads well in any chat app. */
export function formatDigest(p: { due: PendingItem[]; reminders: Array<{ text: string; dueAt: string }>; emailsToReview: number }, timeZone: string): string | null {
  if (!p.due.length && !p.reminders.length && !p.emailsToReview) return null;
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");
  const lines = ["Good morning! Here's your job search today:"];
  for (const d of p.due.slice(0, 8)) lines.push(`• ${d.nextAction ?? "Follow up"}: ${d.title} at ${d.company}${d.nextActionAt ? ` (${when(d.nextActionAt)})` : ""}`);
  for (const r of p.reminders.slice(0, 5)) lines.push(`• Reminder: ${r.text} (${when(r.dueAt)})`);
  if (p.emailsToReview) lines.push(`• ${p.emailsToReview} recruiter email${p.emailsToReview > 1 ? "s" : ""} need you to pick the application`);
  return lines.join("\n");
}
