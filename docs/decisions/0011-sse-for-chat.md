# Server-sent events for chat streaming

## Options
1. **Polling.** Simple, laggy, wasteful.
2. **WebSockets.** Two-way; needs sticky sessions and its own reconnect logic.
3. **Server-sent events on a POST response (chosen).**

## Decision
`POST /chat` returns `text/event-stream` with typed events: `agent`, `text`, `tool_call`, `tool_result`, `done`, `error`.

## Why
Chat is request-then-stream: the client sends one message and the server streams one answer. SSE is plain HTTP, passes through proxies and load balancers without special configuration, and the browser reads it with `fetch` and a stream reader. Nothing needs to reach the client when it is not asking.

## Trade-offs
- No server-initiated messages outside a request. Reminders reach the user through Telegram or Slack instead.
