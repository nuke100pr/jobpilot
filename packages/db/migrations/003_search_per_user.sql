-- Search is always within one user's jobs (a few hundred rows), never across users.
-- The global trigram index from 001 made Postgres's generic (prepared) plan scan
-- every user's matching jobs first: 8,001 rows and 32.7 ms at 100k jobs, versus
-- 0.43 ms when it filters by user_id through jobs_user_company.
-- Measured with EXPLAIN ANALYZE; see docs/performance.md.
DROP INDEX IF EXISTS jobs_search_trgm;
