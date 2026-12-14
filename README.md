# JobPilot

**Save jobs in one click. JobPilot tracks every application from your inbox, tells you what to do next, and tailors your resume honestly for each role.**

Job hunting fails on memory: which recruiter said what, which assessment is due, who to follow up with. JobPilot does that bookkeeping in the background:

- **One-click capture.** A Chrome extension saves the job you are looking at (LinkedIn, Greenhouse, Lever, Naukri, Workday, any careers page). The same job saved from two URLs stays one application.
- **Inbox tracking.** It reads recruiting emails (Gmail, read-only), works out which application each one is about, and moves the card: applied → assessment → interview → offer or rejected. When an email could belong to two applications, it asks you instead of guessing, and learns from your answer.
- **Reminders and a morning digest** on Telegram or Slack: follow-ups due, interviews today, emails to review.
- **Chat.** "Got an interview for Razorpay SDE on the 18th at 3pm, recruiter is Priya" updates the right application, sets the interview time and records the recruiter.
- **Resume tailoring that never invents.** It reorders and rephrases your own bullets for each job; a guard rejects any number, skill or claim that is not in your master resume.
- **Works inside Claude, Cursor and other MCP clients** through its MCP server.

## Architecture

```
 Web app (Next.js) ─┐
 Chrome extension ──┼── JWT ──► Backend API (Node, Hono) ──► Postgres (+ pgvector)
 Telegram / Slack ──┘                ▲   ▲
                                     │   └─ REST, service token ── Worker (pg-boss jobs:
 Claude / Cursor ── MCP ─┐           │                              Gmail sync, email pipeline,
                         ▼           │ REST, caller's own token     reminders, digests)
 Agent server ── MCP ──► MCP server (Python, FastMCP)                     │
 (router + specialists)                                                  │
       │                                                                  │
       └──► LLM package ("the battery") ──► Claude · OpenAI · Bedrock · Gemini · Groq · DeepSeek · Ollama
```

| Part | What it does |
|---|---|
| `apps/api` | All business logic and the only service that touches the database. Auth, scopes and workspace roles are enforced here. |
| `apps/mcp` | Python FastMCP server. Each tool wraps one API endpoint and forwards the caller's token, so an MCP client can do exactly what its token allows. |
| `apps/agents` | Router plus specialist agents (tracker, insights, interview prep), JD parser, email classifier and resume tailor. Streams chat over SSE. Holds no data. |
| `apps/worker` | Background jobs on a Postgres-backed queue: parse saved pages, sync Gmail, classify and link emails, send reminders and digests, run the Telegram bot. |
| `apps/web` | Board, application timeline with undo, review inbox, chat, insights, settings. |
| `apps/extension` | Chrome MV3 extension: capture, "already saved" status, mark applied. |
| `packages/llm` | Provider-agnostic model layer: aliases (`fast`, `smart`, `embed`), fallback chains, retries with backoff, quotas, cost logging. |
| `packages/core` | Pure domain logic: canonical job ids, title normalization, email pre-filter, email-to-application scoring, resume guard. |
| `packages/contracts` | Zod schemas shared by every service. |
| `packages/adapters` | Swappable email sources (Gmail, file) and notifiers (Telegram, Slack, console). |

Design decisions, each with the options considered and the trade-offs, are in [`docs/decisions`](docs/decisions). A walkthrough of how the pieces fit is in [`docs/architecture.md`](docs/architecture.md).

## Swap the AI provider like a battery

No code outside `packages/llm` imports a provider SDK. Code asks for an alias, and config picks the model:

```bash
LLM_PROFILE=local    # Ollama on your machine: free and private
LLM_PROFILE=free     # Groq + Gemini free tiers, each the other's fallback
LLM_PROFILE=cheap    # Gemini Flash-Lite + DeepSeek
LLM_PROFILE=premium  # Claude, falling back to Bedrock, then OpenAI
LLM_CONFIG='{...}'   # or any mix you like (packages/llm/src/config.ts)
```

