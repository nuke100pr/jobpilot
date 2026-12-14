import { z } from "zod";

const Env = z.object({
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default("postgres://postgres:postgres@localhost:5432/jobpilot"),
  /** Signs session JWTs. Long random string in production. */
  JWT_SECRET: z.string().min(16).default("dev-only-secret-change-me-please"),
  /** Shared secret for service-to-service calls (worker, agents). */
  SERVICE_TOKEN: z.string().min(16).default("dev-service-token-change-me"),
  /** 32-byte key (hex or base64) that encrypts stored OAuth tokens. */
  ENCRYPTION_KEY: z.string().default("0000000000000000000000000000000000000000000000000000000000000000"),
  WEB_URL: z.string().default("http://localhost:3000"),
  API_URL: z.string().default("http://localhost:4000"),
  AGENTS_URL: z.string().default("http://localhost:4100"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Allows passwordless login by email: local development only. */
  DEV_LOGIN: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  SESSION_TTL_HOURS: z.coerce.number().default(24 * 7),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().default(120),
});

export type Env = z.infer<typeof Env>;
export const loadEnv = (env: NodeJS.ProcessEnv = process.env): Env => Env.parse(env);
