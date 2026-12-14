/**
 * Integration tests against a real Postgres (TEST_DATABASE_URL). Each run
 * starts from an empty schema, then drives the API through app.request().
 */
import { connect, runMigrations, type Sql } from "@jobpilot/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { loadEnv } from "../src/env";

const DB = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/jobpilot_test";
const env = loadEnv({ DATABASE_URL: DB, SERVICE_TOKEN: "test-service-token-123456", JWT_SECRET: "test-jwt-secret-1234567890", RATE_LIMIT_PER_MINUTE: "10000" });
const sent: Array<{ name: string; data: object }> = [];
let sql: Sql;
let app: ReturnType<typeof createApp>;

type Json = Record<string, any>;
async function call(method: string, path: string, opts: { token?: string; body?: unknown; acting?: string } = {}): Promise<{ status: number; json: Json }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.acting) headers["x-acting-user"] = opts.acting;
  const res = await app.request(path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.status, json: (await res.json()) as Json };
}
const login = async (email: string) => (await call("POST", "/auth/dev-login", { body: { email, name: email.split("@")[0] } })).json as { token: string; userId: string };
const service = (userId: string) => ({ token: env.SERVICE_TOKEN, acting: userId });

beforeAll(async () => {
  const admin = connect(DB, 1);
  await admin.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await admin.end();
  await runMigrations(DB);
  sql = connect(DB, 5);
  app = createApp({ sql, env, queue: { send: async (name, data) => void sent.push({ name, data }) } });
});
afterAll(async () => {
  await sql?.end();
});

describe("auth and tokens", () => {
  it("logs in, reads /me and rejects bad tokens", async () => {
    const { token } = await login("asha@example.com");
    const me = await call("GET", "/me", { token });
    expect(me.status).toBe(200);
    expect(me.json.email).toBe("asha@example.com");
    expect((await call("GET", "/me", { token: "garbage" })).status).toBe(401);
    expect((await call("GET", "/applications")).status).toBe(401);
  });

  it("enforces personal-token scopes", async () => {
    const { token } = await login("ravi@example.com");
    const created = await call("POST", "/tokens", { token, body: { name: "claude", scopes: ["applications:read"] } });
    expect(created.status).toBe(201);
    const pat = created.json.token as string;
    expect(pat.startsWith("jp_pat_")).toBe(true);
    expect((await call("GET", "/applications", { token: pat })).status).toBe(200);
    const write = await call("POST", "/jobs", { token: pat, body: { url: "https://www.linkedin.com/jobs/view/111111111/" } });
    expect(write.status).toBe(403);
    // tokens cannot mint tokens
    expect((await call("POST", "/tokens", { token: pat, body: { name: "x", scopes: ["admin"] } })).status).toBe(403);
    await call("DELETE", `/tokens/${created.json.id}`, { token });
    expect((await call("GET", "/applications", { token: pat })).status).toBe(401);
  });

  it("keeps internal routes for services", async () => {
    const { token, userId } = await login("svc@example.com");
    expect((await call("GET", "/internal/known-domains", { token })).status).toBe(403);
    expect((await call("GET", "/internal/known-domains", service(userId))).status).toBe(200);
  });
});

describe("saving jobs", () => {
  it("dedupes the same LinkedIn job across URL variants", async () => {
    const { token } = await login("neha@example.com");
    const first = await call("POST", "/jobs", {
      token,
      body: { url: "https://www.linkedin.com/jobs/view/3981234567/?trk=abc", company: "Razorpay", title: "SDE 1", pageText: "x".repeat(100) },
    });
    expect(first.status).toBe(201);
    const second = await call("POST", "/jobs", { token, body: { url: "https://www.linkedin.com/jobs/search/?currentJobId=3981234567&keywords=sde" } });
    expect(second.status).toBe(200);
    expect(second.json.applicationId).toBe(first.json.applicationId);
    expect(sent.filter((s) => s.name === "parse-job")).toHaveLength(1);

    const lookup = await call("GET", `/jobs/lookup?url=${encodeURIComponent("https://in.linkedin.com/jobs/view/sde-at-razorpay-3981234567")}`, { token });
    expect(lookup.json.saved).toBe(true);
    expect(lookup.json.application.company).toBe("Razorpay");
  });

  it("does not show one user's jobs to another", async () => {
    const a = await login("a1@example.com");
    const b = await login("b1@example.com");
    const saved = await call("POST", "/jobs", { token: a.token, body: { url: "https://boards.greenhouse.io/acme/jobs/42", company: "Acme", title: "Engineer" } });
    expect((await call("GET", `/applications/${saved.json.applicationId}`, { token: b.token })).status).toBe(404);
    expect((await call("GET", `/applications/${saved.json.applicationId}`, { token: a.token })).status).toBe(200);
  });
});

