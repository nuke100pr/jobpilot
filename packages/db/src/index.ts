/**
 * Database access. Only the Backend API (and the migration/seed scripts)
 * import this package: every other service goes through the API.
 *
 * We use plain SQL via the `postgres` driver instead of an ORM so every query
 * is visible, can be EXPLAIN ANALYZE'd as written, and tuned by hand.
 */
import postgres from "postgres";

export type Sql = postgres.Sql<Record<string, never>>;
export type Tx = postgres.TransactionSql<Record<string, never>>;
/** Either the pool or an open transaction: services accept both. */
export type Db = Sql | Tx;

export function connect(url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jobpilot", max = 10): Sql {
  return postgres(url, {
    max,
    idle_timeout: 30,
    // snake_case columns <-> camelCase fields
    transform: postgres.camel,
    onnotice: () => {},
  }) as unknown as Sql;
}

export { runMigrations } from "./migrate";
