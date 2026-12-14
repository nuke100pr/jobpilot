"""
JobPilot MCP server.

Exposes JobPilot actions as MCP tools so any MCP client (Claude, Cursor,
JobPilot's own agent server) can read and update a user's job search.

Every tool is a thin wrapper over one Backend API endpoint. The caller's
credential is forwarded as-is, so the API alone decides who may do what
(scopes, ownership). This server stores nothing and checks nothing twice.

Credentials:
  - HTTP transport: the client's `Authorization: Bearer <token>` header
    (a JobPilot personal access token, or a session token from the agent server).
  - stdio transport (local use): the JOBPILOT_TOKEN environment variable.
"""

from __future__ import annotations

import os
from typing import Annotated, Any, Literal

import httpx
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.server.dependencies import get_http_headers
from pydantic import Field
from starlette.requests import Request
from starlette.responses import JSONResponse

API_URL = os.environ.get("JOBPILOT_API_URL", "http://localhost:4000").rstrip("/")

Status = Literal["saved", "applied", "assessment", "interview", "offer", "rejected", "ghosted", "withdrawn"]

mcp = FastMCP(
    name="JobPilot",
    instructions=(
        "Tools for the user's job search in JobPilot: saved jobs, applications and their status, "
        "recruiter emails waiting for review, reminders and insights. Find an application with "
        "find_applications before changing it. If more than one application matches, ask the user "
        "which one they mean instead of guessing."
    ),
)

# Tests swap this for an httpx.MockTransport.
_transport: httpx.AsyncBaseTransport | None = None


def set_transport(transport: httpx.AsyncBaseTransport | None) -> None:
    global _transport
    _transport = transport


def _credential() -> str:
    auth = get_http_headers(include={"authorization"}).get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    token = os.environ.get("JOBPILOT_TOKEN", "")
    if token:
        return token
    raise ToolError("Not signed in: send 'Authorization: Bearer <JobPilot token>' (create one in JobPilot > Settings > Tokens).")


async def _api(method: str, path: str, *, json: Any = None, params: dict[str, Any] | None = None) -> Any:
    headers = {"authorization": f"Bearer {_credential()}"}
    async with httpx.AsyncClient(base_url=API_URL, timeout=20, transport=_transport) as client:
        try:
            res = await client.request(method, path, json=json, params={k: v for k, v in (params or {}).items() if v is not None}, headers=headers)
        except httpx.HTTPError as exc:
            raise ToolError(f"JobPilot API is unreachable: {exc}") from exc
    if res.status_code >= 400:
        try:
            message = res.json().get("error", res.text)
        except ValueError:
            message = res.text
        if res.status_code == 403:
            raise ToolError(f"Not allowed: {message}. The token may lack the scope this tool needs.")
        raise ToolError(f"JobPilot API error {res.status_code}: {message}")
    return res.json()


def _brief(app: dict[str, Any]) -> dict[str, Any]:
    keys = ("id", "company", "title", "status", "appliedAt", "nextAction", "nextActionAt", "location", "url")
    return {k: app.get(k) for k in keys if k in app}


# ---------------- read tools (scope: applications:read) ----------------


@mcp.tool(annotations={"readOnlyHint": True})
async def find_applications(
    query: Annotated[str | None, Field(description="Words to match in company or role, e.g. 'razorpay sde'")] = None,
    status: Annotated[Status | None, Field(description="Only applications in this status")] = None,
    limit: Annotated[int, Field(ge=1, le=100)] = 20,
) -> list[dict[str, Any]]:
    """Search the user's applications by company/role words and/or status. Returns id, company, title, status and next action."""
    data = await _api("GET", "/applications", params={"q": query, "status": status, "limit": limit})
    return [_brief(a) for a in data["items"]]


@mcp.tool(annotations={"readOnlyHint": True})
async def get_application(application_id: str) -> dict[str, Any]:
    """Full details of one application: the job, timeline of events, linked emails and contacts."""
    return await _api("GET", f"/applications/{application_id}")


@mcp.tool(annotations={"readOnlyHint": True})
async def list_pending(days: Annotated[int, Field(ge=1, le=60)] = 7) -> dict[str, Any]:
    """What needs attention in the next N days: follow-ups due, interviews and assessments, reminders, and how many emails wait for review."""
    return await _api("GET", "/pending", params={"days": days})


