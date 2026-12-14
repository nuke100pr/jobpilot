/**
 * Rule-based pre-filter. Runs before any model sees an email, so OTPs,
 * newsletters and promotions cost nothing. Only mail that could plausibly be
 * about a job application continues to the (paid) classifier.
 */
import { emailAddress, emailDomain, rootDomain } from "./normalize";

/** Applicant-tracking systems and job platforms that send recruiting mail. */
export const RECRUITING_DOMAINS = new Set([
  "greenhouse.io",
  "greenhouse-mail.io",
  "lever.co",
  "hire.lever.co",
  "myworkday.com",
  "myworkdayjobs.com",
  "smartrecruiters.com",
  "ashbyhq.com",
  "workable.com",
  "icims.com",
  "naukri.com",
  "naukrigulf.com",
  "instahyre.com",
  "wellfound.com",
  "hirist.tech",
  "cutshort.io",
  "hackerrank.com",
  "hackerearth.com",
  "codility.com",
  "mettl.com",
  "linkedin.com",
  "superset.com",
  "zohorecruit.com",
  "darwinbox.in",
  "keka.com",
]);

const NEVER_RELEVANT = /\b(otp|one[- ]time password|verification code|your order|order #|delivered|invoice|newsletter|unsubscribe from this digest|sale|% off|cashback|statement is ready)\b/i;

const RECRUITING_WORDS = /\b(application|applied|applying|candidate|candidature|interview|assessment|assignment|coding (test|challenge)|online test|shortlist|recruit|hiring|position|role|opportunity|offer letter|next steps|thank you for your interest|regret to inform|not moving forward|move forward)\b/i;

export interface FilterInput {
  from: string;
  subject: string;
  snippet: string;
}

export interface FilterResult {
  keep: boolean;
  reason: string;
}

/**
 * @param knownDomains root domains of companies the user has open applications at.
 */
export function prefilterEmail(email: FilterInput, knownDomains: ReadonlySet<string> = new Set()): FilterResult {
  const domain = rootDomain(emailDomain(email.from));
  const text = `${email.subject}\n${email.snippet}`;
  const addr = emailAddress(email.from);

  if (/^(noreply|no-reply)@(.+\.)?(google|amazon|swiggy|zomato|flipkart|paytm|phonepe)\./.test(addr)) {
    return { keep: false, reason: "consumer service sender" };
  }
  if (NEVER_RELEVANT.test(email.subject) && !RECRUITING_WORDS.test(text)) {
    return { keep: false, reason: "transactional or promotional" };
  }
  if (RECRUITING_DOMAINS.has(domain) || [...RECRUITING_DOMAINS].some((d) => domain.endsWith("." + d))) {
    // LinkedIn also sends job alerts and social mail; require recruiting words.
    if (domain === "linkedin.com" && !RECRUITING_WORDS.test(text)) return { keep: false, reason: "linkedin non-recruiting" };
    return { keep: true, reason: `recruiting platform ${domain}` };
  }
  if (knownDomains.has(domain)) {
    return { keep: true, reason: `company with an open application (${domain})` };
  }
  if (RECRUITING_WORDS.test(text)) {
    return { keep: true, reason: "recruiting language" };
  }
  return { keep: false, reason: "no recruiting signal" };
}
