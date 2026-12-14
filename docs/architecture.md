# Architecture

JobPilot is five processes and one database. This page follows a job and an email through the system.

## Principles

1. **One door to the data.** Only `apps/api` connects to Postgres. Every other path (web, extension, MCP, agents, worker) goes through its HTTP API, so permissions, validation and the audit trail are implemented once.
2. **Ports and adapters.** Anything that might be swapped (model provider, email source, notification channel) sits behind an interface the project owns.
3. **Never guess silently.** Automatic changes need strong evidence; ambiguous cases go to the user, and every automatic change is recorded with its reason and can be undone.
4. **Idempotent background work.** Any job may run twice (retries, crashes); running it twice has the same effect as once.

## A saved job

1. The extension reads the page the user is on (only when they open it) and calls `POST /jobs` with the URL, visible text and any title/company it could read.
2. The API derives a **canonical key** from the URL (`linkedin:3981234567`, `greenhouse:5521874`...). A unique index on `(user_id, source, external_id)` makes the save an upsert: the same job from a different URL returns the existing application. Unknown sites fall back to a fingerprint of company, title and location.
3. The API writes the job, the application and a `saved` event in one transaction, stores **match signals** (job id, company, title variants), and queues a `parse-job` job. The response returns immediately; no model call sits on the request path.
4. The worker picks up `parse-job`, sends the page text to the agent server's JD parser (cheap model, structured output validated with zod), and stores the result. Parsing adds more signals (requisition id, company domain).

## An email

1. Every 10 minutes the worker asks Gmail for messages since the stored `historyId` (falling back to a 14-day window if the cursor expired).
2. Ids already processed are skipped. A **rule-based pre-filter** drops OTPs, promotions and anything without recruiting signals before any model sees it.
3. Each remaining email becomes a `process-email` job keyed by message id, so it is never queued twice. Only after all are queued does the worker store the new cursor: a crash re-scans, it never skips.
4. The agent server classifies the email and extracts company, role, ids, links and dates.
5. The API inserts the email (`ON CONFLICT (user_id, gmail_id) DO NOTHING`: a duplicate is a no-op), finds every application sharing a clue with it in **one indexed query** on `match_signals`, and scores each candidate:

   | Clue | Points |
   |---|---|
   | Same Gmail thread as a linked email | 100 |
   | Job or requisition id | 100 |
   | A link seen before for that application | 80 |
   | Role title similarity × 55 | 0–55 |
   | Only open application at that company | 50 |
   | Confirmation within 30 min of "mark applied" | 30 |
   | Sender is a known contact | 20 |
   | Same company | 10 |

6. It auto-links only if the best score is **≥ 60 and at least 30 ahead** of the runner-up. Otherwise the email goes to the Review inbox with the ranked candidates and their reasons. No candidate at all creates a new application (applied somewhere you never saved).
7. Linking stores new signals (thread, personal sender, links), so the rest of the conversation matches on its own, and moves the status **forward only**: an old "application received" never drags an application back from "interview".

## Chat

1. The web app (or the worker, for Telegram/Slack) calls `POST /chat` on the agent server with the user's own token.
2. A cheap **router** picks one specialist: tracker, insights, interview prep or general.
3. The specialist runs a tool loop with only its own tools, fetched from the **MCP server** using the user's token. The MCP server forwards the token to the API, so the agent can never do more than the user's token allows.
4. Text and tool activity stream back over SSE. The turn is saved to `agent_memory` through the API.

## Data model

See [`packages/db/migrations`](../packages/db/migrations). Key tables: `jobs`, `applications`, `events` (timeline, audit, undo), `match_signals`, `emails` + `email_links`, `contacts`, `reminders`, `resume_versions`, `agent_memory`, `llm_calls`, `api_tokens`, `workspaces` + `memberships`.

## Scaling notes

What changes at 100× users, in the order it would matter:

- **Gmail polling** becomes the largest cost: switch to Gmail push notifications (Pub/Sub) so the worker only runs when mail arrives.
- **Worker throughput:** pg-boss workers scale horizontally; partition queues by user id hash if one user's backlog should not delay others.
- **Rate limiting** is per API instance (in memory). Behind a load balancer, move counters to Postgres or Redis.
- **Read load:** board and search are per-user index lookups (sub-millisecond at 100k rows); add a read replica before anything else.
- **Model cost:** the pre-filter and cheap-model routing already keep most calls small; caching parsed job pages by canonical key avoids parsing the same posting for many users.
