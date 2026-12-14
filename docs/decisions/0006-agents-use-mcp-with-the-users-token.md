# Agents reach data through MCP, with the user's own token

## Options
1. **Agents query the database.** Fast; agents could read any user's data.
2. **Agents call the API with a service token.** Simple; an agent bug could act beyond what the user can do.
3. **Agents call MCP tools with the user's own token (chosen).** The MCP server forwards that token to the API.

## Decision
The agent server connects to the MCP server for each chat, with the caller's credential. The same tools serve Claude, Cursor and JobPilot's own agents.

## Why
- An agent can never do more than the user's token allows: a read-only token makes a read-only agent.
- One toolset to maintain and test, used by internal and external clients alike.
- Each specialist agent receives only the subset of tools it needs, which cuts wrong tool calls and prompt size.

## Trade-offs
- Two extra hops per tool call (agents → MCP → API). Acceptable, since model latency dominates.
- The MCP server becomes a required service for chat.
