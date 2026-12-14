/**
 * Normalization helpers. Matching quality depends far more on good
 * normalization than on clever scoring: "Razorpay Software Pvt. Ltd." and
 * "razorpay" must compare equal, and so must "SDE-1" and
 * "Software Development Engineer I".
 */
import { createHash } from "node:crypto";

const COMPANY_SUFFIXES = [
  "private limited",
  "pvt ltd",
  "pvt",
  "ltd",
  "limited",
  "llp",
  "inc",
  "incorporated",
  "llc",
  "corp",
  "corporation",
  "co",
  "technologies",
  "technology",
  "software",
  "solutions",
  "labs",
  "india",
  "gmbh",
];

export function normalizeCompany(name: string): string {
  let s = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Strip legal/generic suffixes repeatedly: "razorpay software pvt ltd" -> "razorpay".
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of COMPANY_SUFFIXES) {
      if (s.endsWith(" " + suffix)) {
        s = s.slice(0, -suffix.length - 1).trim();
        changed = true;
      }
    }
  }
  return s;
}

/** Word-level rewrites applied before comparing titles. */
const TITLE_WORDS: Record<string, string> = {
  sde: "software development engineer",
  swe: "software engineer",
  sr: "senior",
  jr: "junior",
  eng: "engineer",
  engg: "engineer",
  dev: "developer",
  mts: "member technical staff",
  ml: "machine learning",
  ai: "artificial intelligence",
  i: "1",
  ii: "2",
  iii: "3",
  one: "1",
  two: "2",
};

/** Words that carry no meaning for matching. */
const TITLE_STOPWORDS = new Set(["the", "a", "an", "of", "for", "and", "role", "position", "opening", "job"]);

export function normalizeTitle(title: string): string {
  const words = title
    .toLowerCase()
    .replace(/\(.*?\)/g, " ") // "(Backend)" style qualifiers are kept separately below
    .replace(/([a-z])-(\d)/g, "$1 $2") // "sde-1" -> "sde 1"
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => (TITLE_WORDS[w] ?? w).split(" "))
    .filter((w) => !TITLE_STOPWORDS.has(w));
  return words.join(" ");
}

/**
 * Families of titles that mean the same job level. Matching "SDE" against
 * "Software Engineer 1" should score as near-identical.
 */
const TITLE_FAMILIES: string[][] = [
  ["software development engineer", "software engineer", "software developer", "developer", "programmer"],
];

export function titleTokens(title: string): Set<string> {
  let t = normalizeTitle(title);
  for (const family of TITLE_FAMILIES) {
    for (const variant of family) {
      if (t.includes(variant)) {
        t = t.replace(variant, "swe_family");
        break;
      }
    }
  }
  // Level "1" is the default level, so "software engineer" == "software engineer 1".
  const tokens = new Set(t.split(" ").filter((w) => w && w !== "1"));
  return tokens;
}

/** Jaccard similarity of title tokens, 0..1. */
export function titleSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  if (!a || !b) return 0;
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Alias strings stored as match signals for a job title. */
export function titleAliases(title: string): string[] {
  const out = new Set<string>([normalizeTitle(title), [...titleTokens(title)].sort().join(" ")]);
  out.delete("");
  return [...out];
}

export function fingerprint(company: string, title: string, location?: string | null): string {
  const key = [normalizeCompany(company), [...titleTokens(title)].sort().join(" "), (location ?? "").toLowerCase().trim()].join("|");
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

/** "Priya <priya@razorpay.com>" -> "priya@razorpay.com" */
export function emailAddress(from: string): string {
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1]! : from).trim().toLowerCase();
}

export function emailDomain(from: string): string {
  const addr = emailAddress(from);
  const at = addr.lastIndexOf("@");
  return at >= 0 ? addr.slice(at + 1) : "";
}

/** "mail.razorpay.com" -> "razorpay.com" (good enough without a public-suffix list for v1). */
export function rootDomain(domain: string): string {
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const twoLevelTlds = new Set(["co.in", "co.uk", "com.au", "co.jp", "org.in", "net.in"]);
  const lastTwo = parts.slice(-2).join(".");
  return twoLevelTlds.has(lastTwo) ? parts.slice(-3).join(".") : lastTwo;
}

export function normalizeLink(link: string): string | null {
  try {
    const u = new URL(link);
    // Tracking parameters differ between emails; the path identifies the resource.
    return (u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, "")).toLowerCase();
  } catch {
    return null;
  }
}
