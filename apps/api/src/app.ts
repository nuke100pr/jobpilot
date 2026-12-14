import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { authenticate } from "./auth";
import { rateLimit } from "./http";
import { applications } from "./routes/applications";
import { auth } from "./routes/auth";
import { emails } from "./routes/emails";
import { insights } from "./routes/insights";
import { jobs } from "./routes/jobs";
import { misc } from "./routes/misc";
import { workspaces } from "./routes/workspaces";
import type { AppEnv, Deps } from "./types";

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    c.set("sql", deps.sql);
    c.set("env", deps.env);
    c.set("queue", deps.queue);
    c.set("principal", null);
    c.set("isService", false);
    await next();
  });
  app.use(
    "*",
    cors({
      // The web app, and the Chrome extension (chrome-extension://<id>).
      origin: (origin) => (origin === deps.env.WEB_URL || origin?.startsWith("chrome-extension://") ? origin : null),
      allowHeaders: ["authorization", "content-type"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    }),
  );
  app.use("*", authenticate);
  app.use("*", rateLimit(deps.env.RATE_LIMIT_PER_MINUTE));

  app.get("/health", async (c) => {
    await deps.sql`SELECT 1`;
    return c.json({ ok: true, service: "api" });
  });

  for (const routes of [auth, jobs, applications, emails, insights, workspaces, misc]) app.route("/", routes);

  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));
  return app;
}
