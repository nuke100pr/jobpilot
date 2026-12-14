/**
 * Who is calling, and what may they do?
 *
 * Three kinds of credentials, one Principal shape:
 *  - session JWT     (web app, extension)       -> every scope
 *  - personal token  (MCP clients, scripts)     -> the scopes the user chose
 *  - service token   (worker, agents)           -> acts for one user via X-Acting-User
 *
 * Routes never look at credentials; they ask for a scope with requireScope().
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { SCOPES, type Scope } from "@jobpilot/contracts";
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { jwtVerify, SignJWT } from "jose";
import type { AppEnv } from "./types";

export interface Principal {
  userId: string;
  scopes: Set<Scope>;
  via: "session" | "token" | "service";
  isAdmin: boolean;
}

const PAT_PREFIX = "jp_pat_";

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const newPersonalToken = () => PAT_PREFIX + randomBytes(24).toString("base64url");

export async function signSession(secret: string, userId: string, ttlHours: number): Promise<string> {
  return new SignJWT({ scope: SCOPES.join(" ") })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setIssuer("jobpilot")
    .setExpirationTime(`${ttlHours}h`)
    .sign(new TextEncoder().encode(secret));
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Resolves the caller. Does not reject anonymous requests: requireAuth does. */
export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : (c.req.query("access_token") ?? "");
  if (!token) return next();
  const { env, sql } = c.var;

  if (safeEqual(token, env.SERVICE_TOKEN)) {
    const acting = c.req.header("x-acting-user");
    // A service call without a user may only reach /internal routes.
    c.set("principal", acting ? { userId: acting, scopes: new Set(SCOPES), via: "service", isAdmin: false } : null);
    c.set("isService", true);
    return next();
  }

  if (token.startsWith(PAT_PREFIX)) {
    const rows = await sql<{ id: string; userId: string; scopes: string[]; isAdmin: boolean }[]>`
      UPDATE api_tokens t SET last_used_at = now()
      FROM users u
      WHERE t.token_hash = ${hashToken(token)} AND t.revoked_at IS NULL AND t.expires_at > now() AND u.id = t.user_id
      RETURNING t.id, t.user_id, t.scopes, u.is_admin`;
    const row = rows[0];
    if (!row) throw new HTTPException(401, { message: "invalid or expired token" });
    c.set("principal", { userId: row.userId, scopes: new Set(row.scopes as Scope[]), via: "token", isAdmin: row.isAdmin });
    return next();
  }

  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(env.JWT_SECRET), { issuer: "jobpilot" });
    const scopes = String(payload.scope ?? "").split(" ").filter(Boolean) as Scope[];
    const [user] = await sql<{ isAdmin: boolean }[]>`SELECT is_admin FROM users WHERE id = ${payload.sub!}`;
    if (!user) throw new Error("user gone");
    c.set("principal", { userId: payload.sub!, scopes: new Set(scopes), via: "session", isAdmin: user.isAdmin });
  } catch {
    throw new HTTPException(401, { message: "invalid session" });
  }
  return next();
};

export function principal(c: Context<AppEnv>): Principal {
  const p = c.get("principal");
  if (!p) throw new HTTPException(401, { message: "sign in required" });
  return p;
}

export const requireScope =
  (scope: Scope): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const p = principal(c);
    if (!p.scopes.has(scope) && !(scope === "admin" && p.isAdmin)) {
      throw new HTTPException(403, { message: `missing scope: ${scope}` });
    }
    return next();
  };

export const requireService: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("isService")) throw new HTTPException(403, { message: "service credentials required" });
  return next();
};
