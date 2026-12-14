import { AddContactInput, AddNoteInput, ApplicationQuery, SetReminderInput, UpdateStatusInput } from "@jobpilot/contracts";
import { emailAddress } from "@jobpilot/core";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { principal, requireScope } from "../auth";
import { body, notFound, query, uuidParam } from "../http";
import { addSignals, recordEvent, setStatus, undoEvent } from "../services/applications";
import type { AppEnv } from "../types";

export const applications = new Hono<AppEnv>();

const sourceOf = (via: string) => (via === "token" ? "mcp" : via === "service" ? "chat" : "user");

/**
 * List / search. `q` searches company and title within the user's own jobs.
 * Filtering jobs by user_id as well (not only applications) matters: it lets
 * the prepared statement's generic plan start from the user's few hundred
 * rows instead of every user's jobs (docs/performance.md).
 */
applications.get("/applications", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const { q, status, limit } = query(c, ApplicationQuery);
  const sql = c.var.sql;
  const words = (q ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 5);
  const rows = await sql`
    SELECT a.id, a.status, a.applied_at, a.status_changed_at, a.next_action, a.next_action_at, a.match_score,
           j.id AS job_id, j.company, j.title, j.location, j.url, j.source, j.parse_status
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.user_id = ${userId} AND j.user_id = ${userId}
      ${status ? sql`AND a.status = ${status}` : sql``}
      ${words.length ? sql`AND ${words.map((w) => sql`(j.company || ' ' || j.title) ILIKE ${"%" + w.replace(/[%_\\]/g, "\\$&") + "%"}`).reduce((acc, cur) => sql`${acc} AND ${cur}`)}` : sql``}
    ORDER BY a.status_changed_at DESC
    LIMIT ${limit}`;
  return c.json({ items: rows });
});

/** "What's pending?": due follow-ups, upcoming interviews/assessments, reminders, emails to review. */
applications.get("/pending", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const sql = c.var.sql;
  const horizon = new Date(Date.now() + Number(c.req.query("days") ?? 7) * 864e5);
  const [due, reminders, review] = await Promise.all([
    sql`SELECT a.id, a.status, a.next_action, a.next_action_at, j.company, j.title
        FROM applications a JOIN jobs j ON j.id = a.job_id
        WHERE a.user_id = ${userId} AND a.next_action_at IS NOT NULL AND a.next_action_at <= ${horizon}
          AND a.status NOT IN ('rejected', 'withdrawn', 'offer')
        ORDER BY a.next_action_at`,
    sql`SELECT r.id, r.due_at, r.text, r.application_id FROM reminders r
        WHERE r.user_id = ${userId} AND r.sent_at IS NULL AND r.due_at <= ${horizon} ORDER BY r.due_at`,
    sql`SELECT count(*)::int AS n FROM emails WHERE user_id = ${userId} AND match_status = 'needs_review'`,
  ]);
  return c.json({ due, reminders, emailsToReview: review[0]?.n ?? 0 });
});

applications.get("/applications/:id", requireScope("applications:read"), async (c) => {
  const { userId } = principal(c);
  const id = uuidParam(c, "id");
  const sql = c.var.sql;
  const [app] = await sql`
    SELECT a.id, a.status, a.applied_at, a.status_changed_at, a.next_action, a.next_action_at, a.match_score, a.created_at,
           j.id AS job_id, j.company, j.title, j.location, j.salary, j.skills, j.summary, j.url, j.source, j.parse_status
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.id = ${id} AND a.user_id = ${userId}`;
  if (!app) throw notFound("application not found");
  const [events, emails, contacts] = await Promise.all([
    sql`SELECT id, type, payload, source, confidence, undone_at, created_at FROM events WHERE application_id = ${id} ORDER BY created_at DESC, id DESC LIMIT 100`,
    sql`SELECT e.id, e.sender, e.subject, e.snippet, e.received_at, e.classification, l.linked_by
        FROM email_links l JOIN emails e ON e.id = l.email_id WHERE l.application_id = ${id} ORDER BY e.received_at DESC`,
    sql`SELECT id, name, email, role FROM contacts WHERE application_id = ${id} ORDER BY created_at`,
  ]);
  return c.json({ ...app, events, emails, contacts });
});

