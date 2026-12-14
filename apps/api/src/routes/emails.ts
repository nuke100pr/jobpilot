import { ProcessEmailInput, ResolveReviewInput } from "@jobpilot/contracts";
import { rootDomain } from "@jobpilot/core";
import { Hono } from "hono";
import { principal, requireScope, requireService } from "../auth";
import { body, notFound, uuidParam } from "../http";
import { processEmail, resolveReview } from "../services/emails";
import type { AppEnv } from "../types";

export const emails = new Hono<AppEnv>();

/** Worker: link a classified email to applications. Idempotent per gmail id. */
emails.post("/internal/emails", requireService, async (c) => {
  const { userId } = principal(c);
  const input = await body(c, ProcessEmailInput);
  return c.json(await processEmail(c.var.sql, userId, input));
});

/** Worker: company domains with open applications, for the rule-based pre-filter. */
emails.get("/internal/known-domains", requireService, async (c) => {
  const { userId } = principal(c);
  const rows = await c.var.sql<{ value: string }[]>`
    SELECT DISTINCT s.value FROM match_signals s JOIN applications a ON a.id = s.application_id
    WHERE s.user_id = ${userId} AND s.kind = 'domain' AND a.status NOT IN ('rejected', 'withdrawn')`;
  return c.json({ domains: rows.map((r) => rootDomain(r.value)) });
});

/** Worker: was this gmail id seen already? Lets sync skip the classifier for duplicates. */
emails.get("/internal/emails/seen", requireService, async (c) => {
  const { userId } = principal(c);
  const ids = (c.req.query("ids") ?? "").split(",").filter(Boolean).slice(0, 500);
  const rows = ids.length ? await c.var.sql<{ gmailId: string }[]>`SELECT gmail_id FROM emails WHERE user_id = ${userId} AND gmail_id IN ${c.var.sql(ids)}` : [];
  return c.json({ seen: rows.map((r) => r.gmailId) });
});

/** The "Needs review" inbox. */
emails.get("/review", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const rows = await c.var.sql`
    SELECT id, sender, subject, snippet, received_at, classification, extracted, match_candidates
    FROM emails WHERE user_id = ${userId} AND match_status = 'needs_review'
    ORDER BY received_at DESC LIMIT 50`;
  return c.json({ items: rows });
});

emails.post("/review/:emailId", requireScope("applications:write"), async (c) => {
  const { userId } = principal(c);
  const emailId = uuidParam(c, "emailId");
  const { applicationIds } = await body(c, ResolveReviewInput);
  const ok = await resolveReview(c.var.sql, userId, emailId, applicationIds);
  if (!ok) throw notFound("no pending review for this email");
  return c.json({ resolved: true });
});
