import { randomBytes } from "node:crypto";
import { CreateTokenInput } from "@jobpilot/contracts";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { hashToken, newPersonalToken, principal, requireService, signSession } from "../auth";
import { encrypt } from "../crypto";
import { body, notFound, uuidParam } from "../http";
import type { AppEnv } from "../types";

export const auth = new Hono<AppEnv>();

const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/** Passwordless login for local development (DEV_LOGIN=true only). */
auth.post("/auth/dev-login", async (c) => {
  if (!c.var.env.DEV_LOGIN) throw notFound();
  const { email, name } = await body(c, z.object({ email: z.string().email(), name: z.string().max(100).default("") }));
  const [user] = await c.var.sql<{ id: string }[]>`
    INSERT INTO users (email, name) VALUES (${email.toLowerCase()}, ${name})
    ON CONFLICT (email) DO UPDATE SET name = COALESCE(NULLIF(EXCLUDED.name, ''), users.name)
    RETURNING id`;
  const token = await signSession(c.var.env.JWT_SECRET, user!.id, c.var.env.SESSION_TTL_HOURS);
  return c.json({ token, userId: user!.id });
});

/**
 * Google sign-in (OpenID Connect, authorization-code flow).
 * ?gmail=1 also asks for read-only Gmail access, which the worker uses to sync.
 */
auth.get("/auth/google/start", (c) => {
  const { GOOGLE_CLIENT_ID, API_URL } = c.var.env;
  if (!GOOGLE_CLIENT_ID) throw new HTTPException(501, { message: "Google sign-in is not configured" });
  const state = randomBytes(16).toString("base64url");
  const withGmail = c.req.query("gmail") === "1";
  setCookie(c, "oauth_state", `${state}.${withGmail ? 1 : 0}`, { httpOnly: true, sameSite: "Lax", maxAge: 600, path: "/auth" });
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: `${API_URL}/auth/google/callback`,
    response_type: "code",
    scope: ["openid", "email", "profile", ...(withGmail ? [GMAIL_SCOPE] : [])].join(" "),
    state,
    ...(withGmail ? { access_type: "offline", prompt: "consent", include_granted_scopes: "true" } : {}),
  });
  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

auth.get("/auth/google/callback", async (c) => {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, API_URL, WEB_URL, JWT_SECRET, SESSION_TTL_HOURS, ENCRYPTION_KEY } = c.var.env;
  const [expected, gmailFlag] = (getCookie(c, "oauth_state") ?? "").split(".");
  if (!expected || c.req.query("state") !== expected) throw new HTTPException(400, { message: "state mismatch" });
  const code = c.req.query("code");
  if (!code || !GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) throw new HTTPException(400, { message: "missing code" });

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET, redirect_uri: `${API_URL}/auth/google/callback`, grant_type: "authorization_code" }),
  });
  if (!res.ok) throw new HTTPException(502, { message: "Google token exchange failed" });
  const tokens = (await res.json()) as { id_token: string; refresh_token?: string; scope?: string };

  // Verify the ID token's signature, issuer and audience: never trust it unverified.
  const { payload } = await jwtVerify(tokens.id_token, GOOGLE_JWKS, { issuer: ["https://accounts.google.com", "accounts.google.com"], audience: GOOGLE_CLIENT_ID });
  if (!payload.email || payload.email_verified !== true) throw new HTTPException(403, { message: "email not verified" });

  const [user] = await c.var.sql<{ id: string }[]>`
    INSERT INTO users (email, name, google_sub) VALUES (${String(payload.email).toLowerCase()}, ${String(payload.name ?? "")}, ${payload.sub!})
    ON CONFLICT (email) DO UPDATE SET google_sub = EXCLUDED.google_sub
    RETURNING id`;

  if (gmailFlag === "1" && tokens.refresh_token && tokens.scope?.includes(GMAIL_SCOPE)) {
    await c.var.sql`
      INSERT INTO oauth_connections (user_id, provider, encrypted_token, scopes)
      VALUES (${user!.id}, 'gmail', ${encrypt(tokens.refresh_token, ENCRYPTION_KEY)}, ${[GMAIL_SCOPE]})
      ON CONFLICT (user_id, provider) DO UPDATE SET encrypted_token = EXCLUDED.encrypted_token, scopes = EXCLUDED.scopes`;
  }
  const session = await signSession(JWT_SECRET, user!.id, SESSION_TTL_HOURS);
  // Hand the session to the web app in the fragment, which is never sent to servers or logs.
  return c.redirect(`${WEB_URL}/auth/callback#token=${session}`);
});

auth.get("/me", async (c) => {
  const p = principal(c);
  const [user] = await c.var.sql`
    SELECT u.id, u.email, u.name, u.is_admin, u.daily_llm_quota,
           EXISTS (SELECT 1 FROM oauth_connections o WHERE o.user_id = u.id AND o.provider = 'gmail') AS gmail_connected
    FROM users u WHERE u.id = ${p.userId}`;
  return c.json({ ...user, scopes: [...p.scopes], via: p.via });
});

/** Personal access tokens: what you paste into Claude, Cursor or a script. Shown once. */
auth.post("/tokens", async (c) => {
  const p = principal(c);
  if (p.via !== "session") throw new HTTPException(403, { message: "create tokens from the web app" });
  const input = await body(c, CreateTokenInput);
  const token = newPersonalToken();
  const [row] = await c.var.sql`
    INSERT INTO api_tokens (user_id, name, token_hash, scopes, expires_at)
    VALUES (${p.userId}, ${input.name}, ${hashToken(token)}, ${input.scopes}, ${new Date(Date.now() + input.expiresInDays * 864e5)})
    RETURNING id, name, scopes, expires_at`;
  return c.json({ ...row, token }, 201);
});

auth.get("/tokens", async (c) => {
  const p = principal(c);
  const rows = await c.var.sql`
    SELECT id, name, scopes, expires_at, last_used_at, created_at FROM api_tokens
    WHERE user_id = ${p.userId} AND revoked_at IS NULL ORDER BY created_at DESC`;
  return c.json({ items: rows });
});

auth.delete("/tokens/:id", async (c) => {
  const p = principal(c);
  const id = uuidParam(c, "id");
  const rows = await c.var.sql`UPDATE api_tokens SET revoked_at = now() WHERE id = ${id} AND user_id = ${p.userId} AND revoked_at IS NULL RETURNING id`;
  if (!rows.length) throw notFound();
  return c.json({ revoked: true });
});

/** Delete everything about the caller. */
auth.delete("/me", async (c) => {
  const p = principal(c);
  if (p.via !== "session") throw new HTTPException(403, { message: "delete your account from the web app" });
  await c.var.sql`DELETE FROM users WHERE id = ${p.userId}`;
  return c.json({ deleted: true });
});

/** Short-lived session for a user, so the worker can call the agent server on their behalf (Telegram chat). */
auth.post("/internal/sessions", requireService, async (c) => {
  const { userId } = await body(c, z.object({ userId: z.string().uuid() }));
  const token = await signSession(c.var.env.JWT_SECRET, userId, 1);
  return c.json({ token });
});
