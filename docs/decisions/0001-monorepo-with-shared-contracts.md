# Monorepo with shared contracts

JobPilot has six deployable parts (API, MCP server, agent server, worker, web app, extension) that exchange the same shapes: a saved job, an application status, a classified email.

## Options
1. **Separate repositories per service.** Independent releases, but every shape is duplicated and drifts.
2. **One repository, shared `contracts` package (chosen).** Zod schemas for every request, response and tool input live in `packages/contracts`; each service imports them.
3. **OpenAPI spec with generated clients.** Strong for public APIs, heavy for a project of this size.

## Decision
pnpm workspace with `apps/*` and `packages/*`. Contracts are zod schemas, so the same object both validates input at runtime and provides TypeScript types.

## Trade-offs
- A change to a contract shows every broken caller at typecheck time.
- The Python MCP server cannot import zod; it mirrors only the shapes it needs and relies on the API to validate.
- One CI run tests everything, which is slower than per-service pipelines but catches cross-service breakage.
