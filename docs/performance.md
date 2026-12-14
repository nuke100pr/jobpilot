# Performance

All numbers below were measured on a laptop-class machine with Postgres 16, after `pnpm db:seed --load 500` (500 users × 200 applications = 100,000 applications, plus their jobs and match signals) and `ANALYZE`.

## Query plans

Measured with `EXPLAIN (ANALYZE)`, comparing each query with and without its index (indexes dropped inside a rolled-back transaction).

| Query | Index | Without | With | Plan change |
|---|---|---|---|---|
| Board column: one user's applications in one status, newest first | `applications (user_id, status, status_changed_at DESC)` | 5.26 ms | 0.33 ms | Seq scan of 100k rows → index scan returning 50 rows already sorted |
| Email matching: applications sharing any clue with an email | `match_signals (user_id, kind, value)` | 4.90 ms | 0.13 ms | Seq scan → bitmap index scan on the (kind, value) pairs |
| Reminder sweep: follow-ups due now | partial `applications (next_action_at) WHERE next_action_at IS NOT NULL` | 6.63 ms | 0.30 ms | Seq scan + sort → index scan in due order |

## Finding: a global index made per-user search slower

The first load test missed its target on one endpoint:

| Endpoint (20 virtual users, 20 s) | p95 |
|---|---|
| board | 83 ms |
| lookup | 73 ms |
| pending | 110 ms |
| **search** | **238 ms** |

`EXPLAIN ANALYZE` of the search SQL by hand took 1.4 ms, so the query itself looked fine. The difference was the **prepared statement**: the driver prepares queries, and after a few executions Postgres may switch to a *generic plan* that does not know the parameter values. Forcing that plan (`SET plan_cache_mode = force_generic_plan`) reproduced the problem:

```
Bitmap Index Scan on jobs_search_trgm  (rows=8001)    <- every user's jobs matching '%razorpay%'
Index Scan using applications_job_id_key (loops=8001)
Execution Time: 32.667 ms
```

The global trigram index on `company || ' ' || title` looked attractive to the planner, but search is always within **one** user's few hundred jobs. Two changes:

1. Filter `jobs` by `user_id` as well as `applications`, so the planner can start from the user's rows.
2. Drop the global trigram index (migration `003_search_per_user.sql`).

```
Bitmap Index Scan on jobs_user_company  (rows=200)
Execution Time: 0.428 ms
```

Load test after the change:

| Endpoint | p95 before | p95 after |
|---|---|---|
| board | 83 ms | 24 ms |
| lookup | 73 ms | 23 ms |
| pending | 110 ms | 27 ms |
| search | 238 ms | 25 ms |
| **throughput** | **290 req/s** | **1,327 req/s** |

Every endpoint improved, not only search: slow searches had been holding pool connections, so other requests queued behind them.

Lesson: test the plan the application actually gets. A hand-run `EXPLAIN` uses a custom plan for the literal values; production uses prepared statements.

## Reproduce

```bash
pnpm db:seed --load 500
RATE_LIMIT_PER_MINUTE=1000000 pnpm dev:api
k6 run scripts/k6/api-load.js
```
