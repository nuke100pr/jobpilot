/**
 * The email pipeline's server side. The worker has already filtered the email
 * and the agent server has classified it; here we link it to applications.
 */
import { CLASSIFICATION_TO_STATUS, type MatchOutcome, type ProcessEmailInput } from "@jobpilot/contracts";
import {
  decideMatch,
  emailAddress,
  emailSignals,
  fingerprint,
  normalizeCompany,
  scoreCandidate,
  signalsToLearn,
  titleAliases,
  type Candidate,
  type EmailFacts,
  type Signal,
} from "@jobpilot/core";
import type { Sql, Tx } from "@jobpilot/db";
import { addSignals, recordEvent, setStatus } from "./applications";


export interface ProcessResult {
  outcome: MatchOutcome;
  emailId: string | null;
  applicationIds: string[];
  candidates?: Array<{ applicationId: string; score: number; reasons: string[]; company: string; title: string }>;
}

const OPEN = ["saved", "applied", "assessment", "interview", "offer"];

function toFacts(e: ProcessEmailInput): EmailFacts {
  return {
    threadId: e.threadId,
    from: e.from,
    subject: e.subject,
    body: e.body,
    receivedAt: new Date(e.receivedAt),
    classification: e.extracted.classification,
    company: e.extracted.company,
    roleTitle: e.extracted.roleTitle,
    jobIds: e.extracted.jobIds,
    links: e.extracted.links,
  };
}

/** First future date the email mentions (interview slot, assessment deadline). */
function firstFutureDate(dates: string[], after: Date): Date | undefined {
  return dates
    .map((d) => new Date(d))
    .filter((d) => !Number.isNaN(d.getTime()) && d.getTime() > after.getTime())
    .sort((a, b) => a.getTime() - b.getTime())[0];
}

export async function linkEmail(
  tx: Tx,
  userId: string,
  emailId: string,
  facts: EmailFacts,
  dates: string[],
  applicationId: string,
  how: { linkedBy: "auto" | "user"; score?: number; reasons?: string[] },
): Promise<void> {
  await tx`
    INSERT INTO email_links (email_id, application_id, linked_by, score)
    VALUES (${emailId}, ${applicationId}, ${how.linkedBy}, ${how.score ?? null})
    ON CONFLICT DO NOTHING`;
  // Remember this thread, sender and links: the next email in the conversation matches by itself.
  await addSignals(tx, userId, applicationId, signalsToLearn(facts), how.linkedBy === "auto" ? "email" : "user_review");
  const confidence = how.linkedBy === "auto" ? Math.min(1, (how.score ?? 0) / 150) : 1;
  await recordEvent(tx, {
    userId,
    applicationId,
    type: "email",
    source: how.linkedBy === "auto" ? "email" : "review",
    confidence,
    payload: { emailId, classification: facts.classification, subject: facts.subject, from: facts.from, reasons: how.reasons ?? [] },
  });
  const next = CLASSIFICATION_TO_STATUS[facts.classification];
  if (next) {
    await setStatus(tx, {
      userId,
      applicationId,
      status: next,
      source: how.linkedBy === "auto" ? "email" : "review",
      confidence,
      at: next === "interview" || next === "assessment" ? (firstFutureDate(dates, facts.receivedAt) ?? facts.receivedAt) : facts.receivedAt,
      forwardOnly: true,
      extra: { emailId },
    });
  }
}

