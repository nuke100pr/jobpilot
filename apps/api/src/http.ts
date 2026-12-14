import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import type { AppEnv } from "./types";

/** Parse and validate a JSON body against a contract; 400 with details on failure. */
export async function body<T extends z.ZodTypeAny>(c: Context<AppEnv>, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HTTPException(400, { message: "body must be JSON" });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HTTPException(400, { message: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") });
  }
  return parsed.data;
}

export function query<T extends z.ZodTypeAny>(c: Context<AppEnv>, schema: T): z.infer<T> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new HTTPException(400, { message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
  return parsed.data;
}

export const notFound = (what = "not found") => new HTTPException(404, { message: what });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidParam(c: Context<AppEnv>, name: string): string {
  const v = c.req.param(name) ?? "";
  if (!UUID.test(v)) throw notFound();
  return v;
}

/**
 * Fixed-window rate limit per caller (user id, else IP). In-memory, so it
 * limits per API instance: fine for one instance; with several, move the
 * counters to Postgres or Redis (see docs/decisions/0009-rate-limiting.md).
 */
export function rateLimit(perMinute: number): MiddlewareHandler<AppEnv> {
  const windows = new Map<string, { start: number; count: number }>();
  return async (c, next) => {
    if (c.get("isService")) return next();
    const key = c.get("principal")?.userId ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "anon";
    const now = Date.now();
    const w = windows.get(key);
    if (!w || now - w.start >= 60_000) windows.set(key, { start: now, count: 1 });
    else if (++w.count > perMinute) {
      c.header("retry-after", String(Math.ceil((w.start + 60_000 - now) / 1000)));
      throw new HTTPException(429, { message: "too many requests" });
    }
    if (windows.size > 50_000) windows.clear(); // crude memory guard
    return next();
  };
}
