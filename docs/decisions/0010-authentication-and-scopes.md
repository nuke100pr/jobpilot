# Authentication, scopes and roles

Three kinds of callers: people (web app, extension), tools acting for a person (Claude, Cursor, scripts) and services (worker, agents).

## Decision
One `Principal` shape, three credentials:
- **Session JWT** (HS256, 7 days) after Google sign-in (OpenID Connect; the ID token is verified against Google's published keys). Carries every scope.
- **Personal access tokens** (`jp_pat_...`) created in Settings with chosen scopes: `applications:read`, `applications:write`, `resume:write`, `workspace:mentor`. Only a SHA-256 hash is stored and the token is shown once. Tokens cannot create tokens.
- **Service token** plus `X-Acting-User` for internal calls. Without an acting user it reaches only `/internal/*`.

Routes declare what they need (`requireScope("applications:write")`); they never inspect credentials.

**Workspace roles** (owner, mentor, member) are checked per workspace: a mentor can read members' boards but not edit them, and only owners manage members.

Gmail refresh tokens are encrypted with AES-256-GCM before storage, so a database leak alone does not expose mailboxes.

## Trade-offs
- Session JWTs cannot be revoked one by one before expiry; personal tokens can. A session denylist is the next step if needed.
- The MCP endpoint takes bearer tokens instead of running a full OAuth 2.1 authorization server. MCP clients support fixed authorization headers; the OAuth flow is on the roadmap.
