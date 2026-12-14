/**
 * Workspaces (e.g. a placement cell) with roles:
 *   owner  - manage members and roles
 *   mentor - read members' pipelines, no edits
 *   member - their own data only (shared with the workspace's mentors)
 */
import { AddMemberInput, CreateWorkspaceInput, type WorkspaceRole } from "@jobpilot/contracts";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { principal, requireScope } from "../auth";
import { body, notFound, uuidParam } from "../http";
import type { AppEnv } from "../types";

export const workspaces = new Hono<AppEnv>();

async function roleIn(c: { var: AppEnv["Variables"] }, workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
  const [m] = await c.var.sql<{ role: WorkspaceRole }[]>`SELECT role FROM memberships WHERE workspace_id = ${workspaceId} AND user_id = ${userId}`;
  return m?.role ?? null;
}

workspaces.post("/workspaces", async (c) => {
  const { userId } = principal(c);
  const { name } = await body(c, CreateWorkspaceInput);
  const ws = await c.var.sql.begin(async (tx) => {
    const [w] = await tx<{ id: string }[]>`INSERT INTO workspaces (name, created_by) VALUES (${name}, ${userId}) RETURNING id, name`;
    await tx`INSERT INTO memberships (workspace_id, user_id, role) VALUES (${w!.id}, ${userId}, 'owner')`;
    return w;
  });
  return c.json(ws, 201);
});

workspaces.get("/workspaces", async (c) => {
  const { userId } = principal(c);
  const rows = await c.var.sql`
    SELECT w.id, w.name, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.user_id = ${userId} ORDER BY w.created_at`;
  return c.json({ items: rows });
});

workspaces.post("/workspaces/:id/members", async (c) => {
  const { userId } = principal(c);
  const id = uuidParam(c, "id");
  if ((await roleIn(c, id, userId)) !== "owner") throw new HTTPException(403, { message: "only owners can manage members" });
  const input = await body(c, AddMemberInput);
  const [member] = await c.var.sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${input.email.toLowerCase()}`;
  if (!member) throw notFound("no JobPilot user with that email");
  await c.var.sql`
    INSERT INTO memberships (workspace_id, user_id, role) VALUES (${id}, ${member.id}, ${input.role})
    ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`;
  return c.json({ added: true });
});

workspaces.get("/workspaces/:id/members", async (c) => {
  const { userId } = principal(c);
  const id = uuidParam(c, "id");
  if (!(await roleIn(c, id, userId))) throw notFound();
  const rows = await c.var.sql`
    SELECT u.id, u.email, u.name, m.role,
           (SELECT count(*)::int FROM applications a WHERE a.user_id = u.id AND a.applied_at IS NOT NULL) AS applied,
           (SELECT count(*)::int FROM applications a WHERE a.user_id = u.id AND a.status IN ('interview', 'offer')) AS interviews
    FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${id} ORDER BY m.role, u.name`;
  return c.json({ items: rows });
});

/** A mentor or owner reads a member's board (read-only). */
workspaces.get("/workspaces/:id/members/:userId/applications", requireScope("workspace:mentor"), async (c) => {
  const { userId } = principal(c);
  const id = uuidParam(c, "id");
  const memberId = uuidParam(c, "userId");
  const myRole = await roleIn(c, id, userId);
  if (myRole !== "mentor" && myRole !== "owner") throw new HTTPException(403, { message: "mentors and owners only" });
  if (!(await roleIn(c, id, memberId))) throw notFound();
  const rows = await c.var.sql`
    SELECT a.id, a.status, a.applied_at, a.status_changed_at, j.company, j.title
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.user_id = ${memberId} ORDER BY a.status_changed_at DESC LIMIT 200`;
  return c.json({ items: rows });
});
