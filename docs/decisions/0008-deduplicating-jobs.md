# Deduplicating saved jobs

The same LinkedIn job appears as `/jobs/view/3981234567`, `/jobs/search/?currentJobId=3981234567` and `/jobs/view/backend-engineer-at-razorpay-3981234567`.

## Options
1. **Compare URLs.** Fails on tracking parameters and slugs.
2. **Fuzzy-match title and company.** Merges different roles with similar names.
3. **Canonical keys from site job ids, enforced by a unique index (chosen).**

## Decision
`canonicalJobKey()` extracts the site's own id for LinkedIn, Greenhouse, Lever, Naukri, Wellfound, Workday and Instahyre. A partial unique index on `(user_id, source, external_id)` makes saving an upsert. Unknown sites use a fingerprint of normalized company, title and location, with its own partial unique index.

## Trade-offs
- The database guarantees uniqueness even under concurrent double-clicks, with no application-level locking.
- The same role posted on two different sites stays two rows. Linking them is planned with embeddings (pgvector), as a suggestion the user confirms, never an automatic merge.
