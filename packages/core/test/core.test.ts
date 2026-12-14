import { describe, expect, it } from "vitest";
import {
  canonicalJobKey,
  checkTailoredResume,
  decideMatch,
  emailSignals,
  fingerprint,
  normalizeCompany,
  prefilterEmail,
  scoreCandidate,
  signalsToLearn,
  titleSimilarity,
  type Candidate,
  type EmailFacts,
} from "../src";

describe("canonicalJobKey", () => {
  it("finds the same LinkedIn id behind different URLs", () => {
    const urls = [
      "https://www.linkedin.com/jobs/view/3981234567/?trk=abc&refId=xyz",
      "https://www.linkedin.com/jobs/search/?currentJobId=3981234567&keywords=backend",
      "https://in.linkedin.com/jobs/view/backend-engineer-at-razorpay-3981234567",
    ];
    for (const u of urls) expect(canonicalJobKey(u)).toEqual({ source: "linkedin", externalId: "3981234567" });
  });

  it("handles Greenhouse, Lever, Naukri and Workday", () => {
    expect(canonicalJobKey("https://boards.greenhouse.io/razorpay/jobs/5521874?gh_src=x")).toEqual({ source: "greenhouse", externalId: "5521874" });
    expect(canonicalJobKey("https://jobs.lever.co/cred/2b7c1f0e-aaaa-bbbb/apply")).toEqual({ source: "lever", externalId: "cred/2b7c1f0e-aaaa-bbbb" });
    expect(canonicalJobKey("https://www.naukri.com/job-listings-backend-engineer-razorpay-bengaluru-3-to-5-years-091224500123")).toEqual({
      source: "naukri",
      externalId: "091224500123",
    });
    expect(canonicalJobKey("https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Bengaluru/Software-Engineer_R-12345")).toEqual({
      source: "workday",
      externalId: "acme/R-12345",
    });
  });

  it("returns null for unknown sites and bad input", () => {
    expect(canonicalJobKey("https://careers.example.com/role/42")).toBeNull();
    expect(canonicalJobKey("not a url")).toBeNull();
  });
});

describe("normalization", () => {
  it("strips company suffixes", () => {
    expect(normalizeCompany("Razorpay Software Pvt. Ltd.")).toBe("razorpay");
    expect(normalizeCompany("Zepto")).toBe("zepto");
  });

  it("treats SDE variants as the same title", () => {
    expect(titleSimilarity("SDE-1", "Software Development Engineer I")).toBe(1);
    expect(titleSimilarity("SDE", "Software Engineer 1")).toBe(1);
    expect(titleSimilarity("SDE", "Associate Engineer")).toBeLessThan(0.5);
  });

  it("gives the same fingerprint for cosmetic differences", () => {
    expect(fingerprint("Razorpay Pvt Ltd", "SDE-1", "Bengaluru")).toBe(fingerprint("razorpay", "Software Development Engineer I", "bengaluru"));
  });
});

describe("prefilterEmail", () => {
  it("drops OTPs and promotions", () => {
    expect(prefilterEmail({ from: "alerts@hdfcbank.net", subject: "Your OTP is 123456", snippet: "" }).keep).toBe(false);
    expect(prefilterEmail({ from: "deals@shop.com", subject: "50% off sale", snippet: "" }).keep).toBe(false);
  });

  it("keeps ATS mail and mail from companies with open applications", () => {
    expect(prefilterEmail({ from: "no-reply@greenhouse.io", subject: "Thanks for applying", snippet: "" }).keep).toBe(true);
    expect(prefilterEmail({ from: "priya@razorpay.com", subject: "Quick chat?", snippet: "" }, new Set(["razorpay.com"])).keep).toBe(true);
  });
});

const base: EmailFacts = {
  threadId: "t1",
  from: "Razorpay Careers <careers@razorpay.com>",
  subject: "",
  body: "",
  receivedAt: new Date("2026-12-04T11:35:00Z"),
  classification: "application_received",
  company: "Razorpay",
  roleTitle: null,
  jobIds: [],
  links: [],
};

function cand(id: string, title: string, extra: Partial<Candidate> = {}): Candidate {
  return { applicationId: id, company: "Razorpay", jobTitle: title, appliedAt: null, sharedSignals: [{ kind: "domain", value: "razorpay.com" }], openAtCompany: 2, ...extra };
}

