import { ConsoleNotifier, type EmailSource, type RawEmail } from "@jobpilot/adapters";
import { describe, expect, it } from "vitest";
import type { ServiceClient } from "../src/clients";
import { HttpError } from "../src/clients";
import { handleIncomingChat, sendDueReminders, syncMailboxes, type WorkerDeps } from "../src/handlers";

type Route = (body: any, actingUser?: string) => unknown;
function fakeClient(routes: Record<string, Route>, log: string[] = []): ServiceClient {
  return {
    async call(method: string, path: string, opts: { body?: unknown; actingUser?: string } = {}) {
      const key = `${method} ${path.split("?")[0]}`;
      log.push(key);
      const route = routes[key];
      if (!route) throw new HttpError(404, `no route ${key}`);
      return route(opts.body, opts.actingUser);
    },
    async chat() {
      return "agent answer";
    },
  } as unknown as ServiceClient;
}

const email = (id: string, from: string, subject: string): RawEmail => ({ id, threadId: `t-${id}`, from, subject, snippet: "", body: "", receivedAt: "2026-12-10T10:00:00Z" });

function deps(over: Partial<WorkerDeps>): WorkerDeps {
  return {
    api: fakeClient({}),
    agents: fakeClient({}),
    enqueue: async () => {},
    emailSourceFor: () => ({ listNew: async () => ({ ids: [], cursor: "1" }), get: async () => email("x", "", "") }),
    notifiers: [],
    timezone: "Asia/Kolkata",
    log: () => {},
    ...over,
  };
}

describe("syncMailboxes", () => {
  it("skips seen and non-recruiting mail, queues the rest, then saves the cursor", async () => {
    const mails = [email("seen", "x@greenhouse.io", "Thanks for applying"), email("otp", "alerts@bank.com", "Your OTP is 1234"), email("ats", "no-reply@greenhouse.io", "Application received"), email("co", "priya@razorpay.com", "Quick chat")];
    const source: EmailSource = { listNew: async () => ({ ids: mails.map((m) => m.id), cursor: "99" }), get: async (id) => mails.find((m) => m.id === id)! };
    const queued: string[] = [];
    let cursor = "";
    const result = await syncMailboxes(
      deps({
        api: fakeClient({
          "GET /internal/emails/seen": () => ({ seen: ["seen"] }),
          "GET /internal/known-domains": () => ({ domains: ["razorpay.com"] }),
          "PUT /internal/gmail/cursor": (b) => {
            cursor = b.cursor;
            return { ok: true };
          },
        }),
        emailSourceFor: () => source,
        enqueue: async (_n, data) => void queued.push((data as { email: RawEmail }).email.id),
      }),
      [{ userId: "u1", refreshToken: "r", cursor: "50" }],
    );
    expect(queued).toEqual(["ats", "co"]);
    expect(result).toEqual({ queued: 2, skipped: 1 });
    expect(cursor).toBe("99");
  });

  it("does not move the cursor when a mailbox fails mid-sync", async () => {
    const calls: string[] = [];
    const source: EmailSource = {
      listNew: async () => ({ ids: ["a"], cursor: "99" }),
      get: async () => {
        throw new Error("gmail down");
      },
    };
    await syncMailboxes(deps({ api: fakeClient({ "GET /internal/emails/seen": () => ({ seen: [] }), "GET /internal/known-domains": () => ({ domains: [] }) }, calls), emailSourceFor: () => source }), [
      { userId: "u1", refreshToken: "r", cursor: "50" },
    ]);
    expect(calls).not.toContain("PUT /internal/gmail/cursor");
  });
});

describe("reminders", () => {
  it("sends to linked chats and marks every due reminder sent", async () => {
    const notifier = new ConsoleNotifier();
    const marked: string[] = [];
    const sent = await sendDueReminders(
      deps({
        notifiers: [Object.assign(notifier, { provider: "telegram" as const }) as never],
        api: fakeClient({
          "GET /internal/reminders/due": () => ({ items: [{ id: "r1", userId: "u1", text: "Follow up", company: "Zepto", title: "SDE" }, { id: "r2", userId: "u2", text: "Prep", company: null, title: null }] }),
          "GET /internal/chat-links": () => ({ items: [{ provider: "telegram", externalId: "chat-1", userId: "u1" }] }),
          "POST /internal/reminders/r1/sent": () => (marked.push("r1"), {}),
          "POST /internal/reminders/r2/sent": () => (marked.push("r2"), {}),
        }),
      }),
    );
    expect(sent).toBe(1);
    expect(notifier.sent).toEqual([{ to: "chat-1", text: "Reminder: Follow up (SDE at Zepto)" }]);
    expect(marked).toEqual(["r1", "r2"]);
  });
});

describe("incoming chat", () => {
  it("links an account with a code", async () => {
    const reply = await handleIncomingChat(deps({ api: fakeClient({ "POST /internal/chat-links/claim": () => ({ userId: "u1" }) }) }), { provider: "telegram", externalId: "1", text: "/link 123456" });
    expect(reply).toMatch(/Linked/);
  });

  it("asks unlinked chats to link first", async () => {
    const reply = await handleIncomingChat(deps({}), { provider: "telegram", externalId: "1", text: "hi" });
    expect(reply).toMatch(/Link this chat first/);
  });

  it("answers linked chats through the agent server", async () => {
    const reply = await handleIncomingChat(
      deps({ api: fakeClient({ "GET /internal/chat-links/telegram/1": () => ({ userId: "u1" }), "POST /internal/sessions": () => ({ token: "t" }) }) }),
      { provider: "telegram", externalId: "1", text: "what's pending?" },
    );
    expect(reply).toBe("agent answer");
  });
});
