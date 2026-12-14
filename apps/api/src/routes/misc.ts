/** Agent memory, profile + resume versions, LLM usage/quota, reminders and chat links. */
import { randomInt } from "node:crypto";
import { MasterResume, MemoryMessage, TailoredResume } from "@jobpilot/contracts";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { principal, requireScope, requireService } from "../auth";
import { decrypt } from "../crypto";
import { body, notFound, uuidParam } from "../http";
import { recordEvent } from "../services/applications";
import type { AppEnv } from "../types";

export const misc = new Hono<AppEnv>();

// ---------- agent memory (the agent server holds no data of its own) ----------

misc.get("/memory/:threadId", async (c) => {
  const { userId } = principal(c);
  const threadId = c.req.param("threadId");
  const limit = Math.min(Number(c.req.query("limit") ?? 20), 100);
  const rows = await c.var.sql`
    SELECT role, content, created_at FROM (
      SELECT id, role, content, created_at FROM agent_memory WHERE user_id = ${userId} AND thread_id = ${threadId} ORDER BY id DESC LIMIT ${limit}
    ) t ORDER BY id`;
  return c.json({ messages: rows });
});

misc.post("/memory/:threadId", async (c) => {
  const { userId } = principal(c);
  const threadId = c.req.param("threadId").slice(0, 100);
  const { messages } = await body(c, z.object({ messages: z.array(MemoryMessage).min(1).max(20) }));
  await c.var.sql`
    INSERT INTO agent_memory (user_id, thread_id, role, content)
    SELECT ${userId}, ${threadId}, r, ct FROM unnest(${messages.map((m) => m.role)}::text[], ${messages.map((m) => m.content.slice(0, 20_000))}::text[]) AS t(r, ct)`;
  return c.json({ saved: messages.length }, 201);
});

// ---------- profile and resume ----------

misc.get("/profile", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const [p] = await c.var.sql`SELECT master_resume, target_roles, locations, updated_at FROM profiles WHERE user_id = ${userId}`;
  return c.json(p ?? { masterResume: null, targetRoles: [], locations: [] });
});

misc.put("/profile", requireScope("resume:write"), async (c) => {
  const { userId } = principal(c);
  const input = await body(c, z.object({ masterResume: MasterResume.optional(), targetRoles: z.array(z.string()).optional(), locations: z.array(z.string()).optional() }));
  await c.var.sql`
    INSERT INTO profiles (user_id, master_resume, target_roles, locations)
    VALUES (${userId}, ${input.masterResume ? c.var.sql.json(input.masterResume as never) : null}, ${input.targetRoles ?? []}, ${input.locations ?? []})
    ON CONFLICT (user_id) DO UPDATE SET
      master_resume = COALESCE(EXCLUDED.master_resume, profiles.master_resume),
      target_roles = CASE WHEN ${input.targetRoles !== undefined} THEN EXCLUDED.target_roles ELSE profiles.target_roles END,
      locations = CASE WHEN ${input.locations !== undefined} THEN EXCLUDED.locations ELSE profiles.locations END,
      updated_at = now()`;
  return c.json({ saved: true });
});

misc.post("/applications/:id/resume-versions", requireScope("resume:write"), async (c) => {
  const { userId, via } = principal(c);
  const id = uuidParam(c, "id");
  const resume = await body(c, TailoredResume);
  const row = await c.var.sql.begin(async (tx) => {
    const [a] = await tx`SELECT 1 FROM applications WHERE id = ${id} AND user_id = ${userId}`;
    if (!a) throw notFound("application not found");
    const [v] = await tx<{ id: string }[]>`
      INSERT INTO resume_versions (user_id, application_id, resume, match_score) VALUES (${userId}, ${id}, ${tx.json(resume as never)}, ${Math.round(resume.matchScore)})
      RETURNING id, created_at`;
    await tx`UPDATE applications SET match_score = ${Math.round(resume.matchScore)} WHERE id = ${id}`;
    await recordEvent(tx, { userId, applicationId: id, type: "resume_tailored", source: via === "token" ? "mcp" : "chat", payload: { versionId: v!.id, matchScore: resume.matchScore } });
    return v;
  });
  return c.json(row, 201);
});

misc.get("/applications/:id/resume-versions", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const id = uuidParam(c, "id");
  const rows = await c.var.sql`SELECT id, resume, match_score, feedback, created_at FROM resume_versions WHERE application_id = ${id} AND user_id = ${userId} ORDER BY created_at DESC`;
  return c.json({ items: rows });
});

