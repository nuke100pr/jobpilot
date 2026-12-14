/**
 * Background worker. Queues live in Postgres (pg-boss), so jobs survive
 * restarts and are retried with backoff; no Redis or broker to operate.
 *
 *   parse-job      parse a saved job page with the JD parser agent
 *   gmail-sync     every 10 minutes: find new mail, pre-filter, queue the rest
 *   process-email  classify one email, then link it to applications
 *   reminders      every 5 minutes: send due reminders
 *   daily-digest   every morning: what's due today
 */
import { ConsoleNotifier, FileEmailSource, GmailSource, SlackNotifier, TelegramNotifier, type Notifier, type RawEmail } from "@jobpilot/adapters";
import PgBoss from "pg-boss";
import { ServiceClient } from "./clients";
import { loadEnv } from "./env";
import { handleIncomingChat, parseJob, processEmail, sendDigests, sendDueReminders, syncMailboxes, type WorkerDeps } from "./handlers";
import { pollTelegram } from "./telegram";

const env = loadEnv();
const boss = new PgBoss(env.DATABASE_URL);
boss.on("error", (e) => console.error("pg-boss", e));
await boss.start();

const QUEUES = ["parse-job", "gmail-sync", "process-email", "reminders", "daily-digest"];
for (const q of QUEUES) await boss.createQueue(q);

const notifiers: Notifier[] = [new ConsoleNotifier()];
if (env.TELEGRAM_BOT_TOKEN) notifiers.push(new TelegramNotifier(env.TELEGRAM_BOT_TOKEN));
if (env.SLACK_BOT_TOKEN) notifiers.push(new SlackNotifier(env.SLACK_BOT_TOKEN));

const api = new ServiceClient(env.API_URL, env.SERVICE_TOKEN);
const deps: WorkerDeps = {
  api,
  agents: new ServiceClient(env.AGENTS_URL, env.SERVICE_TOKEN),
  enqueue: async (name, data, opts) => {
    await boss.send(name, data, { singletonKey: opts?.singletonKey, retryLimit: 3, retryBackoff: true, retryDelay: 30 });
  },
  emailSourceFor: (conn) =>
    env.DEMO_EMAILS_FILE && conn.userId === env.DEMO_EMAIL_USER
      ? new FileEmailSource(env.DEMO_EMAILS_FILE)
      : new GmailSource({ refreshToken: conn.refreshToken, clientId: env.GOOGLE_CLIENT_ID ?? "", clientSecret: env.GOOGLE_CLIENT_SECRET ?? "" }),
  notifiers,
  timezone: env.DEFAULT_TIMEZONE,
};

await boss.work<{ userId: string; jobId: string }>("parse-job", async ([job]) => {
  if (!job) return;
  // pg-boss counts retries; on the last attempt the handler marks the job as failed for the UI.
  const final = ((job as unknown as { retryCount?: number }).retryCount ?? 0) >= 3;
  await parseJob(deps, job.data, final);
});

await boss.work("gmail-sync", async () => {
  const { items } = await api.call<{ items: Array<{ userId: string; refreshToken: string; cursor: string | null }> }>("GET", "/internal/gmail/connections");
  const connections = env.DEMO_EMAILS_FILE && env.DEMO_EMAIL_USER && !items.some((i) => i.userId === env.DEMO_EMAIL_USER) ? [...items, { userId: env.DEMO_EMAIL_USER, refreshToken: "", cursor: null }] : items;
  const result = await syncMailboxes(deps, connections);
  console.log("gmail-sync", result);
});

await boss.work<{ userId: string; email: RawEmail }>("process-email", { batchSize: 1 }, async ([job]) => {
  if (job) await processEmail(deps, job.data);
});

await boss.work("reminders", async () => {
  const sent = await sendDueReminders(deps);
  if (sent) console.log(`reminders sent: ${sent}`);
});

await boss.work("daily-digest", async () => {
  console.log(`digests sent: ${await sendDigests(deps)}`);
});

await boss.schedule("gmail-sync", env.GMAIL_SYNC_CRON);
await boss.schedule("reminders", "*/5 * * * *");
await boss.schedule("daily-digest", env.DIGEST_CRON, {}, { tz: env.DEFAULT_TIMEZONE });

if (env.TELEGRAM_BOT_TOKEN) {
  void pollTelegram(env.TELEGRAM_BOT_TOKEN, (msg) => handleIncomingChat(deps, msg));
}

console.log(`worker started: ${QUEUES.join(", ")}${env.TELEGRAM_BOT_TOKEN ? " + telegram bot" : ""}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await boss.stop({ graceful: true, timeout: 20_000 });
    process.exit(0);
  });
}
