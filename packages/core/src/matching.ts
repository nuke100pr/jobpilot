/**
 * Email -> application matching.
 *
 * An email is compared against every open application that shares at least
 * one "signal" with it (thread id, sender, domain, job id, link, title alias).
 * Each candidate gets a score from the clues it shares. We only act on our own
 * when the best candidate is both strong enough (MIN_SCORE) and clearly ahead
 * of the runner-up (MIN_MARGIN). Otherwise the user decides.
 *
 * Why a margin and not just a threshold: "Razorpay" matches both of your
 * Razorpay applications equally. A high score that is shared is not evidence.
 */
import type { EmailClassification, SignalKind } from "@jobpilot/contracts";
import { canonicalJobKey, jobKeysInText } from "./jobKeys";
import { emailAddress, emailDomain, normalizeCompany, normalizeLink, rootDomain, titleAliases, titleSimilarity } from "./normalize";

export const MATCH_WEIGHTS = {
  sameThread: 100,
  jobId: 100,
  knownLink: 80,
  // An exact title match plus same company (55 + 10) clears MIN_SCORE alone; two
  // applications with the same title tie, and the margin rule sends them to review.
  titleSimilarity: 55, // multiplied by similarity 0..1
  appliedJustBefore: 30,
  onlyOpenAtCompany: 50,
  knownRecruiter: 20,
  sameCompany: 10,
} as const;

export const MIN_SCORE = 60;
export const MIN_MARGIN = 30;
/** A confirmation that arrives this soon after "mark applied" is about that job. */
export const APPLIED_WINDOW_MINUTES = 30;

export interface Signal {
  kind: SignalKind;
  value: string;
}

export interface EmailFacts {
  threadId: string;
  from: string;
  subject: string;
  body: string;
  receivedAt: Date;
  classification: EmailClassification;
  company: string | null;
  roleTitle: string | null;
  jobIds: string[];
  links: string[];
}

/** Everything we can look up in match_signals for this email. */
export function emailSignals(e: EmailFacts): Signal[] {
  const out: Signal[] = [];
  const add = (kind: SignalKind, value: string | null | undefined) => {
    if (value && value.trim()) out.push({ kind, value: value.trim().toLowerCase() });
  };
  add("thread_id", e.threadId);
  add("sender", emailAddress(e.from));
  add("domain", rootDomain(emailDomain(e.from)));
  if (e.company) add("company", normalizeCompany(e.company));
  for (const key of jobKeysInText(`${e.body}\n${e.links.join("\n")}`)) add("job_id", `${key.source}:${key.externalId}`);
  for (const id of e.jobIds) add("req_id", id);
  for (const link of e.links) {
    const key = canonicalJobKey(link);
    if (key) add("job_id", `${key.source}:${key.externalId}`);
    add("link", normalizeLink(link));
  }
  if (e.roleTitle) for (const alias of titleAliases(e.roleTitle)) add("title_alias", alias);
  // de-duplicate
  const seen = new Set<string>();
  return out.filter((s) => {
    const k = `${s.kind}\u0000${s.value}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export interface Candidate {
  applicationId: string;
  company: string;
  jobTitle: string;
  appliedAt: Date | null;
  /** Signals stored for this application that matched the email's signals. */
  sharedSignals: Signal[];
  /** How many open applications the user has at this company. */
  openAtCompany: number;
}

export interface ScoredCandidate {
  applicationId: string;
  score: number;
  reasons: string[];
}

export function scoreCandidate(e: EmailFacts, c: Candidate): ScoredCandidate {
  const reasons: string[] = [];
  let score = 0;
  const has = (kind: SignalKind) => c.sharedSignals.some((s) => s.kind === kind);

  if (has("thread_id")) {
    score += MATCH_WEIGHTS.sameThread;
    reasons.push("same email thread");
  }
  if (has("job_id") || has("req_id")) {
    score += MATCH_WEIGHTS.jobId;
    reasons.push("job id matches");
  }
  if (has("link")) {
    score += MATCH_WEIGHTS.knownLink;
    reasons.push("contains a link seen before for this application");
  }
  if (has("sender")) {
    score += MATCH_WEIGHTS.knownRecruiter;
    reasons.push("sender is a known contact");
  }

  const sim = titleSimilarity(e.roleTitle, c.jobTitle);
  if (sim > 0) {
    const pts = Math.round(MATCH_WEIGHTS.titleSimilarity * sim);
    score += pts;
    reasons.push(`role title similarity ${sim.toFixed(2)}`);
  }

  const companyMatches =
    has("domain") || has("company") || (e.company !== null && normalizeCompany(e.company) === normalizeCompany(c.company));
  if (companyMatches) {
    score += MATCH_WEIGHTS.sameCompany;
    reasons.push("same company");
    // The only open application at the company is very likely the one, unless the
    // email names a clearly different role (then it is probably a new application).
    const namesOtherRole = e.roleTitle !== null && sim < 0.3;
    if (c.openAtCompany === 1 && !namesOtherRole) {
      score += MATCH_WEIGHTS.onlyOpenAtCompany;
      reasons.push("only open application at this company");
    }
  }

  if (e.classification === "application_received" && c.appliedAt) {
    const minutes = (e.receivedAt.getTime() - c.appliedAt.getTime()) / 60_000;
    if (minutes >= -5 && minutes <= APPLIED_WINDOW_MINUTES) {
      score += MATCH_WEIGHTS.appliedJustBefore;
      reasons.push(`arrived ${Math.max(0, Math.round(minutes))} min after you marked it applied`);
    }
  }

  return { applicationId: c.applicationId, score, reasons };
}

export type MatchDecision =
  | { outcome: "auto_linked"; applicationId: string; score: number; reasons: string[]; ranked: ScoredCandidate[] }
  | { outcome: "needs_review"; ranked: ScoredCandidate[] }
  | { outcome: "no_candidates"; ranked: [] };

export function decideMatch(ranked: ScoredCandidate[]): MatchDecision {
  const sorted = [...ranked].sort((a, b) => b.score - a.score);
  const [best, second] = sorted;
  if (!best) return { outcome: "no_candidates", ranked: [] };
  const margin = best.score - (second?.score ?? 0);
  if (best.score >= MIN_SCORE && margin >= MIN_MARGIN) {
    return { outcome: "auto_linked", applicationId: best.applicationId, score: best.score, reasons: best.reasons, ranked: sorted };
  }
  return { outcome: "needs_review", ranked: sorted };
}

/**
 * Signals to remember once an email is linked to an application, so the next
 * email in the same conversation matches on its own.
 */
export function signalsToLearn(e: EmailFacts): Signal[] {
  return emailSignals(e).filter((s) => ["thread_id", "sender", "link", "job_id", "req_id"].includes(s.kind) && !isGenericSender(s));
}

/** careers@ / no-reply@ addresses serve every role at a company: never a signal for one application. */
function isGenericSender(s: Signal): boolean {
  if (s.kind !== "sender") return false;
  return /^(no-?reply|do-?not-?reply|careers|jobs|talent|recruiting|recruitment|hr|hiring|notifications?)[@+]/.test(s.value);
}
