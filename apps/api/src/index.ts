import { serve } from "@hono/node-server";
import { connect, runMigrations } from "@jobpilot/db";
import PgBoss from "pg-boss";
import { createApp } from "./app";
import { loadEnv } from "./env";
import type { Queue } from "./types";

const env = loadEnv();
await runMigrations(env.DATABASE_URL);
const sql = connect(env.DATABASE_URL, 20);

// pg-boss stores its queue in the same Postgres: no extra infrastructure to run.
const boss = new PgBoss(env.DATABASE_URL);
boss.on("error", (e) => console.error("pg-boss", e));
await boss.start();
const created = new Set<string>();
const queue: Queue = {
  async send(name, data, opts) {
    if (!created.has(name)) {
      await boss.createQueue(name);
      created.add(name);
    }
    await boss.send(name, data, { singletonKey: opts?.singletonKey, startAfter: opts?.startAfter, retryLimit: 3, retryBackoff: true });
  },
};

const app = createApp({ sql, env, queue });
const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => console.log(`api listening on :${info.port}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    server.close();
    await boss.stop({ graceful: true });
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}
