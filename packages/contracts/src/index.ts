/**
 * Shared contracts: the single source of truth for every request, response
 * and tool input that crosses a service boundary. Every service imports these
 * schemas, so the API, agents, worker, web app and extension cannot drift apart.
 * (The Python MCP server mirrors the few shapes it needs; see apps/mcp.)
 */
import { z } from "zod";

// ---------- enums ----------

export const APPLICATION_STATUSES = [
  "saved",
  "applied",
  "assessment",
  "interview",
  "offer",
  "rejected",
  "ghosted",
  "withdrawn",
] as const;
export const ApplicationStatus = z.enum(APPLICATION_STATUSES);
export type ApplicationStatus = z.infer<typeof ApplicationStatus>;

export const EMAIL_CLASSIFICATIONS = [
  "application_received",
  "assessment",
  "interview_invite",
  "rejection",
  "offer",
  "recruiter_message",
  "other",
] as const;
export const EmailClassification = z.enum(EMAIL_CLASSIFICATIONS);
export type EmailClassification = z.infer<typeof EmailClassification>;

/** Which status an email of a given class moves an application to (if any). */
export const CLASSIFICATION_TO_STATUS: Partial<Record<EmailClassification, ApplicationStatus>> = {
  application_received: "applied",
  assessment: "assessment",
  interview_invite: "interview",
  rejection: "rejected",
  offer: "offer",
};

export const WORKSPACE_ROLES = ["owner", "mentor", "member"] as const;
export const WorkspaceRole = z.enum(WORKSPACE_ROLES);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

/** Scopes carried by access tokens (web sessions get all of them). */
export const SCOPES = [
  "applications:read",
  "applications:write",
  "resume:write",
  "workspace:mentor",
  "admin",
] as const;
export const Scope = z.enum(SCOPES);
export type Scope = z.infer<typeof Scope>;

export const SIGNAL_KINDS = [
  "job_id",
  "req_id",
  "thread_id",
  "sender",
  "domain",
  "title_alias",
  "link",
  "company",
  "recruiter_name",
] as const;
export const SignalKind = z.enum(SIGNAL_KINDS);
export type SignalKind = z.infer<typeof SignalKind>;

export const EVENT_SOURCES = ["extension", "user", "chat", "mcp", "email", "system", "review"] as const;
export const EventSource = z.enum(EVENT_SOURCES);
export type EventSource = z.infer<typeof EventSource>;

// ---------- jobs ----------

export const SaveJobInput = z.object({
  url: z.string().url(),
  /** Visible text of the page; the agent server parses it. */
  pageText: z.string().max(60_000).default(""),
  /** Optional hints a per-site parser in the extension may already know. */
  title: z.string().max(300).optional(),
  company: z.string().max(200).optional(),
  location: z.string().max(200).optional(),
});
export type SaveJobInput = z.infer<typeof SaveJobInput>;

export const ParsedJob = z.object({
  company: z.string().min(1),
  title: z.string().min(1),
  location: z.string().nullable().default(null),
  salary: z.string().nullable().default(null),
  skills: z.array(z.string()).default([]),
  reqId: z.string().nullable().default(null),
  companyDomain: z.string().nullable().default(null),
  summary: z.string().default(""),
});
export type ParsedJob = z.infer<typeof ParsedJob>;

export const Job = z.object({
  id: z.string().uuid(),
  source: z.string(),
  externalId: z.string().nullable(),
  url: z.string(),
  company: z.string(),
  title: z.string(),
  location: z.string().nullable(),
  salary: z.string().nullable(),
  skills: z.array(z.string()),
  createdAt: z.string(),
});
export type Job = z.infer<typeof Job>;

// ---------- applications ----------

export const UpdateStatusInput = z.object({
  status: ApplicationStatus,
  /** When it happened (e.g. interview time); defaults to now. */
  at: z.string().datetime({ offset: true }).optional(),
  note: z.string().max(2000).optional(),
});
export type UpdateStatusInput = z.infer<typeof UpdateStatusInput>;

export const AddNoteInput = z.object({ text: z.string().min(1).max(5000) });
export const SetReminderInput = z.object({
  at: z.string().datetime({ offset: true }),
  text: z.string().min(1).max(500),
});
export const AddContactInput = z.object({
  name: z.string().min(1).max(200),
  email: z.string().email().optional(),
  role: z.string().max(100).optional(),
});

export const ApplicationQuery = z.object({
  q: z.string().max(200).optional(),
  status: ApplicationStatus.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------- emails ----------

export const EmailIngestInput = z.object({
  gmailId: z.string().min(1),
  threadId: z.string().min(1),
  from: z.string().min(1),
  subject: z.string().default(""),
  snippet: z.string().default(""),
  body: z.string().max(40_000).default(""),
  receivedAt: z.string().datetime({ offset: true }),
});
export type EmailIngestInput = z.infer<typeof EmailIngestInput>;

export const ExtractedEmail = z.object({
  classification: EmailClassification,
  company: z.string().nullable().default(null),
  roleTitle: z.string().nullable().default(null),
  jobIds: z.array(z.string()).default([]),
  links: z.array(z.string()).default([]),
  /** ISO datetimes mentioned (interview slot, assessment deadline). */
  dates: z.array(z.string()).default([]),
  recruiterName: z.string().nullable().default(null),
});
export type ExtractedEmail = z.infer<typeof ExtractedEmail>;

export const ProcessEmailInput = EmailIngestInput.extend({ extracted: ExtractedEmail });
export type ProcessEmailInput = z.infer<typeof ProcessEmailInput>;

export const MatchOutcome = z.enum(["auto_linked", "needs_review", "new_application", "ignored", "duplicate"]);
export type MatchOutcome = z.infer<typeof MatchOutcome>;

export const ResolveReviewInput = z.object({
  /** Applications the email belongs to; empty = not about any application. */
  applicationIds: z.array(z.string().uuid()),
});

// ---------- auth ----------

export const CreateTokenInput = z.object({
  name: z.string().min(1).max(100),
  scopes: z.array(Scope).min(1),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});

// ---------- workspaces ----------

export const CreateWorkspaceInput = z.object({ name: z.string().min(1).max(100) });
export const AddMemberInput = z.object({ email: z.string().email(), role: WorkspaceRole });

// ---------- chat / agents ----------

export const ChatInput = z.object({
  threadId: z.string().min(1).max(100),
  message: z.string().min(1).max(4000),
});
export type ChatInput = z.infer<typeof ChatInput>;

export const MemoryMessage = z.object({
  role: z.enum(["user", "assistant", "tool"]),
  content: z.string(),
});
export type MemoryMessage = z.infer<typeof MemoryMessage>;

export const ResumeBullet = z.object({ id: z.string(), text: z.string() });
export const ResumeSection = z.object({
  heading: z.string(),
  title: z.string().optional(),
  bullets: z.array(ResumeBullet),
});
export const MasterResume = z.object({
  name: z.string(),
  headline: z.string().default(""),
  skills: z.array(z.string()).default([]),
  sections: z.array(ResumeSection),
});
export type MasterResume = z.infer<typeof MasterResume>;

/** The tailor may only pick, reorder and rephrase existing bullets. */
export const TailoredBullet = z.object({ sourceId: z.string(), text: z.string() });
export const TailoredResume = z.object({
  matchScore: z.number().min(0).max(100),
  strengths: z.array(z.string()),
  gaps: z.array(z.string()),
  sections: z.array(z.object({ heading: z.string(), bullets: z.array(TailoredBullet) })),
});
export type TailoredResume = z.infer<typeof TailoredResume>;