When a provider rate-limits or fails, the gateway retries with backoff and then moves to the next provider in the chain. Every call is logged with tokens, cost and latency, and each user has a daily quota checked before any call.

## Run it

**Docker (everything):**

```bash
cp .env.example .env
docker compose --profile ollama up --build      # or set LLM_PROFILE + API keys and drop the profile
docker compose exec ollama ollama pull llama3.2 && docker compose exec ollama ollama pull qwen2.5:7b
open http://localhost:3000
```

**Without Docker** (Node 22, pnpm, Python 3.11+, Postgres 16):

```bash
pnpm install
createdb jobpilot && pnpm db:migrate && pnpm db:seed
(cd apps/mcp && python -m venv .venv && .venv/bin/pip install -e .)
pnpm dev:api        # :4000
(cd apps/mcp && .venv/bin/python -m jobpilot_mcp.server)   # :4200
pnpm dev:agents     # :4100
pnpm dev:worker
pnpm dev:web        # :3000
```

Load the extension from `apps/extension` via `chrome://extensions` → Developer mode → Load unpacked.

**Gmail and Google sign-in** need a Google Cloud OAuth client (redirect URI `http://localhost:4000/auth/google/callback`). Gmail read access is a restricted scope: an app in testing mode can have up to 100 test users; a public launch needs Google's verification. Without Gmail, set `DEMO_EMAILS_FILE` to replay emails from a JSON file.

## Use it from Claude or Cursor

1. In JobPilot, open **Settings → Access tokens** and create a token with the scopes you want (`applications:read` alone gives read-only access).
2. Add the MCP server:
   - **Claude Code:** `claude mcp add --transport http jobpilot https://<your-host>/mcp --header "Authorization: Bearer <token>"`
   - **Claude (custom connector):** add the server URL and send the token as an `Authorization` request header.
   - **Local, stdio:** run `JOBPILOT_TOKEN=<token> MCP_TRANSPORT=stdio jobpilot-mcp` from any MCP client config.
3. Ask: *"Which of my applications need a follow-up this week?"*

Tools: `find_applications`, `get_application`, `list_pending`, `list_emails_to_review`, `get_insights`, `check_saved`, `get_profile`, `save_job`, `update_status`, `add_note`, `set_reminder`, `add_contact`, `resolve_email_review`, `save_resume_version`, `undo_change`.

## Tests

```bash
pnpm test                                    # unit + integration (needs Postgres; TEST_DATABASE_URL)
(cd apps/mcp && .venv/bin/python -m pytest)  # MCP server
pnpm --filter @jobpilot/scripts e2e          # every service together with a scripted model server
k6 run scripts/k6/api-load.js                # load test (after: pnpm db:seed --load 500)
```

The end-to-end suite starts the API, MCP server, agent server and worker, then checks the real flows: duplicate saves, job parsing, the email pipeline (auto-link, review, new application, OTP filtered), chat updates over MCP, token scopes and cost logging.

## Performance

Measured on 100k applications across 500 users ([details](docs/performance.md)):

| Query | Without index | With index |
|---|---|---|
| Board column (user + status, newest first) | 5.3 ms | 0.33 ms |
| Email → candidate applications (match_signals lookup) | 4.9 ms | 0.13 ms |
| Reminder sweep (due follow-ups) | 6.6 ms | 0.30 ms |

Load test (20 virtual users, 4 endpoints): search p95 went from **238 ms to 25 ms** and throughput from **290 to 1,327 requests/s** after scoping search to the user's own rows ([why](docs/decisions/0014-search-scoped-per-user.md)).

## Roadmap

- OAuth 2.1 authorization server for the MCP endpoint (today: scoped personal access tokens)
- Gmail push notifications (Pub/Sub) instead of polling
- Embedding-based "same job on another site" detection using the pgvector column
- Postgres row-level security as a second line of tenant isolation
- Interview-prep and resume output as downloadable PDFs
