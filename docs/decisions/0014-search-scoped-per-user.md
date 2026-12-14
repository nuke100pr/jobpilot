# Search is scoped to the user's rows

## Context
Search matched `company || ' ' || title ILIKE '%word%'`, with a global trigram index to speed up the `ILIKE`. Under load, search p95 was 238 ms while other endpoints stayed under 110 ms.

## Finding
A hand-run `EXPLAIN ANALYZE` took 1.4 ms. The application, however, uses prepared statements, and Postgres's generic plan chose the global trigram index: it fetched 8,001 matching jobs across all users, then filtered to one user (32.7 ms).

## Decision
Filter `jobs` by `user_id` too, and drop the global trigram index. The planner now starts from the user's ~200 jobs (0.43 ms).

## Result
Search p95 238 ms → 25 ms, and throughput 290 → 1,327 requests/s, because slow searches had been holding connections that other endpoints were waiting for. Details in [performance.md](../performance.md).

## Lesson
An index that helps "search everything" can hurt "search mine". In a multi-tenant table, put the tenant on every access path, and test the plan the application actually gets.
