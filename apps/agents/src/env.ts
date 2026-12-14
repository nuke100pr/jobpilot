import { z } from "zod";

const Env = z.object({
  PORT: z.coerce.number().default(4100),
  API_URL: z.string().default("http://localhost:4000"),
  MCP_URL: z.string().default("http://localhost:4200/mcp"),
  SERVICE_TOKEN: z.string().min(16).default("dev-service-token-change-me"),
  WEB_URL: z.string().default("http://localhost:3000"),
  DEFAULT_TIMEZONE: z.string().default("Asia/Kolkata"),
  MAX_AGENT_STEPS: z.coerce.number().int().min(1).max(15).default(8),
});

export type Env = z.infer<typeof Env>;
export const loadEnv = (env: NodeJS.ProcessEnv = process.env): Env => Env.parse(env);
