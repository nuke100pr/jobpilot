import { createLLM, mock, type LLMConfig } from "@jobpilot/llm";
import { describe, expect, it } from "vitest";
import { tailorResume } from "../src/agents/extractors";
import { runChat, type AgentEvent } from "../src/agents/runner";
import type { ToolBox } from "../src/mcpTools";

const config: LLMConfig = {
  providers: {},
  retries: 0,
  aliases: {
    fast: [{ provider: "m", model: "fast-model", inputPer1M: 0, outputPer1M: 0 }],
    smart: [{ provider: "m", model: "smart-model", inputPer1M: 0, outputPer1M: 0 }],
    embed: [{ provider: "m", model: "e", inputPer1M: 0, outputPer1M: 0 }],
  },
};

function fakeTools(): ToolBox & { calls: Array<[string, Record<string, unknown>]> } {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const names = ["find_applications", "update_status", "get_insights", "list_pending", "add_contact"];
  return {
    calls,
    specs: names.map((name) => ({ name, description: name, parameters: { type: "object" } })),
    async call(name, args) {
      calls.push([name, args]);
      if (name === "find_applications") return { ok: true, text: JSON.stringify([{ id: "app-sde", company: "Razorpay", title: "SDE", status: "applied" }]) };
      if (name === "update_status") return { ok: true, text: JSON.stringify({ changed: true, status: "interview", eventId: 42 }) };
      return { ok: true, text: "{}" };
    },
    async close() {},
  };
}

describe("chat runner", () => {
  it("routes to the tracker, finds the application, updates it and answers", async () => {
    const provider = mock("m", (req) => {
      const isRouter = req.messages.some((m) => m.role === "system" && m.content.includes("Pick the one agent"));
      if (isRouter) return { text: '{"agent":"tracker","reason":"status update"}' };
      const toolResults = req.messages.filter((m) => m.role === "tool").length;
      if (toolResults === 0) return { toolCalls: [{ id: "c1", name: "find_applications", arguments: { query: "razorpay sde" } }] };
      if (toolResults === 1) return { toolCalls: [{ id: "c2", name: "update_status", arguments: { application_id: "app-sde", status: "interview", at: "2026-12-18T15:00:00+05:30" } }] };
      return { text: "Updated SDE at Razorpay to Interview on Dec 18, 3:00 PM." };
    });
    const llm = createLLM({ config, adapters: { m: provider } });
    const tools = fakeTools();
    const events: AgentEvent[] = [];
    for await (const ev of runChat({ llm, tools, userId: "u1", history: [], message: "got interview for razorpay sde on 18th 3pm", now: new Date("2026-12-14T06:00:00Z"), timezone: "Asia/Kolkata", maxSteps: 6 })) {
      events.push(ev);
    }
    expect(events[0]).toMatchObject({ type: "agent", name: "tracker" });
    expect(tools.calls.map(([n]) => n)).toEqual(["find_applications", "update_status"]);
    expect(events.at(-1)).toMatchObject({ type: "done", steps: 3 });
    // The specialist only sees its own tools, and gets the current time.
    const agentCall = provider.calls.find((c) => c.tools?.length)!;
    expect(agentCall.tools!.map((t) => t.name)).not.toContain("get_insights");
    expect(agentCall.messages[0]!.role === "system" && agentCall.messages[0]!.content).toContain("Asia/Kolkata");
  });

  it("refuses tools outside the agent's set", async () => {
    const provider = mock("m", (req) => {
      if (req.messages.some((m) => m.role === "system" && m.content.includes("Pick the one agent"))) return { text: '{"agent":"insights","reason":"numbers"}' };
      if (!req.messages.some((m) => m.role === "tool")) return { toolCalls: [{ id: "x", name: "update_status", arguments: {} }] };
      return { text: "I can't change applications from here." };
    });
    const tools = fakeTools();
    const events: AgentEvent[] = [];
    for await (const ev of runChat({ llm: createLLM({ config, adapters: { m: provider } }), tools, userId: "u", history: [], message: "x", now: new Date(), timezone: "UTC", maxSteps: 4 })) events.push(ev);
    expect(tools.calls).toEqual([]);
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({ ok: false });
  });
});

describe("resume tailor", () => {
  const master = {
    name: "P",
    headline: "",
    skills: ["TypeScript", "PostgreSQL"],
    sections: [{ heading: "Experience", bullets: [{ id: "b1", text: "Cut API latency by 40% with PostgreSQL indexing" }, { id: "b2", text: "Built MCP servers in Python" }] }],
  };

  it("falls back to original wording when the model keeps inventing", async () => {
    const provider = mock("m", () => ({
      text: JSON.stringify({ matchScore: 80, strengths: ["Postgres"], gaps: ["Kafka"], sections: [{ heading: "Experience", bullets: [{ sourceId: "b1", text: "Cut API latency by 90% with Kafka" }, { sourceId: "b2", text: "Built MCP servers in Python" }] }] }),
    }));
    const llm = createLLM({ config, adapters: { m: provider } });
    const { resume, violations } = await tailorResume(llm, { master, job: { company: "Zepto", title: "Backend", description: "Kafka, Postgres" }, userId: "u" });
    expect(violations).toBeGreaterThan(0);
    expect(resume.sections[0]!.bullets[0]!.text).toBe("Cut API latency by 40% with PostgreSQL indexing");
    expect(provider.calls.length).toBe(2); // first try + one corrective retry
  });
});