describe("status changes", () => {
  it("records events and undoes a change", async () => {
    const { token } = await login("kiran@example.com");
    const saved = await call("POST", "/jobs", { token, body: { url: "https://jobs.lever.co/zepto/abc-123", company: "Zepto", title: "Backend Engineer" } });
    const id = saved.json.applicationId;
    const changed = await call("POST", `/applications/${id}/status`, { token, body: { status: "applied" } });
    expect(changed.json.changed).toBe(true);
    let app = await call("GET", `/applications/${id}`, { token });
    expect(app.json.status).toBe("applied");
    expect(app.json.nextAction).toBe("Follow up if no reply");
    expect(app.json.events.map((e: Json) => e.type)).toEqual(["status_changed", "saved"]);

    expect((await call("POST", `/events/${changed.json.eventId}/undo`, { token })).status).toBe(200);
    app = await call("GET", `/applications/${id}`, { token });
    expect(app.json.status).toBe("saved");
    expect(app.json.appliedAt).toBeNull();
    expect((await call("POST", `/events/${changed.json.eventId}/undo`, { token })).status).toBe(409);
  });
});

describe("email matching", () => {
  let token = "";
  let userId = "";
  let assoc = "";
  let sde = "";
  const email = (over: Json) => ({
    gmailId: `g-${Math.random()}`,
    threadId: `t-${Math.random()}`,
    from: "Razorpay Careers <careers@razorpay.com>",
    subject: "",
    snippet: "",
    body: "",
    receivedAt: new Date().toISOString(),
    ...over,
    extracted: { classification: "application_received", company: "Razorpay", roleTitle: null, jobIds: [], links: [], dates: [], recruiterName: null, ...(over.extracted ?? {}) },
  });

  beforeAll(async () => {
    ({ token, userId } = await login("prakhar@example.com"));
    assoc = (await call("POST", "/jobs", { token, body: { url: "https://boards.greenhouse.io/razorpay/jobs/5521874", company: "Razorpay", title: "Associate Engineer" } })).json.applicationId;
    sde = (await call("POST", "/jobs", { token, body: { url: "https://www.linkedin.com/jobs/view/3981234599/", company: "Razorpay", title: "SDE" } })).json.applicationId;
    await call("POST", `/applications/${assoc}/status`, { token, body: { status: "applied" } });
    await call("POST", `/applications/${sde}/status`, { token, body: { status: "applied" } });
  });

  it("auto-links when the role title tells the applications apart", async () => {
    const r = await call("POST", "/internal/emails", { ...service(userId), body: email({ gmailId: "g1", threadId: "th-assoc", subject: "Thanks for applying: Associate Engineer", extracted: { roleTitle: "Associate Engineer" } }) });
    expect(r.json.outcome).toBe("auto_linked");
    expect(r.json.applicationIds).toEqual([assoc]);
  });

  it("is idempotent for a re-delivered email", async () => {
    const r = await call("POST", "/internal/emails", { ...service(userId), body: email({ gmailId: "g1", threadId: "th-assoc" }) });
    expect(r.json.outcome).toBe("duplicate");
  });

  it("asks the user when nothing separates the two, then learns from the answer", async () => {
    const vague = email({ gmailId: "g2", threadId: "th-test", subject: "Complete your HackerRank assessment", extracted: { classification: "assessment", links: ["https://www.hackerrank.com/test/abc123"] } });
    const r = await call("POST", "/internal/emails", { ...service(userId), body: vague });
    expect(r.json.outcome).toBe("needs_review");
    const review = await call("GET", "/review", { token });
    expect(review.json.items).toHaveLength(1);
    expect(review.json.items[0].matchCandidates).toHaveLength(2);

    expect((await call("POST", `/review/${r.json.emailId}`, { token, body: { applicationIds: [sde] } })).status).toBe(200);
    const app = await call("GET", `/applications/${sde}`, { token });
    expect(app.json.status).toBe("assessment");

    // A reminder in the same thread now matches on its own.
    const followUp = await call("POST", "/internal/emails", { ...service(userId), body: email({ gmailId: "g3", threadId: "th-test", subject: "Reminder: assessment due tomorrow", extracted: { classification: "assessment" } }) });
    expect(followUp.json.outcome).toBe("auto_linked");
    expect(followUp.json.applicationIds).toEqual([sde]);
  });

  it("never moves an application backwards on an old email", async () => {
    await call("POST", `/applications/${assoc}/status`, { token, body: { status: "interview" } });
    await call("POST", "/internal/emails", { ...service(userId), body: email({ gmailId: "g4", threadId: "th-assoc", subject: "We received your application" }) });
    expect((await call("GET", `/applications/${assoc}`, { token })).json.status).toBe("interview");
  });

  it("creates an application from an email about a job never saved", async () => {
    const r = await call("POST", "/internal/emails", {
      ...service(userId),
      body: email({ gmailId: "g5", from: "CRED Hiring <no-reply@cred.club>", extracted: { company: "CRED", roleTitle: "Backend Engineer" } }),
    });
    expect(r.json.outcome).toBe("new_application");
    const app = await call("GET", `/applications/${r.json.applicationIds[0]}`, { token });
    expect(app.json.company).toBe("CRED");
    expect(app.json.status).toBe("applied");
  });

  it("serves pending items and insights", async () => {
    const pending = await call("GET", "/pending?days=30", { token });
    expect(pending.status).toBe(200);
    expect(pending.json.due.length).toBeGreaterThan(0);
    const insights = await call("GET", "/insights", { token });
    expect(insights.json.byStatus.length).toBeGreaterThan(0);
    const search = await call("GET", "/applications?q=razorpay%20associate", { token });
    expect(search.json.items.map((i: Json) => i.id)).toEqual([assoc]);
  });
});

