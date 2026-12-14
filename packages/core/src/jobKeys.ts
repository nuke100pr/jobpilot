/**
 * Canonical job keys. The same job shows up under many URLs (tracking params,
 * search pages, slugs), but every major job site embeds a stable job id.
 * Extracting it lets the database enforce "one row per job" with a unique
 * index instead of fuzzy comparisons.
 */

export interface JobKey {
  source: string;
  externalId: string;
}

type Extractor = (u: URL) => JobKey | null;

const EXTRACTORS: Array<[test: (host: string) => boolean, extract: Extractor]> = [
  [
    (h) => h.endsWith("linkedin.com"),
    (u) => {
      // /jobs/view/3981234567/, /jobs/view/backend-engineer-at-razorpay-3981234567, ?currentJobId=...
      const id = u.searchParams.get("currentJobId") ?? u.pathname.match(/\/jobs\/view\/(?:[^/]*?-)?(\d{6,})/)?.[1];
      return id ? { source: "linkedin", externalId: id } : null;
    },
  ],
  [
    (h) => h.endsWith("greenhouse.io"),
    (u) => {
      // boards.greenhouse.io/razorpay/jobs/5521874, job-boards.greenhouse.io/x/jobs/1?gh_jid=
      const id = u.searchParams.get("gh_jid") ?? u.pathname.match(/\/jobs\/(\d+)/)?.[1];
      return id ? { source: "greenhouse", externalId: id } : null;
    },
  ],
  [
    (h) => h === "jobs.lever.co",
    (u) => {
      const [company, id] = u.pathname.split("/").filter(Boolean);
      return company && id ? { source: "lever", externalId: `${company}/${id}` } : null;
    },
  ],
  [
    (h) => h.endsWith("naukri.com"),
    (u) => {
      // /job-listings-backend-engineer-razorpay-bengaluru-3-to-5-years-091224500123
      const id = u.pathname.match(/-(\d{9,})\/?$/)?.[1] ?? u.searchParams.get("jobId");
      return id ? { source: "naukri", externalId: id } : null;
    },
  ],
  [
    (h) => h.endsWith("wellfound.com") || h.endsWith("angel.co"),
    (u) => {
      const id = u.pathname.match(/\/jobs\/(\d+)/)?.[1];
      return id ? { source: "wellfound", externalId: id } : null;
    },
  ],
  [
    (h) => h.endsWith("myworkdayjobs.com"),
    (u) => {
      // .../job/Bengaluru/Software-Engineer_R-12345
      const id = u.pathname.match(/_(R-?\d+|JR-?\d+|\d{5,})\/?$/i)?.[1];
      return id ? { source: "workday", externalId: `${u.hostname.split(".")[0]}/${id.toUpperCase()}` } : null;
    },
  ],
  [
    (h) => h.endsWith("instahyre.com"),
    (u) => {
      const id = u.pathname.match(/\/job-(\d+)/)?.[1];
      return id ? { source: "instahyre", externalId: id } : null;
    },
  ],
];

export function canonicalJobKey(rawUrl: string): JobKey | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  for (const [test, extract] of EXTRACTORS) {
    if (test(host)) return extract(u);
  }
  return null;
}

/** All job ids a piece of text (e.g. an email body) links to. */
export function jobKeysInText(text: string): JobKey[] {
  const urls = text.match(/https?:\/\/[^\s<>"')\]]+/g) ?? [];
  const seen = new Map<string, JobKey>();
  for (const url of urls) {
    const key = canonicalJobKey(url);
    if (key) seen.set(`${key.source}:${key.externalId}`, key);
  }
  return [...seen.values()];
}
