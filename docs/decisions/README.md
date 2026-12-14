# Design decisions

Each record states the problem, the options considered, the decision and its trade-offs.

- [Monorepo with shared contracts](0001-monorepo-with-shared-contracts.md)
- [Only the Backend API touches the database](0002-only-the-api-touches-the-database.md)
- [Plain SQL instead of an ORM](0003-plain-sql-instead-of-an-orm.md)
- [Postgres as the job queue](0004-postgres-as-the-queue.md)
- [A swappable LLM layer ("the battery")](0005-swappable-llm-layer.md)
- [Agents reach data through MCP, with the user's own token](0006-agents-use-mcp-with-the-users-token.md)
- [Matching emails to applications](0007-email-matching.md)
- [Deduplicating saved jobs](0008-deduplicating-jobs.md)
- [Rate limiting](0009-rate-limiting.md)
- [Authentication, scopes and roles](0010-authentication-and-scopes.md)
- [Server-sent events for chat streaming](0011-sse-for-chat.md)
- [The resume tailor may not invent](0012-resume-tailor-guardrail.md)
- [An idempotent email pipeline](0013-idempotent-email-pipeline.md)
- [Search is scoped to the user's rows](0014-search-scoped-per-user.md)
- [A rule-based pre-filter before any model call](0015-rule-prefilter-before-models.md)
