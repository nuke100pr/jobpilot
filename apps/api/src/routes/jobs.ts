import { ParsedJob, SaveJobInput } from "@jobpilot/contracts";
import { canonicalJobKey, fingerprint, normalizeCompany, rootDomain, titleAliases } from "@jobpilot/core";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { principal, requireScope, requireService } from "../auth";
import { body, notFound, uuidParam } from "../http";
import { addSignals, recordEvent } from "../services/applications";
import type { AppEnv } from "../types";

export const jobs = new Hono<AppEnv>();

/** Normalized URL for sites we have no id extractor for. */
function urlKey(url: string): string {
  const u = new URL(url);
  return (u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, "")).toLowerCase();
}

/**
 * Save a job (from the extension, the web app or chat). Returns at once:
 * parsing the page with a model happens in the background (job "parse-job"),
 * so the extension's Save button never waits on an LLM.
 */
jobs.post("/jobs", requireScope("applications:write"), async (c) => {
  const { userId } = principal(c);
  const input = await body(c, SaveJobInput);
  const key = canonicalJobKey(input.url);
  const company = input.company?.trim() || "Unknown company";
  const title = input.title?.trim() || "Untitled role";
  const fp = key ? `${key.source}:${key.externalId}` : input.company && input.title ? fingerprint(input.company, input.title, input.location) : `url:${urlKey(input.url)}`;
  const needsParse = input.pageText.length > 50;

  const result = await c.var.sql.begin(async (tx) => {
    const [job] = await tx<{ id: string; inserted: boolean }[]>`
      INSERT INTO jobs (user_id, source, external_id, fingerprint, url, company, company_norm, title, location, jd_text, parse_status)
      VALUES (${userId}, ${key?.source ?? "web"}, ${key?.externalId ?? null}, ${fp}, ${input.url}, ${company}, ${normalizeCompany(company)},
              ${title}, ${input.location ?? null}, ${input.pageText}, ${needsParse ? "pending" : "parsed"})
      ON CONFLICT ${key ? tx`(user_id, source, external_id) WHERE external_id IS NOT NULL` : tx`(user_id, fingerprint) WHERE external_id IS NULL`}
      DO UPDATE SET updated_at = now()
      RETURNING id, (xmax = 0) AS inserted`;
    const [app] = await tx<{ id: string; status: string; inserted: boolean }[]>`
      INSERT INTO applications (user_id, job_id) VALUES (${userId}, ${job!.id})
      ON CONFLICT (job_id) DO UPDATE SET job_id = EXCLUDED.job_id
      RETURNING id, status, (xmax = 0) AS inserted`;
    if (app!.inserted) {
      await recordEvent(tx, { userId, applicationId: app!.id, type: "saved", source: principal(c).via === "session" ? "extension" : "mcp", payload: { url: input.url } });
      await addSignals(tx, userId, app!.id, [
        ...(key ? [{ kind: "job_id" as const, value: `${key.source}:${key.externalId}` }] : []),
        ...(input.company ? [{ kind: "company" as const, value: normalizeCompany(input.company) }] : []),
        ...(input.title ? titleAliases(input.title).map((v) => ({ kind: "title_alias" as const, value: v })) : []),
      ], "extension");
    }
    return { jobId: job!.id, applicationId: app!.id, status: app!.status, created: app!.inserted };
  });

  if (result.created && needsParse) {
    await c.var.queue.send("parse-job", { userId, jobId: result.jobId }, { singletonKey: result.jobId });
  }
  return c.json(result, result.created ? 201 : 200);
});

/** "Have I saved this already?" for the extension badge. */
jobs.get("/jobs/lookup", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const url = c.req.query("url") ?? "";
  let key;
  try {
    key = canonicalJobKey(url);
    if (!key) urlKey(url);
  } catch {
    throw new HTTPException(400, { message: "url query parameter must be a URL" });
  }
  const rows = key
    ? await c.var.sql`
        SELECT a.id AS application_id, a.status, a.applied_at, a.next_action, a.next_action_at, j.company, j.title
        FROM jobs j JOIN applications a ON a.job_id = j.id
        WHERE j.user_id = ${userId} AND j.source = ${key.source} AND j.external_id = ${key.externalId}`
    : await c.var.sql`
        SELECT a.id AS application_id, a.status, a.applied_at, a.next_action, a.next_action_at, j.company, j.title
        FROM jobs j JOIN applications a ON a.job_id = j.id
        WHERE j.user_id = ${userId} AND j.external_id IS NULL AND j.fingerprint = ${`url:${urlKey(url)}`}`;
  return c.json({ saved: rows.length > 0, application: rows[0] ?? null });
});

jobs.get("/jobs/:id", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const id = uuidParam(c, "id");
  const [job] = await c.var.sql`
    SELECT id, source, external_id, url, company, title, location, salary, skills, summary, jd_text, parse_status, created_at
    FROM jobs WHERE id = ${id} AND user_id = ${userId}`;
  if (!job) throw notFound("job not found");
  return c.json(job);
});

/** Pending parse jobs fetch the text here (service only). */
jobs.get("/internal/jobs/:id", requireService, async (c) => {
  const id = uuidParam(c, "id");
  const [job] = await c.var.sql`SELECT id, user_id, url, company, title, jd_text, parse_status FROM jobs WHERE id = ${id}`;
  if (!job) throw notFound();
  return c.json(job);
});

/** The worker stores what the JD parser extracted (service only). */
jobs.put("/internal/jobs/:id/parsed", requireService, async (c) => {
  const id = uuidParam(c, "id");
  const parsed = await body(c, ParsedJob);
  await c.var.sql.begin(async (tx) => {
    const [job] = await tx<{ userId: string; externalId: string | null }[]>`
      UPDATE jobs SET company = ${parsed.company}, company_norm = ${normalizeCompany(parsed.company)}, title = ${parsed.title},
        location = ${parsed.location}, salary = ${parsed.salary}, skills = ${parsed.skills}, summary = ${parsed.summary},
        parse_status = 'parsed', updated_at = now()
      WHERE id = ${id} RETURNING user_id, external_id`;
    if (!job) throw notFound();
    const [app] = await tx<{ id: string }[]>`SELECT id FROM applications WHERE job_id = ${id}`;
    if (app) {
      await addSignals(tx, job.userId, app.id, [
        { kind: "company", value: normalizeCompany(parsed.company) },
        ...titleAliases(parsed.title).map((v) => ({ kind: "title_alias" as const, value: v })),
        ...(parsed.reqId ? [{ kind: "req_id" as const, value: parsed.reqId }] : []),
        ...(parsed.companyDomain ? [{ kind: "domain" as const, value: rootDomain(parsed.companyDomain) }] : []),
      ], "jd_parser");
    }
  });
  return c.json({ ok: true });
});

jobs.put("/internal/jobs/:id/parse-failed", requireService, async (c) => {
  const id = uuidParam(c, "id");
  await c.var.sql`UPDATE jobs SET parse_status = 'failed', updated_at = now() WHERE id = ${id}`;
  return c.json({ ok: true });
});
