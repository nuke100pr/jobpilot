import { Hono } from "hono";
import { principal, requireScope } from "../auth";
import type { AppEnv } from "../types";

export const insights = new Hono<AppEnv>();

/**
 * Analytics over your own pipeline. Each number is one aggregate query; the
 * (user_id, status, status_changed_at) index serves most of them.
 */
insights.get("/insights", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const sql = c.var.sql;
  const [byStatus, bySource, weekly, responseTime] = await Promise.all([
    sql`SELECT status, count(*)::int AS n FROM applications WHERE user_id = ${userId} GROUP BY status ORDER BY n DESC`,
    // Response rate = share of applied jobs that got any reply (assessment, interview, offer or rejection).
    sql`SELECT j.source,
               count(*) FILTER (WHERE a.applied_at IS NOT NULL)::int AS applied,
               count(*) FILTER (WHERE a.status IN ('assessment', 'interview', 'offer', 'rejected'))::int AS responded,
               count(*) FILTER (WHERE a.status IN ('interview', 'offer'))::int AS interviews
        FROM applications a JOIN jobs j ON j.id = a.job_id
        WHERE a.user_id = ${userId}
        GROUP BY j.source ORDER BY applied DESC`,
    sql`SELECT date_trunc('week', applied_at)::date AS week, count(*)::int AS applied
        FROM applications WHERE user_id = ${userId} AND applied_at > now() - interval '12 weeks'
        GROUP BY 1 ORDER BY 1`,
    // Days from applying to the first reply that changed the status.
    sql`SELECT round(avg(extract(epoch FROM first_reply - a.applied_at) / 86400)::numeric, 1)::float AS avg_days
        FROM applications a
        JOIN LATERAL (
          SELECT min(e.created_at) AS first_reply FROM events e
          WHERE e.application_id = a.id AND e.type = 'status_changed' AND e.payload->>'to' IN ('assessment', 'interview', 'offer', 'rejected')
        ) r ON r.first_reply IS NOT NULL
        WHERE a.user_id = ${userId} AND a.applied_at IS NOT NULL`,
  ]);
  return c.json({
    byStatus,
    bySource: bySource.map((r) => ({ ...r, responseRate: r.applied ? Math.round((100 * r.responded) / r.applied) : null })),
    appliedPerWeek: weekly,
    avgDaysToFirstReply: responseTime[0]?.avgDays ?? null,
  });
});