@mcp.tool(annotations={"readOnlyHint": True})
async def list_emails_to_review() -> list[dict[str, Any]]:
    """Recruiting emails JobPilot could not confidently link to one application, with the candidate applications and why."""
    data = await _api("GET", "/review")
    return data["items"]


@mcp.tool(annotations={"readOnlyHint": True})
async def get_insights() -> dict[str, Any]:
    """Pipeline analytics: counts by status, response rate by source, applications per week, average days to first reply."""
    return await _api("GET", "/insights")


@mcp.tool(annotations={"readOnlyHint": True})
async def check_saved(url: str) -> dict[str, Any]:
    """Whether a job posting URL is already saved, and its application status if so."""
    return await _api("GET", "/jobs/lookup", params={"url": url})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_profile() -> dict[str, Any]:
    """The user's master resume (structured), target roles and locations."""
    return await _api("GET", "/profile")


# ---------------- write tools (scope: applications:write) ----------------


@mcp.tool
async def save_job(
    url: str,
    company: str | None = None,
    title: str | None = None,
    page_text: Annotated[str, Field(description="Job description text, if available")] = "",
) -> dict[str, Any]:
    """Save a job posting. Saving the same posting twice returns the existing application."""
    return await _api("POST", "/jobs", json={"url": url, "company": company, "title": title, "pageText": page_text})


@mcp.tool
async def update_status(
    application_id: str,
    status: Status,
    at: Annotated[str | None, Field(description="ISO 8601 datetime with offset, e.g. the interview slot")] = None,
    note: str | None = None,
) -> dict[str, Any]:
    """Move an application to a new status. Returns eventId, which undo_change accepts."""
    body: dict[str, Any] = {"status": status}
    if at:
        body["at"] = at
    if note:
        body["note"] = note
    return await _api("POST", f"/applications/{application_id}/status", json=body)


@mcp.tool
async def add_note(application_id: str, text: str) -> dict[str, Any]:
    """Add a note to an application's timeline (e.g. 'Round 1 was DSA, two mediums')."""
    return await _api("POST", f"/applications/{application_id}/notes", json={"text": text})


@mcp.tool
async def set_reminder(application_id: str, at: Annotated[str, Field(description="ISO 8601 datetime with offset")], text: str) -> dict[str, Any]:
    """Remind the user about an application at a given time."""
    return await _api("POST", f"/applications/{application_id}/reminders", json={"at": at, "text": text})


@mcp.tool
async def add_contact(application_id: str, name: str, email: str | None = None, role: str | None = None) -> dict[str, Any]:
    """Record a recruiter or referrer for an application. Their emails will then match this application."""
    body: dict[str, Any] = {"name": name}
    if email:
        body["email"] = email
    if role:
        body["role"] = role
    return await _api("POST", f"/applications/{application_id}/contacts", json=body)


@mcp.tool
async def resolve_email_review(email_id: str, application_ids: list[str]) -> dict[str, Any]:
    """Answer which application(s) a reviewed email is about. An empty list means it is about none."""
    return await _api("POST", f"/review/{email_id}", json={"applicationIds": application_ids})


@mcp.tool
async def save_resume_version(
    application_id: str,
    resume: Annotated[dict[str, Any], Field(description="TailoredResume: matchScore, strengths, gaps, sections[{heading, bullets[{sourceId, text}]}]")],
) -> dict[str, Any]:
    """Store a tailored resume for an application (scope: resume:write)."""
    return await _api("POST", f"/applications/{application_id}/resume-versions", json=resume)


@mcp.tool
async def undo_change(event_id: int) -> dict[str, Any]:
    """Undo a status change by its event id (from update_status or the timeline)."""
    return await _api("POST", f"/events/{event_id}/undo")


# ---------------- health ----------------


@mcp.custom_route("/health", methods=["GET"])
async def health(_: Request) -> JSONResponse:
    return JSONResponse({"ok": True, "service": "mcp"})


def main() -> None:
    transport = os.environ.get("MCP_TRANSPORT", "http")
    if transport == "stdio":
        mcp.run(transport="stdio")
    else:
        mcp.run(transport="http", host=os.environ.get("HOST", "0.0.0.0"), port=int(os.environ.get("PORT", "4200")), path="/mcp")


if __name__ == "__main__":
    main()
