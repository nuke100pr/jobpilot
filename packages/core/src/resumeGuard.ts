/**
 * The resume tailor must never invent experience. A model is asked to only
 * pick, reorder and rephrase existing bullets, but asking is not enforcing.
 * This guard checks the model's output against the master resume and rejects
 * anything that cannot be traced back to it.
 */
import type { MasterResume, TailoredResume } from "@jobpilot/contracts";

export interface GuardViolation {
  sourceId: string;
  text: string;
  problem: string;
}

const NUMBER = /\d+(?:[.,]\d+)?\s*(?:%|x|k|m|ms|s|\+)?/gi;

/** Capitalized words look like technologies or names: "Kafka", "gRPC", "AWS", "Node.js". */
const TECHY_WORD = /\b[A-Z][A-Za-z0-9.+#]*|\b[a-z]+[A-Z][A-Za-z0-9]*/g;

const COMMON_CAPS = new Set(["I", "A", "API", "APIs", "UI", "UX", "AI", "ML", "IT"]);

function corpus(master: MasterResume): string {
  return [master.headline, master.skills.join(" "), ...master.sections.flatMap((s) => [s.heading, s.title ?? "", ...s.bullets.map((b) => b.text)])]
    .join("\n")
    .toLowerCase();
}

export function checkTailoredResume(master: MasterResume, tailored: TailoredResume): GuardViolation[] {
  const bullets = new Map(master.sections.flatMap((s) => s.bullets.map((b) => [b.id, b.text] as const)));
  const allText = corpus(master);
  const violations: GuardViolation[] = [];
  const used = new Set<string>();

  for (const section of tailored.sections) {
    for (const b of section.bullets) {
      const source = bullets.get(b.sourceId);
      if (!source) {
        violations.push({ sourceId: b.sourceId, text: b.text, problem: "bullet has no source in the master resume" });
        continue;
      }
      if (used.has(b.sourceId)) {
        violations.push({ sourceId: b.sourceId, text: b.text, problem: "source bullet used twice" });
      }
      used.add(b.sourceId);

      const sourceNumbers = new Set((source.match(NUMBER) ?? []).map((n) => n.replace(/\s+/g, "").toLowerCase()));
      for (const n of b.text.match(NUMBER) ?? []) {
        const norm = n.replace(/\s+/g, "").toLowerCase();
        if (!sourceNumbers.has(norm)) violations.push({ sourceId: b.sourceId, text: b.text, problem: `number "${n.trim()}" is not in the source bullet` });
      }
      // The first word is capitalized because it starts the sentence, not because it is a name.
      const rest = b.text.replace(/^\s*\S+/, "");
      for (const raw of rest.match(TECHY_WORD) ?? []) {
        const word = raw.replace(/[.]+$/, "");
        if (COMMON_CAPS.has(word)) continue;
        if (!allText.includes(word.toLowerCase())) {
          violations.push({ sourceId: b.sourceId, text: b.text, problem: `"${word}" does not appear anywhere in your resume` });
        }
      }
    }
  }
  return violations;
}
