/**
 * The agent server reaches JobPilot's data only through the MCP server, with
 * the user's own credential. So an agent can never do more than the user's
 * token allows, and Claude Desktop and our own agents use the same tools.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolSpec } from "@jobpilot/llm";

export interface ToolBox {
  specs: ToolSpec[];
  call(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }>;
  close(): Promise<void>;
}

export async function connectTools(mcpUrl: string, token: string): Promise<ToolBox> {
  const client = new Client({ name: "jobpilot-agents", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return {
    specs: tools.map((t) => ({ name: t.name, description: t.description ?? "", parameters: t.inputSchema as Record<string, unknown> })),
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      const content = (result.content as Array<{ type: string; text?: string }> | undefined) ?? [];
      const text = content.map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`)).join("\n");
      return { ok: !result.isError, text };
    },
    close: () => client.close(),
  };
}