describe("matching", () => {
  it("auto-links when the role title decides it", () => {
    const e = { ...base, roleTitle: "Associate Engineer" };
    const d = decideMatch([
      scoreCandidate(e, cand("assoc", "Associate Engineer", { appliedAt: new Date("2026-12-04T11:32:00Z") })),
      scoreCandidate(e, cand("sde", "SDE")),
    ]);
    expect(d.outcome).toBe("auto_linked");
    if (d.outcome === "auto_linked") expect(d.applicationId).toBe("assoc");
  });

  it("auto-links on a distinguishing role title alone", () => {
    const e = { ...base, roleTitle: "Associate Engineer" };
    const d = decideMatch([scoreCandidate(e, cand("assoc", "Associate Engineer")), scoreCandidate(e, cand("sde", "SDE 1"))]);
    expect(d.outcome).toBe("auto_linked");
  });

  it("does not auto-link two applications with the same title", () => {
    const e = { ...base, roleTitle: "SDE 1" };
    const d = decideMatch([scoreCandidate(e, cand("a", "SDE 1")), scoreCandidate(e, cand("b", "Software Development Engineer I"))]);
    expect(d.outcome).toBe("needs_review");
  });

  it("asks the user when nothing separates two applications", () => {
    const e = { ...base, classification: "assessment" as const, subject: "Please complete this HackerRank assessment" };
    const d = decideMatch([scoreCandidate(e, cand("assoc", "Associate Engineer")), scoreCandidate(e, cand("sde", "SDE"))]);
    expect(d.outcome).toBe("needs_review");
  });

  it("follows a known thread even with a vague email", () => {
    const e = { ...base, classification: "recruiter_message" as const };
    const d = decideMatch([
      scoreCandidate(e, cand("assoc", "Associate Engineer", { sharedSignals: [{ kind: "thread_id", value: "t1" }, { kind: "domain", value: "razorpay.com" }] })),
      scoreCandidate(e, cand("sde", "SDE")),
    ]);
    expect(d.outcome).toBe("auto_linked");
  });

  it("links a single open application at the company", () => {
    const d = decideMatch([scoreCandidate(base, cand("only", "Backend Engineer", { openAtCompany: 1 }))]);
    expect(d.outcome).toBe("auto_linked");
  });

  it("extracts job ids from links and never learns generic senders", () => {
    const e = { ...base, links: ["https://boards.greenhouse.io/razorpay/jobs/5521874"] };
    expect(emailSignals(e)).toContainEqual({ kind: "job_id", value: "greenhouse:5521874" });
    expect(signalsToLearn(e).some((s) => s.kind === "sender")).toBe(false);
    const personal = { ...base, from: "Priya <priya@razorpay.com>" };
    expect(signalsToLearn(personal)).toContainEqual({ kind: "sender", value: "priya@razorpay.com" });
  });
});

describe("checkTailoredResume", () => {
  const master = {
    name: "P",
    headline: "Backend engineer",
    skills: ["TypeScript", "PostgreSQL"],
    sections: [{ heading: "Experience", bullets: [{ id: "b1", text: "Cut API latency by 40% with PostgreSQL indexing" }] }],
  };

  it("accepts a faithful rephrase", () => {
    const ok = { matchScore: 80, strengths: [], gaps: [], sections: [{ heading: "Experience", bullets: [{ sourceId: "b1", text: "Reduced API latency 40% through PostgreSQL indexing" }] }] };
    expect(checkTailoredResume(master, ok)).toEqual([]);
  });

  it("rejects invented numbers, skills and bullets", () => {
    const bad = {
      matchScore: 90,
      strengths: [],
      gaps: [],
      sections: [
        {
          heading: "Experience",
          bullets: [
            { sourceId: "b1", text: "Cut API latency by 70% using Kafka" },
            { sourceId: "b9", text: "Led a team of 10" },
          ],
        },
      ],
    };
    const problems = checkTailoredResume(master, bad).map((v) => v.problem);
    expect(problems.some((p) => p.includes("70%"))).toBe(true);
    expect(problems.some((p) => p.includes("Kafka"))).toBe(true);
    expect(problems.some((p) => p.includes("no source"))).toBe(true);
  });
});