describe("workspaces", () => {
  it("lets mentors read members' boards, and nobody else", async () => {
    const owner = await login("cell@example.com");
    const mentor = await login("mentor@example.com");
    const student = await login("student@example.com");
    const outsider = await login("outsider@example.com");
    await call("POST", "/jobs", { token: student.token, body: { url: "https://boards.greenhouse.io/x/jobs/7", company: "X", title: "SDE" } });
    const ws = (await call("POST", "/workspaces", { token: owner.token, body: { name: "IIT Ropar 2027" } })).json;
    await call("POST", `/workspaces/${ws.id}/members`, { token: owner.token, body: { email: "mentor@example.com", role: "mentor" } });
    await call("POST", `/workspaces/${ws.id}/members`, { token: owner.token, body: { email: "student@example.com", role: "member" } });
    expect((await call("POST", `/workspaces/${ws.id}/members`, { token: mentor.token, body: { email: "outsider@example.com", role: "member" } })).status).toBe(403);

    const board = `/workspaces/${ws.id}/members/${student.userId}/applications`;
    expect((await call("GET", board, { token: mentor.token })).json.items).toHaveLength(1);
    expect((await call("GET", board, { token: outsider.token })).status).toBe(403);
    expect((await call("GET", `/workspaces/${ws.id}/members/${mentor.userId}/applications`, { token: student.token })).status).toBe(403);
  });
});
