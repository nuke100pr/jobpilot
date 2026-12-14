/**
 * Business rules for applications. Every path that changes an application
 * (extension, board, chat, MCP, email pipeline, review) goes through these
 * functions, so every change writes the same event and follows the same rules.
 */
import type { ApplicationStatus, EventSource, SignalKind } from "@jobpilot/contracts";
import type { Db as Tx } from "@jobpilot/db";

const RANK: Record<ApplicationStatus, number> = {
  saved: 0,
  applied: 1,
  assessment: 2,
  interview: 3,
  offer: 4,
  rejected: 5,
  withdrawn: 5,
  ghosted: -1,
};

/**
 * Should an automatic signal (an email) move the status? Emails arrive out of
 * order and get re-sent; an old "application received" must not drag an
 * application back from "interview". People are trusted to move it anywhere.
 */
export function isForwardMove(current: ApplicationStatus, next: ApplicationStatus): boolean {
  if (current === next) return false;
  if (current === "rejected" || current === "withdrawn") return next === "offer";
  if (next === "rejected" || next === "offer") return true;
  return RANK[next] > RANK[current];
}

export const FOLLOW_UP_DAYS = 10;

export async function recordEvent(
  tx: Tx,
  e: { userId: string; applicationId: string; type: string; source: EventSource; payload?: Record<string, unknown>; confidence?: number | null },
): Promise<number> {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO events (user_id, application_id, type, payload, source, confidence)
    VALUES (${e.userId}, ${e.applicationId}, ${e.type}, ${tx.json((e.payload ?? {}) as never)}, ${e.source}, ${e.confidence ?? null})
    RETURNING id`;
  return Number(row!.id);
}

export async function addSignals(tx: Tx, userId: string, applicationId: string, signals: Array<{ kind: SignalKind; value: string }>, source: string): Promise<void> {
  const clean = signals.filter((s) => s.value && s.value.length <= 500);
  if (!clean.length) return;
  await tx`
    INSERT INTO match_signals (user_id, application_id, kind, value, source)
    SELECT ${userId}, ${applicationId}, k, v, ${source}
    FROM unnest(${clean.map((s) => s.kind)}::text[], ${clean.map((s) => s.value.toLowerCase())}::text[]) AS t(k, v)
    ON CONFLICT (application_id, kind, value) DO NOTHING`;
}

export interface StatusChange {
  userId: string;
  applicationId: string;
  status: ApplicationStatus;
  source: EventSource;
  at?: Date;
  note?: string;
  confidence?: number | null;
  /** Only move forward (used for automatic changes). */
  forwardOnly?: boolean;
  extra?: Record<string, unknown>;
}

/** Returns the event id, or null when nothing changed. */
export async function setStatus(tx: Tx, ch: StatusChange): Promise<number | null> {
  const [app] = await tx<{ status: ApplicationStatus; appliedAt: Date | null }[]>`
    SELECT status, applied_at FROM applications WHERE id = ${ch.applicationId} AND user_id = ${ch.userId} FOR UPDATE`;
  if (!app) return null;
  if (app.status === ch.status) return null;
  if (ch.forwardOnly && !isForwardMove(app.status, ch.status)) return null;

  const at = ch.at ?? new Date();
  // What to do next, by default, after this change.
  let nextAction: string | null = null;
  let nextActionAt: Date | null = null;
  if (ch.status === "applied") {
    nextAction = "Follow up if no reply";
    nextActionAt = new Date(at.getTime() + FOLLOW_UP_DAYS * 864e5);
  } else if (ch.status === "interview" && at.getTime() > Date.now()) {
    nextAction = "Interview";
    nextActionAt = at;
  } else if (ch.status === "assessment" && at.getTime() > Date.now()) {
    nextAction = "Assessment due";
    nextActionAt = at;
  }

  await tx`
    UPDATE applications SET
      status = ${ch.status},
      status_changed_at = now(),
      applied_at = CASE WHEN ${ch.status} = 'applied' AND applied_at IS NULL THEN ${at} ELSE applied_at END,
      next_action = ${nextAction},
      next_action_at = ${nextActionAt}
    WHERE id = ${ch.applicationId}`;

  return recordEvent(tx, {
    userId: ch.userId,
    applicationId: ch.applicationId,
    type: "status_changed",
    source: ch.source,
    confidence: ch.confidence,
    payload: { from: app.status, to: ch.status, at: at.toISOString(), ...(ch.note ? { note: ch.note } : {}), prevAppliedAt: app.appliedAt, ...ch.extra },
  });
}

/** Undo a status change by restoring what it replaced (only if nothing changed since). */
export async function undoEvent(tx: Tx, userId: string, eventId: number): Promise<"undone" | "not_undoable" | "stale"> {
  const [ev] = await tx<{ applicationId: string; type: string; payload: { from?: ApplicationStatus; to?: ApplicationStatus; prevAppliedAt?: string | null }; undoneAt: Date | null }[]>`
    SELECT application_id, type, payload, undone_at FROM events WHERE id = ${eventId} AND user_id = ${userId} FOR UPDATE`;
  if (!ev || ev.undoneAt || ev.type !== "status_changed" || !ev.payload.from) return "not_undoable";
  const [app] = await tx<{ status: ApplicationStatus }[]>`SELECT status FROM applications WHERE id = ${ev.applicationId} FOR UPDATE`;
  if (!app || app.status !== ev.payload.to) return "stale";
  await tx`
    UPDATE applications SET status = ${ev.payload.from}, status_changed_at = now(), applied_at = ${ev.payload.prevAppliedAt ?? null}
    WHERE id = ${ev.applicationId}`;
  await tx`UPDATE events SET undone_at = now() WHERE id = ${eventId}`;
  await recordEvent(tx, { userId, applicationId: ev.applicationId, type: "undo", source: "user", payload: { undid: eventId, restored: ev.payload.from } });
  return "undone";
}
