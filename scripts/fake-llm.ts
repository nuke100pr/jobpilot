/**
 * A deterministic, OpenAI-compatible model server for end-to-end tests.
 * It answers by simple rules instead of a real model, so the whole system
 * (API, MCP, agents, worker) can be tested without keys, cost or flakiness.
 *
 *   tsx scripts/fake-llm.ts            # listens on :4999
 *   LLM_CONFIG='{"providers":{"fake":{"kind":"openai-compatible","baseUrl":"http://localhost:4999/v1"}},"aliases":{...}}'
 */
import { createServer } from "node:http";

type Msg = { role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string };
type Tool = { function: { name: string } };

const PORT = Number(process.env.FAKE_LLM_PORT ?? 4999);

function classifyEmail(text: string) {
  const from = text.match(/^From: (.*)$/m)?.[1] ?? "";
  const subject = text.match(/^Subject: (.*)$/m)?.[1] ?? "";
  const body = text.split("\n\n").slice(1).join("\n\n");
  const all = `${subject}\n${body}`.toLowerCase();
  const classification = /regret|not moving forward|unfortunately/.test(all)
    ? "rejection"
    : /offer letter|pleased to offer/.test(all)
      ? "offer"
      : /assessment|hackerrank|coding test/.test(all)
        ? "assessment"
        : /interview/.test(all)
          ? "interview_invite"
          : /received your application|thank you for applying|thanks for applying/.test(all)
            ? "application_received"
            : /newsletter|job alert/.test(all)
              ? "other"
              : "recruiter_message";
  const company = from.match(/^"?([A-Za-z0-9 .&]+?)(?: Careers| Hiring| Talent| Recruiting)?"? </)?.[1]?.trim() ?? null;
  const roleTitle = `${body}\n${subject}`.match(/(?:for|as) the ([A-Z][A-Za-z0-9 -]+?) (?:role|position)/)?.[1]?.trim() ?? null;
  const links = body.match(/https?:\/\/[^\s)]+/g) ?? [];
  return { classification, company, roleTitle, jobIds: [], links, dates: [], recruiterName: null };
}

function parseJob(text: string) {
  const page = text.split("Page text:\n")[1] ?? "";
  const lines = page.split("\n").map((l) => l.trim()).filter(Boolean);
  const title = lines[0] ?? "Software Engineer";
  const company = page.match(/(?:at|About) ([A-Z][A-Za-z]+)/)?.[1] ?? "Unknown";
  const skills = ["TypeScript", "PostgreSQL", "Kafka", "Python", "Go"].filter((s) => page.includes(s));
  return { company, title, location: page.match(/Location: (.*)/)?.[1] ?? null, salary: null, skills, reqId: page.match(/Req(?:uisition)? ID: (\S+)/)?.[1] ?? null, companyDomain: null, summary: lines.slice(1, 3).join(" ") };
}

function reply(messages: Msg[], tools: Tool[]): { content?: string; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> } {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content ?? "").join("\n");
  const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";

  if (system.includes("Pick the one agent")) {
    const msg = lastUser.split("Latest message:").pop()!.toLowerCase();
    const agent = /rate|how many|per week|insight/.test(msg) ? "insights" : /prep|prepare/.test(msg) ? "interview_prep" : /^(hi|hello|help)\b/.test(msg.trim()) ? "general" : "tracker";
    return { content: JSON.stringify({ agent, reason: "rule" }) };
  }
  if (system.includes("Classify a job-search email")) return { content: JSON.stringify(classifyEmail(lastUser)) };
  if (system.includes("Extract the job posting")) return { content: JSON.stringify(parseJob(lastUser)) };

  // Tool loop: one round of tools, then a summary.
  const toolMsgs = messages.filter((m) => m.role === "tool");
  const names = new Set(tools.map((t) => t.function.name));
  const call = (name: string, args: object) => ({ tool_calls: [{ id: `call_${toolMsgs.length}`, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }] });
  const userMsg = lastUser.toLowerCase();

  if (toolMsgs.length === 0) {
    if (names.has("get_insights") && /rate|insight/.test(userMsg)) return call("get_insights", {});
    const reject = userMsg.match(/mark (?:the )?(.+?) (?:as )?rejected/);
    if (reject && names.has("find_applications")) return call("find_applications", { query: reject[1] });
    if (names.has("list_pending")) return call("list_pending", { days: 7 });
  }
  if (toolMsgs.length === 1 && /rejected/.test(userMsg) && names.has("update_status")) {
    const found = JSON.parse(toolMsgs[0]!.content ?? "[]") as Array<{ id: string; company: string; title: string }>;
    if (found.length === 1) return call("update_status", { application_id: found[0]!.id, status: "rejected" });
    return { content: `I found ${found.length} matching applications: ${found.map((f) => `${f.title} at ${f.company}`).join(", ")}. Which one?` };
  }
  const last = toolMsgs.at(-1)?.content ?? "";
  return { content: `Done. (tool said: ${last.slice(0, 160)})` };
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (req.url?.endsWith("/embeddings")) {
      const { input } = JSON.parse(raw) as { input: string[] };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: input.map((_, i) => ({ index: i, embedding: [0.1, 0.2, 0.3] })), usage: { prompt_tokens: 3 } }));
      return;
    }
    const body = JSON.parse(raw || "{}") as { messages: Msg[]; tools?: Tool[]; stream?: boolean; model: string };
    const out = reply(body.messages ?? [], body.tools ?? []);
    const usage = { prompt_tokens: 100, completion_tokens: 20 };
    if (!body.stream) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: out.content ?? null, tool_calls: out.tool_calls }, finish_reason: out.tool_calls ? "tool_calls" : "stop" }], usage }));
      return;
    }
    res.setHeader("content-type", "text/event-stream");
    if (out.content) for (const piece of out.content.match(/.{1,20}/gs) ?? []) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
    if (out.tool_calls) res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: out.tool_calls.map((t, index) => ({ index, ...t })) } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: out.tool_calls ? "tool_calls" : "stop" }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
}).listen(PORT, () => console.log(`fake llm on :${PORT}`));
