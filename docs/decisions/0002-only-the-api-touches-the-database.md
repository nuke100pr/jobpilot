# Only the Backend API touches the database

Five processes need data. If each connected to Postgres, each would re-implement ownership checks ("is this application yours?"), scopes, status rules and event logging.

## Options
1. **Every service queries Postgres directly.** Fewer network hops; rules duplicated in four places.
2. **The API is the only door (chosen).** Workers and agents call the API over HTTP with a service token and an acting user.

## Decision
Only `apps/api` imports `@jobpilot/db`. Status changes, signals and events go through `services/applications.ts`, so a change from the board, chat, MCP or the email pipeline follows the same rules and leaves the same audit trail.

## Trade-offs
- An extra HTTP hop for background work (single-digit milliseconds on the same network).
- Internal endpoints (`/internal/*`) need service authentication and must not be reachable with user tokens: enforced by `requireService`.
- Schema changes touch one service, not five.
