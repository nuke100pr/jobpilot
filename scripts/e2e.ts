/**
 * End-to-end test: starts every service (API, MCP server, agent server,
 * worker) plus a scripted model server, then walks through the product the
 * way a user would. Needs Postgres and the MCP virtualenv (see README).
 *
 *   pnpm --filter @jobpilot/scripts e2e
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import PgBoss from "pg-boss";
import postgres from "postgres";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DB = process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jobpilot_e2e";
const SERVICE_TOKEN = "e2e-service-token-1234567890";
const API = "http://localhost:4000";
const AGENTS = "http://localhost:4100";
const MCP = "http://localhost:4200/mcp";
const LLM_CONFIG = JSON.stringify({
  providers: { fake: { kind: "openai-compatible", baseUrl: "http://localhost:4999/v1" } },
  aliases: {
    fast: [{ provider: "fake", model: "fake-fast", inputPer1M: 0.1, outputPer1M: 0.4 }],
    smart: [{ provider: "fake", model: "fake-smart", inputPer1M: 1, outputPer1M: 4 }],
    embed: [{ provider: "fake", model: "fake-embed" }],
  },
  retries: 0,
});

const procs: ChildProcess[] = [];
const common = { DATABASE_URL: DB, SERVICE_TOKEN, API_URL: API, AGENTS_URL: AGENTS, MCP_URL: MCP, JOBPILOT_API_URL: API, LLM_CONFIG, PATH: process.env.PATH ?? "" };

function start(name: string, cmd: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  // detached: each service gets its own process group, so cleanup also stops npx/tsx children.
  const p = spawn(cmd, args, { cwd: join(ROOT, cwd), env: { ...common, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const tag = (d: Buffer) => process.env.E2E_VERBOSE && process.stdout.write(`[${name}] ${d}`);
  p.stdout!.on("data", tag);
  p.stderr!.on("data", (d) => (process.env.E2E_VERBOSE || /error/i.test(String(d))) && process.stdout.write(`[${name}!] ${d}`));
  procs.push(p);
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false>, timeoutMs = 30_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timed out waiting for ${what}${lastErr ? `: ${(lastErr as Error).message}` : ""}`);
}

let token = "";
async function call<T = any>(method: string, path: string, body?: unknown, auth = token): Promise<T> {
  const res = await fetch(`${API}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${auth}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data as T;
}

async function chat(message: string): Promise<{ text: string; tools: string[]; agent: string }> {
  const res = await fetch(`${AGENTS}/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ threadId: "e2e", message }) });
  const raw = await res.text();
  const events = raw
    .split("\n\n")
    .map((b) => b.match(/^data: (.*)$/m)?.[1])
    .filter(Boolean)
    .map((d) => JSON.parse(d!));
  const err = events.find((e) => e.type === "error");
  if (err) throw new Error(`chat error: ${err.message}`);
  return { text: events.find((e) => e.type === "done")?.text ?? "", tools: events.filter((e) => e.type === "tool_call").map((e) => e.name), agent: events.find((e) => e.type === "agent")?.name };
}

const checks: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (!ok) throw new Error(`FAILED: ${label} ${detail === undefined ? "" : JSON.stringify(detail)}`);
  checks.push(label);
  console.log(`  ✓ ${label}`);
}

async function main() {
  const admin = postgres(DB.replace(/\/[^/]+$/, "/postgres"), { max: 1, onnotice: () => {} });
  await admin.unsafe("DROP DATABASE IF EXISTS jobpilot_e2e WITH (FORCE)");
  await admin.unsafe("CREATE DATABASE jobpilot_e2e");
  await admin.end();

  console.log("starting services...");
  start("llm", "npx", ["tsx", "fake-llm.ts"], "scripts");
  start("api", "npx", ["tsx", "src/index.ts"], "apps/api", { PORT: "4000", DEV_LOGIN: "true", RATE_LIMIT_PER_MINUTE: "100000" });
  start("mcp", ".venv/bin/python", ["-m", "jobpilot_mcp.server"], "apps/mcp", { PORT: "4200" });
  start("agents", "npx", ["tsx", "src/index.ts"], "apps/agents", { PORT: "4100" });
  await waitFor("api", async () => (await fetch(`${API}/health`)).ok);
  await waitFor("agents", async () => (await fetch(`${AGENTS}/health`)).ok);
  await waitFor("mcp", async () => (await fetch("http://localhost:4200/health")).ok);

  console.log("scenario:");
  const login = await call<{ token: string; userId: string }>("POST", "/auth/dev-login", { email: "prakhar@example.com", name: "Prakhar" }, "");
  token = login.token;
  start("worker", "npx", ["tsx", "src/index.ts"], "apps/worker", { DEMO_EMAILS_FILE: join(ROOT, "scripts/demo-emails.json"), DEMO_EMAIL_USER: login.userId });

  const jd = (title: string) => `${title}\nAbout Razorpay: payments infrastructure.\nLocation: Bengaluru\nWe use TypeScript, PostgreSQL and Kafka.`;
  const assoc = await call("POST", "/jobs", { url: "https://boards.greenhouse.io/razorpay/jobs/5521874", pageText: jd("Associate Engineer") });
  const sde = await call("POST", "/jobs", { url: "https://www.linkedin.com/jobs/view/3981234567/?trk=x", pageText: jd("SDE 1") });
  const again = await call("POST", "/jobs", { url: "https://www.linkedin.com/jobs/search/?currentJobId=3981234567" });
  check("same LinkedIn job saved twice is one application", again.applicationId === sde.applicationId);

  const parsed = await waitFor("JD parsing", async () => {
    const { items } = await call("GET", "/applications");
    return items.every((i: any) => i.parseStatus === "parsed") && items;
  });
  check("worker parsed both job pages through the agent server", parsed.some((i: any) => i.title === "Associate Engineer" && i.company === "Razorpay"));

  await call("POST", `/applications/${assoc.applicationId}/status`, { status: "applied" });
  await call("POST", `/applications/${sde.applicationId}/status`, { status: "applied" });

  // Trigger a mailbox sync now instead of waiting for the 10-minute schedule.
  const boss = new PgBoss(DB);
  await boss.start();
  await boss.send("gmail-sync", {});
  await boss.stop({ graceful: false });

  const review = await waitFor("email pipeline", async () => {
    const r = await call("GET", "/review");
    const cred = await call("GET", "/applications?q=cred");
    return r.items.length === 1 && cred.items.length === 1 && { review: r.items, cred: cred.items[0] };
  }, 45_000);
  const assocDetail = await call("GET", `/applications/${assoc.applicationId}`);
  check("confirmation email auto-linked to Associate Engineer by role title", assocDetail.emails.length === 1, assocDetail.emails);
  check("vague assessment email sent to review with both Razorpay roles", review.review[0].matchCandidates.length === 2);
  check("rejection from a never-saved job created a CRED application", review.cred.status === "rejected", review.cred);
  const e2eDb = postgres(DB, { max: 1 });
  const otp = await e2eDb`SELECT count(*)::int AS n FROM emails WHERE gmail_id = 'demo-3'`;
  check("OTP email filtered out before any model call", otp[0]!.n === 0);

  await call("POST", `/review/${review.review[0].id}`, { applicationIds: [sde.applicationId] });
  check("review answer moved SDE to assessment", (await call("GET", `/applications/${sde.applicationId}`)).status === "assessment");

  const pending = await chat("what's pending this week?");
  check("chat routed to tracker and used list_pending over MCP", pending.agent === "tracker" && pending.tools.includes("list_pending"), pending);
  const reject = await chat("mark the razorpay associate as rejected");
  check("chat found and updated the right application", reject.tools.join(",") === "find_applications,update_status", reject);
  check("status changed by chat", (await call("GET", `/applications/${assoc.applicationId}`)).status === "rejected");
  const insights = await chat("what is my response rate?");
  check("insights question went to the insights agent", insights.agent === "insights" && insights.tools.includes("get_insights"), insights);

  const pat = await call("POST", "/tokens", { name: "claude", scopes: ["applications:read"] });
  const client = new Client({ name: "e2e", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP), { requestInit: { headers: { authorization: `Bearer ${pat.token}` } } }));
  const found = await client.callTool({ name: "find_applications", arguments: { query: "razorpay" } });
  check("MCP client with a read token can search", JSON.parse((found.content as any)[0].text).length === 2);
  const denied = await client.callTool({ name: "update_status", arguments: { application_id: sde.applicationId, status: "offer" } });
  check("read-only token cannot change data through MCP", denied.isError === true && /Not allowed/.test((denied.content as any)[0].text));
  await client.close();

  const usage = await e2eDb`SELECT count(*)::int AS n, sum(cost_usd)::float AS cost FROM llm_calls`;
  check("every model call was logged with its cost", usage[0]!.n > 5 && usage[0]!.cost > 0, usage[0]);
  await e2eDb.end();

  console.log(`\nall ${checks.length} checks passed`);
}

main()
  .catch((e) => {
    console.error(`\n${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const p of procs) {
      try {
        process.kill(-p.pid!, "SIGTERM");
      } catch {}
    }
    setTimeout(() => process.exit(), 1500);
  });