misc.post("/resume-versions/:id/feedback", requireScope("resume:write"), async (c) => {
  const { userId } = principal(c);
  const id = uuidParam(c, "id");
  const { value } = await body(c, z.object({ value: z.union([z.literal(1), z.literal(-1)]) }));
  const rows = await c.var.sql`UPDATE resume_versions SET feedback = ${value} WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
  if (!rows.length) throw notFound();
  return c.json({ saved: true });
});

// ---------- LLM usage and quotas ----------

/** Agents ask before each model call. Counts successful calls since midnight UTC. */
misc.get("/llm/quota", async (c) => {
  const { userId } = principal(c);
  const [row] = await c.var.sql<{ used: number; quota: number }[]>`
    SELECT (SELECT count(*)::int FROM llm_calls WHERE user_id = ${userId} AND ok AND created_at >= date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc') AS used,
           daily_llm_quota AS quota
    FROM users WHERE id = ${userId}`;
  if (!row) throw notFound();
  return c.json({ used: row.used, quota: row.quota, remaining: Math.max(0, row.quota - row.used) });
});

const UsageRecord = z.object({
  alias: z.string(),
  provider: z.string(),
  model: z.string(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  costUsd: z.number().min(0),
  latencyMs: z.number().int().min(0),
  ok: z.boolean(),
  error: z.string().optional(),
});

misc.post("/llm/usage", async (c) => {
  const p = principal(c);
  const { records } = await body(c, z.object({ records: z.array(UsageRecord).min(1).max(50) }));
  for (const r of records) {
    await c.var.sql`
      INSERT INTO llm_calls (user_id, alias, provider, model, tokens_in, tokens_out, cost_usd, latency_ms, ok, error)
      VALUES (${p.userId}, ${r.alias}, ${r.provider}, ${r.model}, ${r.inputTokens}, ${r.outputTokens}, ${r.costUsd}, ${r.latencyMs}, ${r.ok}, ${r.error ?? null})`;
  }
  return c.json({ saved: records.length }, 201);
});

/** Admin: cost per user and provider health over the last 7 days. */
misc.get("/admin/llm", requireScope("admin"), async (c) => {
  if (!principal(c).isAdmin) throw new HTTPException(403, { message: "admins only" });
  const rows = await c.var.sql`
    SELECT provider, model, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS failures,
           round(sum(cost_usd)::numeric, 4)::float AS cost_usd, percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::int AS p95_ms
    FROM llm_calls WHERE created_at > now() - interval '7 days' GROUP BY provider, model ORDER BY calls DESC`;
  return c.json({ items: rows });
});

// ---------- worker: reminders, digests, Gmail connections ----------

misc.get("/internal/reminders/due", requireService, async (c) => {
  const rows = await c.var.sql`
    SELECT r.id, r.user_id, r.text, r.due_at, j.company, j.title
    FROM reminders r LEFT JOIN applications a ON a.id = r.application_id LEFT JOIN jobs j ON j.id = a.job_id
    WHERE r.sent_at IS NULL AND r.due_at <= now() ORDER BY r.due_at LIMIT 500`;
  return c.json({ items: rows });
});

misc.post("/internal/reminders/:id/sent", requireService, async (c) => {
  const id = uuidParam(c, "id");
  await c.var.sql`UPDATE reminders SET sent_at = now() WHERE id = ${id}`;
  return c.json({ ok: true });
});

/** Users with a linked chat account, for the morning digest. */
misc.get("/internal/chat-links", requireService, async (c) => {
  const rows = await c.var.sql`SELECT provider, external_id, user_id FROM chat_links ORDER BY user_id`;
  return c.json({ items: rows });
});

misc.get("/internal/gmail/connections", requireService, async (c) => {
  const rows = await c.var.sql<{ userId: string; encryptedToken: string; syncCursor: string | null }[]>`
    SELECT user_id, encrypted_token, sync_cursor FROM oauth_connections WHERE provider = 'gmail'`;
  return c.json({
    items: rows.map((r) => ({ userId: r.userId, refreshToken: decrypt(r.encryptedToken, c.var.env.ENCRYPTION_KEY), cursor: r.syncCursor })),
  });
});

misc.put("/internal/gmail/cursor", requireService, async (c) => {
  const { userId, cursor } = await body(c, z.object({ userId: z.string().uuid(), cursor: z.string().max(100) }));
  await c.var.sql`UPDATE oauth_connections SET sync_cursor = ${cursor}, last_synced_at = now() WHERE user_id = ${userId} AND provider = 'gmail'`;
  return c.json({ ok: true });
});

// ---------- linking Telegram / Slack ----------

/** Pending link codes live for 10 minutes, in memory (one API instance in v1). */
const linkCodes = new Map<string, { userId: string; expires: number }>();

misc.post("/chat-links/code", async (c) => {
  const { userId, via } = principal(c);
  if (via !== "session") throw new HTTPException(403, { message: "link chat apps from the web app" });
  const code = String(randomInt(100000, 999999));
  linkCodes.set(code, { userId, expires: Date.now() + 600_000 });
  return c.json({ code, expiresInSeconds: 600 });
});

misc.post("/internal/chat-links/claim", requireService, async (c) => {
  const { provider, externalId, code } = await body(c, z.object({ provider: z.enum(["telegram", "slack"]), externalId: z.string().min(1), code: z.string() }));
  const entry = linkCodes.get(code);
  linkCodes.delete(code);
  if (!entry || entry.expires < Date.now()) throw new HTTPException(400, { message: "invalid or expired code" });
  await c.var.sql`
    INSERT INTO chat_links (provider, external_id, user_id) VALUES (${provider}, ${externalId}, ${entry.userId})
    ON CONFLICT (provider, external_id) DO UPDATE SET user_id = EXCLUDED.user_id`;
  return c.json({ userId: entry.userId });
});

misc.get("/internal/chat-links/:provider/:externalId", requireService, async (c) => {
  const [row] = await c.var.sql`SELECT user_id FROM chat_links WHERE provider = ${c.req.param("provider")} AND external_id = ${c.req.param("externalId")}`;
  if (!row) throw notFound();
  return c.json(row);
});
