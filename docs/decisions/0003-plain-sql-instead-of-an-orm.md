# Plain SQL instead of an ORM

## Options
1. **ORM (Prisma, TypeORM).** Fast to start; generated SQL is hidden, and tuning means fighting the abstraction.
2. **Query builder (Drizzle, Kysely).** Typed, closer to SQL.
3. **Plain SQL with the `postgres` driver (chosen).** Tagged templates, parameters always bound, results camel-cased.

## Decision
Every query is written as SQL in the route or service that uses it. Migrations are plain `.sql` files applied by a short runner that takes an advisory lock, so two services starting together cannot race.

## Why
The interesting parts of this system are SQL: upserts that enforce deduplication (`ON CONFLICT ... WHERE external_id IS NOT NULL`), `unnest` to look up many (kind, value) pairs in one query, `FOR UPDATE` row locks for status changes, partial indexes. Seeing the exact SQL makes `EXPLAIN ANALYZE` direct, which is how the search problem in [0014](0014-search-scoped-per-user.md) was found.

## Trade-offs
- Row types are declared by hand at each query.
- No generated migrations: schema changes are written as SQL.