applications.post("/applications/:id/status", requireScope("applications:write"), async (c) => {
  const p = principal(c);
  const id = uuidParam(c, "id");
  const input = await body(c, UpdateStatusInput);
  const eventId = await c.var.sql.begin((tx) =>
    setStatus(tx, { userId: p.userId, applicationId: id, status: input.status, source: sourceOf(p.via), at: input.at ? new Date(input.at) : undefined, note: input.note }),
  );
  if (eventId === null) {
    const [exists] = await c.var.sql`SELECT status FROM applications WHERE id = ${id} AND user_id = ${p.userId}`;
    if (!exists) throw notFound("application not found");
    return c.json({ changed: false, status: exists.status });
  }
  return c.json({ changed: true, status: input.status, eventId });
});

applications.post("/applications/:id/notes", requireScope("applications:write"), async (c) => {
  const p = principal(c);
  const id = uuidParam(c, "id");
  const { text } = await body(c, AddNoteInput);
  const eventId = await c.var.sql.begin(async (tx) => {
    const [a] = await tx`SELECT 1 FROM applications WHERE id = ${id} AND user_id = ${p.userId}`;
    if (!a) throw notFound("application not found");
    return recordEvent(tx, { userId: p.userId, applicationId: id, type: "note", source: sourceOf(p.via), payload: { text } });
  });
  return c.json({ eventId }, 201);
});

applications.post("/applications/:id/reminders", requireScope("applications:write"), async (c) => {
  const p = principal(c);
  const id = uuidParam(c, "id");
  const input = await body(c, SetReminderInput);
  const reminder = await c.var.sql.begin(async (tx) => {
    const [a] = await tx`SELECT 1 FROM applications WHERE id = ${id} AND user_id = ${p.userId}`;
    if (!a) throw notFound("application not found");
    const [r] = await tx`INSERT INTO reminders (user_id, application_id, due_at, text) VALUES (${p.userId}, ${id}, ${new Date(input.at)}, ${input.text}) RETURNING id, due_at, text`;
    await recordEvent(tx, { userId: p.userId, applicationId: id, type: "reminder_set", source: sourceOf(p.via), payload: { at: input.at, text: input.text } });
    return r;
  });
  return c.json(reminder, 201);
});

applications.post("/applications/:id/contacts", requireScope("applications:write"), async (c) => {
  const p = principal(c);
  const id = uuidParam(c, "id");
  const input = await body(c, AddContactInput);
  const contact = await c.var.sql.begin(async (tx) => {
    const [a] = await tx`SELECT 1 FROM applications WHERE id = ${id} AND user_id = ${p.userId}`;
    if (!a) throw notFound("application not found");
    const [ct] = await tx`INSERT INTO contacts (user_id, application_id, name, email, role) VALUES (${p.userId}, ${id}, ${input.name}, ${input.email ?? null}, ${input.role ?? null}) RETURNING id, name, email, role`;
    // A named recruiter is a clue for matching future emails.
    await addSignals(tx, p.userId, id, [
      { kind: "recruiter_name", value: input.name.toLowerCase() },
      ...(input.email ? [{ kind: "sender" as const, value: emailAddress(input.email) }] : []),
    ], sourceOf(p.via));
    await recordEvent(tx, { userId: p.userId, applicationId: id, type: "contact_added", source: sourceOf(p.via), payload: { name: input.name, role: input.role } });
    return ct;
  });
  return c.json(contact, 201);
});

applications.post("/events/:eventId/undo", requireScope("applications:write"), async (c) => {
  const { userId } = principal(c);
  const eventId = Number(c.req.param("eventId"));
  if (!Number.isInteger(eventId)) throw notFound();
  const result = await c.var.sql.begin((tx) => undoEvent(tx, userId, eventId));
  if (result === "not_undoable") throw new HTTPException(409, { message: "this change cannot be undone" });
  if (result === "stale") throw new HTTPException(409, { message: "the application changed since; undo the newer change first" });
  return c.json({ undone: true });
});

applications.delete("/applications/:id", requireScope("applications:write"), async (c) => {
  const { userId } = principal(c);
  const id = uuidParam(c, "id");
  const rows = await c.var.sql`
    DELETE FROM jobs WHERE id = (SELECT job_id FROM applications WHERE id = ${id} AND user_id = ${userId}) RETURNING id`;
  if (!rows.length) throw notFound("application not found");
  return c.json({ deleted: true });
});