export async function processEmail(sql: Sql, userId: string, input: ProcessEmailInput): Promise<ProcessResult> {
  return sql.begin(async (tx) => {
    // Idempotency: the unique (user_id, gmail_id) makes a re-delivered email a no-op.
    const inserted = await tx<{ id: string }[]>`
      INSERT INTO emails (user_id, gmail_id, thread_id, sender, subject, snippet, received_at, classification, extracted)
      VALUES (${userId}, ${input.gmailId}, ${input.threadId}, ${input.from}, ${input.subject}, ${input.snippet.slice(0, 500)},
              ${new Date(input.receivedAt)}, ${input.extracted.classification}, ${tx.json(input.extracted as never)})
      ON CONFLICT (user_id, gmail_id) DO NOTHING
      RETURNING id`;
    const emailId = inserted[0]?.id;
    if (!emailId) return { outcome: "duplicate", emailId: null, applicationIds: [] };

    const facts = toFacts(input);
    if (input.extracted.classification === "other") {
      await tx`UPDATE emails SET match_status = 'ignored' WHERE id = ${emailId}`;
      return { outcome: "ignored", emailId, applicationIds: [] };
    }

    // 1. Every application sharing at least one clue with this email (one indexed query).
    const signals = emailSignals(facts);
    const shared = await tx<{ applicationId: string; kind: Signal["kind"]; value: string }[]>`
      SELECT application_id, kind, value FROM match_signals
      WHERE user_id = ${userId}
        AND (kind, value) IN (SELECT * FROM unnest(${signals.map((s) => s.kind)}::text[], ${signals.map((s) => s.value)}::text[]))`;
    const companyNorm = input.extracted.company ? normalizeCompany(input.extracted.company) : null;

    // 2. Plus applications at the same company by name (catches the first email from a new domain).
    const rows = await tx<{ id: string; company: string; companyNorm: string; title: string; status: string; appliedAt: Date | null }[]>`
      SELECT a.id, j.company, j.company_norm, j.title, a.status, a.applied_at
      FROM applications a JOIN jobs j ON j.id = a.job_id
      WHERE a.user_id = ${userId} AND a.status <> 'withdrawn'
        AND (a.id IN (SELECT unnest(${[...new Set(shared.map((s) => s.applicationId))]}::uuid[]))
             OR (${companyNorm}::text IS NOT NULL AND j.company_norm = ${companyNorm}))`;

    const openByCompany = new Map<string, number>();
    if (rows.length) {
      const counts = await tx<{ companyNorm: string; n: number }[]>`
        SELECT j.company_norm, count(*)::int AS n FROM applications a JOIN jobs j ON j.id = a.job_id
        WHERE a.user_id = ${userId} AND a.status IN ${tx(OPEN)} AND j.company_norm IN ${tx([...new Set(rows.map((r) => r.companyNorm))])}
        GROUP BY j.company_norm`;
      for (const c of counts) openByCompany.set(c.companyNorm, c.n);
    }

    const candidates: Candidate[] = rows.map((r) => ({
      applicationId: r.id,
      company: r.company,
      jobTitle: r.title,
      appliedAt: r.appliedAt,
      sharedSignals: shared.filter((s) => s.applicationId === r.id).map((s) => ({ kind: s.kind, value: s.value })),
      openAtCompany: openByCompany.get(r.companyNorm) ?? 0,
    }));

    // 3. Score and decide.
    const decision = decideMatch(candidates.map((c) => scoreCandidate(facts, c)));
    const describe = (id: string) => rows.find((r) => r.id === id)!;
    const ranked = decision.ranked.map((r) => ({ ...r, company: describe(r.applicationId).company, title: describe(r.applicationId).title }));

    if (decision.outcome === "auto_linked") {
      await tx`UPDATE emails SET match_status = 'auto_linked', match_candidates = ${tx.json(ranked as never)} WHERE id = ${emailId}`;
      await linkEmail(tx, userId, emailId, facts, input.extracted.dates, decision.applicationId, { linkedBy: "auto", score: decision.score, reasons: decision.reasons });
      return { outcome: "auto_linked", emailId, applicationIds: [decision.applicationId], candidates: ranked };
    }

    if (decision.outcome === "needs_review") {
      await tx`UPDATE emails SET match_status = 'needs_review', match_candidates = ${tx.json(ranked as never)} WHERE id = ${emailId}`;
      return { outcome: "needs_review", emailId, applicationIds: [], candidates: ranked };
    }

    // 4. No candidate at all: an application the user never saved ("You applied to CRED").
    const isApplicationEvent = input.extracted.classification !== "recruiter_message";
    if (isApplicationEvent && input.extracted.company) {
      const title = input.extracted.roleTitle ?? "Unknown role";
      const company = input.extracted.company;
      const [job] = await tx<{ id: string }[]>`
        INSERT INTO jobs (user_id, source, external_id, fingerprint, url, company, company_norm, title)
        VALUES (${userId}, 'email', NULL, ${fingerprint(company, title)}, ${`mailto:${emailAddress(input.from)}`}, ${company}, ${normalizeCompany(company)}, ${title})
        ON CONFLICT (user_id, fingerprint) WHERE external_id IS NULL DO UPDATE SET updated_at = now()
        RETURNING id`;
      const [app] = await tx<{ id: string }[]>`
        INSERT INTO applications (user_id, job_id, status) VALUES (${userId}, ${job!.id}, 'saved')
        ON CONFLICT (job_id) DO UPDATE SET job_id = EXCLUDED.job_id
        RETURNING id`;
      await addSignals(tx, userId, app!.id, [
        { kind: "company", value: normalizeCompany(company) },
        ...titleAliases(title).map((v) => ({ kind: "title_alias" as const, value: v })),
      ], "email");
      await recordEvent(tx, { userId, applicationId: app!.id, type: "saved", source: "email", payload: { fromEmail: emailId } });
      await tx`UPDATE emails SET match_status = 'new_application' WHERE id = ${emailId}`;
      await linkEmail(tx, userId, emailId, facts, input.extracted.dates, app!.id, { linkedBy: "auto", score: 0, reasons: ["created from this email"] });
      return { outcome: "new_application", emailId, applicationIds: [app!.id] };
    }

    await tx`UPDATE emails SET match_status = 'ignored' WHERE id = ${emailId}`;
    return { outcome: "ignored", emailId, applicationIds: [] };
  });
}

/** The user answers "which application is this email about?" */
export async function resolveReview(sql: Sql, userId: string, emailId: string, applicationIds: string[]): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [email] = await tx<{ threadId: string; sender: string; subject: string; receivedAt: Date; classification: string; extracted: ProcessEmailInput["extracted"] }[]>`
      SELECT thread_id, sender, subject, received_at, classification, extracted FROM emails
      WHERE id = ${emailId} AND user_id = ${userId} AND match_status = 'needs_review' FOR UPDATE`;
    if (!email) return false;
    const owned = await tx<{ id: string }[]>`SELECT id FROM applications WHERE user_id = ${userId} AND id IN ${tx(applicationIds.length ? applicationIds : ["00000000-0000-0000-0000-000000000000"])}`;
    const facts: EmailFacts = {
      threadId: email.threadId,
      from: email.sender,
      subject: email.subject,
      body: "",
      receivedAt: email.receivedAt,
      classification: email.extracted.classification,
      company: email.extracted.company,
      roleTitle: email.extracted.roleTitle,
      jobIds: email.extracted.jobIds,
      links: email.extracted.links,
    };
    for (const { id } of owned) {
      await linkEmail(tx, userId, emailId, facts, email.extracted.dates, id, { linkedBy: "user" });
    }
    await tx`UPDATE emails SET match_status = ${owned.length ? "linked" : "ignored"} WHERE id = ${emailId}`;
    return true;
  });
}
