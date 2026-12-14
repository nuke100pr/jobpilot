import { ChatInput, MasterResume, type MemoryMessage } from "@jobpilot/contracts";
import { AllProvidersFailedError, QuotaExceededError, type ChatMessage, type ProviderAdapter } from "@jobpilot/llm";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { classifyEmail, parseJob, tailorResume } from "./agents/extractors";
import { runChat } from "./agents/runner";
import { ApiClient, ApiError } from "./apiClient";
import type { Env } from "./env";
import { llmFor } from "./llm";
import { connectTools, type ToolBox } from "./mcpTools";

export interface AgentDeps {
  env: Env;
  /** Tests inject fake providers and tools. */
  adapters?: Record<string, ProviderAdapter>;
  tools?: (token: string) => Promise<ToolBox>;
}

const bearer = (c: Context) => {
  const h = c.req.header("authorization") ?? "";
  if (!h.startsWith("Bearer ")) throw new HTTPException(401, { message: "sign in required" });
  return h.slice(7).trim();
};

async function json<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HTTPException(400, { message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
  return parsed.data;
}

export function createAgentApp(deps: AgentDeps) {
  const { env } = deps;
  const tools = deps.tools ?? ((token: string) => connectTools(env.MCP_URL, token));
  const app = new Hono();

  app.use("*", cors({ origin: (o) => (o === env.WEB_URL ? o : null), allowHeaders: ["authorization", "content-type", "x-timezone"], allowMethods: ["GET", "POST"] }));
  app.get("/health", (c) => c.json({ ok: true, service: "agents" }));

  /**
   * Chat over server-sent events. Events: agent, text, tool_call, tool_result, done, error.
   * The caller's own token is used for MCP, so the agent can do exactly what the user can.
   */
  app.post("/chat", async (c) => {
    const token = bearer(c);
    const input = await json(c, ChatInput);
    const api = new ApiClient(env.API_URL, { token });
    const me = await api.me().catch((e: ApiError) => {
      throw new HTTPException(e.status === 401 ? 401 : 502, { message: e.message });
    });
    const timezone = c.req.header("x-timezone") ?? env.DEFAULT_TIMEZONE;

    return streamSSE(c, async (stream) => {
      const llm = llmFor(api, me.id, deps.adapters);
      let box: ToolBox | null = null;
      try {
        const [memory, toolbox] = await Promise.all([api.memory(input.threadId, 20), tools(token)]);
        box = toolbox;
        const history: ChatMessage[] = memory.messages
          .filter((m): m is MemoryMessage & { role: "user" | "assistant" } => m.role !== "tool")
          .map((m) => ({ role: m.role, content: m.content }));
        let answer = "";
        for await (const ev of runChat({ llm, tools: box, userId: me.id, history, message: input.message, now: new Date(), timezone, maxSteps: env.MAX_AGENT_STEPS, signal: c.req.raw.signal })) {
          if (ev.type === "done") answer = ev.text;
          await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
        }
        await api.remember(input.threadId, [
          { role: "user", content: input.message },
          { role: "assistant", content: answer },
        ]);
      } catch (err) {
        const message =
          err instanceof QuotaExceededError ? err.message : err instanceof AllProvidersFailedError ? "The AI providers are unavailable right now. Please try again shortly." : "Something went wrong.";
        if (!(err instanceof QuotaExceededError)) console.error(err);
        await stream.writeSSE({ event: "error", data: JSON.stringify({ type: "error", message }) });
      } finally {
        await box?.close().catch(() => {});
        await llm.flush();
      }
    });
  });

  /** Tailor the user's resume for one application and store it. */
  app.post("/resume/tailor", async (c) => {
    const token = bearer(c);
    const { applicationId } = await json(c, z.object({ applicationId: z.string().uuid() }));
    const api = new ApiClient(env.API_URL, { token });
    const me = await api.me();
    const llm = llmFor(api, me.id, deps.adapters);
    const box = await tools(token);
    try {
      const appRes = await box.call("get_application", { application_id: applicationId });
      const profRes = await box.call("get_profile", {});
      if (!appRes.ok) throw new HTTPException(404, { message: "application not found" });
      const application = JSON.parse(appRes.text) as { company: string; title: string; summary?: string; skills?: string[] };
      const master = MasterResume.safeParse((JSON.parse(profRes.text) as { masterResume: unknown }).masterResume);
      if (!master.success) throw new HTTPException(400, { message: "add your master resume in Settings first" });
      const { resume, violations } = await tailorResume(llm, {
        master: master.data,
        job: { company: application.company, title: application.title, description: `${application.summary ?? ""}\nSkills: ${(application.skills ?? []).join(", ")}` },
        userId: me.id,
      });
      const saved = await box.call("save_resume_version", { application_id: applicationId, resume });
      if (!saved.ok) throw new HTTPException(502, { message: saved.text });
      return c.json({ resume, versionId: (JSON.parse(saved.text) as { id: string }).id, correctedBullets: violations });
    } finally {
      await box.close().catch(() => {});
      await llm.flush();
    }
  });

  // ---- internal extraction endpoints for the worker (service token + acting user) ----

  const service = (c: Context) => {
    if (bearer(c) !== env.SERVICE_TOKEN) throw new HTTPException(403, { message: "service credentials required" });
    const userId = c.req.header("x-acting-user");
    if (!userId) throw new HTTPException(400, { message: "x-acting-user required" });
    return { userId, api: new ApiClient(env.API_URL, { token: env.SERVICE_TOKEN, actingUser: userId }) };
  };

  app.post("/internal/parse-job", async (c) => {
    const { userId, api } = service(c);
    const input = await json(c, z.object({ url: z.string(), text: z.string() }));
    const llm = llmFor(api, userId, deps.adapters);
    try {
      return c.json(await parseJob(llm, { ...input, userId }));
    } finally {
      await llm.flush();
    }
  });

  app.post("/internal/classify-email", async (c) => {
    const { userId, api } = service(c);
    const input = await json(c, z.object({ from: z.string(), subject: z.string(), body: z.string(), receivedAt: z.string() }));
    const llm = llmFor(api, userId, deps.adapters);
    try {
      return c.json(await classifyEmail(llm, { ...input, userId }));
    } finally {
      await llm.flush();
    }
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    if (err instanceof QuotaExceededError) return c.json({ error: err.message }, 429);
    if (err instanceof AllProvidersFailedError) return c.json({ error: "AI providers unavailable" }, 503);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });
  return app;
}
