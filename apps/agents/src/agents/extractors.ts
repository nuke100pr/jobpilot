/**
 * Single-shot extraction agents used by the worker: no tools, structured
 * output validated against the shared contracts.
 */
import { ExtractedEmail, ParsedJob, type MasterResume, TailoredResume } from "@jobpilot/contracts";
import { checkTailoredResume } from "@jobpilot/core";
import type { LLM } from "@jobpilot/llm";

export async function parseJob(llm: LLM, input: { url: string; text: string; userId: string }): Promise<ParsedJob> {
  return llm.generateObject({
    model: "fast",
    userId: input.userId,
    schema: ParsedJob,
    schemaName: "ParsedJob",
    temperature: 0,
    messages: [
      {
        role: "system",
        content:
          "Extract the job posting from this web page text. Use only what the text says; use null when a field is not stated. " +
          "skills: up to 15 concrete technologies or skills required. reqId: a requisition/job id if shown (e.g. R-2291). " +
          "companyDomain: the company's website domain if shown. summary: 2 sentences on the role.",
      },
      { role: "user", content: `URL: ${input.url}\n\nPage text:\n${input.text.slice(0, 15_000)}` },
    ],
  });
}

export async function classifyEmail(
  llm: LLM,
  input: { from: string; subject: string; body: string; receivedAt: string; userId: string },
): Promise<ExtractedEmail> {
  return llm.generateObject({
    model: "fast",
    userId: input.userId,
    schema: ExtractedEmail,
    schemaName: "ExtractedEmail",
    temperature: 0,
    messages: [
      {
        role: "system",
        content: [
          "Classify a job-search email and extract facts. Classes:",
          "- application_received: confirms an application was received",
          "- assessment: online test, coding challenge or take-home assignment",
          "- interview_invite: invites to or schedules an interview round",
          "- rejection: the candidate is not moving forward",
          "- offer: a job offer",
          "- recruiter_message: a recruiter reaching out or replying, none of the above",
          "- other: not about a job application (job alerts, newsletters, marketing)",
          "company: the hiring company (not the ATS such as Greenhouse). roleTitle: exactly as written, or null.",
          "jobIds: requisition or job ids mentioned. links: URLs to the job, application portal or assessment.",
          `dates: interview slots or deadlines as ISO 8601 with offset. The email was received at ${input.receivedAt}; resolve relative dates from that.`,
          "Use null or [] for anything not stated. Do not guess.",
        ].join("\n"),
      },
      { role: "user", content: `From: ${input.from}\nSubject: ${input.subject}\n\n${input.body.slice(0, 8_000)}` },
    ],
  });
}

export interface TailorResult {
  resume: TailoredResume;
  violations: number;
}

/**
 * Tailor the master resume for a job. The model may only select, reorder and
 * rephrase existing bullets; the guard rejects anything else, and we retry
 * once with the problems listed. If the retry still breaks the rules, the
 * offending bullets are replaced with their original wording.
 */
export async function tailorResume(llm: LLM, input: { master: MasterResume; job: { company: string; title: string; description: string }; userId: string }): Promise<TailorResult> {
  const messages = [
    {
      role: "system" as const,
      content:
        "You tailor a resume to a job. Rules: use ONLY bullets from the master resume, each referenced by its id as sourceId. " +
        "You may drop, reorder and lightly rephrase bullets to foreground what the job needs. Never add numbers, technologies, " +
        "employers or achievements that the source bullet does not contain. matchScore: 0-100, how well the existing experience fits. " +
        "strengths: what in the resume matches. gaps: requirements the resume does not show (be honest).",
    },
    {
      role: "user" as const,
      content: `JOB: ${input.job.title} at ${input.job.company}\n${input.job.description.slice(0, 8_000)}\n\nMASTER RESUME (JSON):\n${JSON.stringify(input.master)}`,
    },
  ];
  let resume = await llm.generateObject({ model: "smart", userId: input.userId, schema: TailoredResume, schemaName: "TailoredResume", messages });
  let violations = checkTailoredResume(input.master, resume);
  if (violations.length) {
    resume = await llm.generateObject({
      model: "smart",
      userId: input.userId,
      schema: TailoredResume,
      schemaName: "TailoredResume",
      messages: [
        ...messages,
        { role: "assistant", content: JSON.stringify(resume) },
        { role: "user", content: `These bullets break the rules; fix them using only the source wording:\n${violations.map((v) => `- ${v.sourceId}: ${v.problem}`).join("\n")}` },
      ],
    });
    violations = checkTailoredResume(input.master, resume);
  }
  if (violations.length) {
    const original = new Map(input.master.sections.flatMap((s) => s.bullets.map((b) => [b.id, b.text] as const)));
    const bad = new Set(violations.map((v) => v.sourceId));
    resume = {
      ...resume,
      sections: resume.sections.map((s) => ({
        ...s,
        bullets: s.bullets.filter((b) => original.has(b.sourceId)).map((b) => (bad.has(b.sourceId) ? { sourceId: b.sourceId, text: original.get(b.sourceId)! } : b)),
      })),
    };
  }
  return { resume, violations: violations.length };
}
