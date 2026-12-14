import { z } from "zod";

const Env = z.object({
  DATABASE_URL: z.string().default("postgres://postgres:postgres@localhost:5432/jobpilot"),
  API_URL: z.string().default("http://localhost:4000"),
  AGENTS_URL: z.string().default("http://localhost:4100"),
  SERVICE_TOKEN: z.string().min(16).default("dev-service-token-change-me"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Local demo: read emails for DEMO_EMAIL_USER from a JSON file instead of Gmail. */
  DEMO_EMAILS_FILE: z.string().optional(),
  DEMO_EMAIL_USER: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  SLACK_BOT_TOKEN: z.string().optional(),
  DEFAULT_TIMEZONE: z.string().default("Asia/Kolkata"),
  GMAIL_SYNC_CRON: z.string().default("*/10 * * * *"),
  DIGEST_CRON: z.string().default("30 8 * * *"),
});

export type Env = z.infer<typeof Env>;
export const loadEnv = (env: NodeJS.ProcessEnv = process.env): Env => Env.parse(env);
