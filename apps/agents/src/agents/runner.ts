/**
 * Router + tool-calling loop.
 *
 * 1. The router (cheap model) picks one specialist for the message.
 * 2. The specialist runs a loop: call the model with its tools; if it asks
 *    for tools, run them through MCP and feed the results back; stop when it
 *    answers in text or hits the step limit.
 * Events stream out as they happen, so the UI can show progress.
 */
import type { ChatMessage, LLM, ToolCall } from "@jobpilot/llm";
import { z } from "zod";
import type { ToolBox } from "../mcpTools";
import { AGENTS, type AgentName } from "./definitions";

export type AgentEvent =
  | { type: "agent"; name: AgentName; reason: string }
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; ok: boolean; preview: string }
  | { type: "done"; text: string; steps: number };

const RouteDecision = z.object({
  agent: z.enum(["tracker", "insights", "interview_prep", "general"]),
  reason: z.string().max(200),
});

export async function route(llm: LLM, message: string, history: ChatMessage[], userId: string): Promise<z.infer<typeof RouteDecision>> {
  const options = Object.values(AGENTS)
    .map((a) => `- ${a.name}: ${a.description}`)
    .join("\n");
  const recent = history
    .slice(-4)
    .map((m) => `${m.role}: ${"content" in m ? m.content.slice(0, 300) : ""}`)
    .join("\n");
  try {
    return await llm.generateObject({
      model: "fast",
      userId,
      schema: RouteDecision,
      schemaName: "RouteDecision",
      temperature: 0,
      messages: [
        { role: "system", content: `Pick the one agent best suited to handle the user's latest message.\nAgents:\n${options}` },
        { role: "user", content: `Recent conversation:\n${recent || "(none)"}\n\nLatest message: ${message}` },
      ],
    });
  } catch {
    return { agent: "tracker", reason: "router unavailable, defaulting to tracker" };
  }
}

export interface RunOptions {
  llm: LLM;
  tools: ToolBox;
  userId: string;
  history: ChatMessage[];
  message: string;
  now: Date;
  timezone: string;
  maxSteps: number;
  signal?: AbortSignal;
}

export async function* runChat(opts: RunOptions): AsyncGenerator<AgentEvent> {
  const decision = await route(opts.llm, opts.message, opts.history, opts.userId);
  const agent = AGENTS[decision.agent];
  yield { type: "agent", name: agent.name, reason: decision.reason };

  const allowed = new Set(agent.tools);
  const specs = opts.tools.specs.filter((t) => allowed.has(t.name));
  const localTime = opts.now.toLocaleString("en-IN", { timeZone: opts.timezone, dateStyle: "full", timeStyle: "short" });
  const messages: ChatMessage[] = [
    { role: "system", content: `${agent.prompt}\n\nCurrent time: ${opts.now.toISOString()} (${localTime}, time zone ${opts.timezone}).` },
    ...opts.history,
    { role: "user", content: opts.message },
  ];

  let finalText = "";
  for (let step = 1; step <= opts.maxSteps; step++) {
    let text = "";
    let toolCalls: ToolCall[] = [];
    for await (const chunk of opts.llm.stream({ model: agent.model, messages, tools: specs, userId: opts.userId, signal: opts.signal })) {
      if (chunk.type === "text") {
        text += chunk.text;
        yield { type: "text", text: chunk.text };
      } else {
        toolCalls = chunk.result.toolCalls;
      }
    }
    if (!toolCalls.length) {
      finalText = text;
      yield { type: "done", text, steps: step };
      return;
    }
    messages.push({ role: "assistant", content: text, toolCalls });
    for (const call of toolCalls) {
      yield { type: "tool_call", id: call.id, name: call.name, args: call.arguments };
      let result: { ok: boolean; text: string };
      if (!allowed.has(call.name)) {
        result = { ok: false, text: `Tool ${call.name} is not available to this agent.` };
      } else {
        try {
          result = await opts.tools.call(call.name, call.arguments);
        } catch (err) {
          result = { ok: false, text: `Tool failed: ${(err as Error).message}` };
        }
      }
      yield { type: "tool_result", id: call.id, name: call.name, ok: result.ok, preview: result.text.slice(0, 300) };
      // Long tool results are trimmed so one big payload cannot blow the context window.
      messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: result.text.slice(0, 12_000) });
    }
  }
  finalText = "I could not finish that in the allowed number of steps. Could you narrow it down?";
  yield { type: "text", text: finalText };
  yield { type: "done", text: finalText, steps: opts.maxSteps };
}
