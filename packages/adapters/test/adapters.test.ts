import { describe, expect, it } from "vitest";
import { formatDigest, GmailSource, htmlToText, parseGmailMessage } from "../src";

const b64 = (s: string) => Buffer.from(s).toString("base64url");

describe("gmail parsing", () => {
  it("prefers text/plain and reads headers", () => {
    const m = parseGmailMessage({
      id: "m1",
      threadId: "t1",
      internalDate: "1765700000000",
      payload: {
        headers: [
          { name: "From", value: "Priya <priya@razorpay.com>" },
          { name: "Subject", value: "Interview: SDE" },
        ],
        parts: [
          { mimeType: "text/html", body: { data: b64("<p>html</p>") } },
          { mimeType: "text/plain", body: { data: b64("Hi Prakhar, are you free on Thursday?") } },
        ],
      },
    });
    expect(m).toMatchObject({ from: "Priya <priya@razorpay.com>", subject: "Interview: SDE", body: "Hi Prakhar, are you free on Thursday?" });
  });

  it("keeps links when converting HTML", () => {
    expect(htmlToText('<p>Start your <a href="https://hackerrank.com/test/abc">assessment</a></p>')).toBe("Start your assessment (https://hackerrank.com/test/abc)");
  });

  it("syncs incrementally and falls back to a scan when the cursor expired", async () => {
    const calls: string[] = [];
    const fake: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url.replace("https://gmail.googleapis.com/gmail/v1/users/me", ""));
      if (url.includes("oauth2")) return Response.json({ access_token: "at", expires_in: 3600 });
      if (url.endsWith("/profile")) return Response.json({ historyId: "200" });
      if (url.includes("/history?startHistoryId=150")) return Response.json({ history: [{ messagesAdded: [{ message: { id: "a" } }, { message: { id: "b" } }] }] });
      if (url.includes("/history?startHistoryId=1")) return new Response("", { status: 404 });
      if (url.includes("/messages?q=")) return Response.json({ messages: [{ id: "x" }] });
      return new Response("", { status: 500 });
    };
    const src = new GmailSource({ refreshToken: "r", clientId: "c", clientSecret: "s", fetchImpl: fake });
    expect(await src.listNew("150")).toEqual({ ids: ["a", "b"], cursor: "200" });
    expect(await src.listNew("1")).toEqual({ ids: ["x"], cursor: "200" });
    expect(calls.filter((c) => c.includes("oauth2")).length).toBe(1); // access token is cached
  });
});

describe("digest", () => {
  it("returns null when there is nothing to say", () => {
    expect(formatDigest({ due: [], reminders: [], emailsToReview: 0 }, "Asia/Kolkata")).toBeNull();
  });
  it("lists what is due", () => {
    const text = formatDigest({ due: [{ company: "Zepto", title: "SDE", nextAction: "Interview", nextActionAt: "2026-12-18T09:30:00Z" }], reminders: [], emailsToReview: 2 }, "Asia/Kolkata")!;
    expect(text).toContain("Interview: SDE at Zepto");
    expect(text).toContain("3:00 pm");
    expect(text).toContain("2 recruiter emails");
  });
});
