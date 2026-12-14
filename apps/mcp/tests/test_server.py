import json

import httpx
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

from jobpilot_mcp import server


def api_stub(seen: list[httpx.Request]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/applications":
            return httpx.Response(200, json={"items": [{"id": "a1", "company": "Razorpay", "title": "SDE", "status": "applied", "jdText": "long..."}]})
        if request.url.path == "/applications/a1/status":
            return httpx.Response(200, json={"changed": True, "status": "interview", "eventId": 7})
        if request.url.path == "/review/e1":
            return httpx.Response(403, json={"error": "missing scope: applications:write"})
        return httpx.Response(404, json={"error": "not found"})

    return httpx.MockTransport(handler)


@pytest.fixture
def seen(monkeypatch):
    requests: list[httpx.Request] = []
    monkeypatch.setenv("JOBPILOT_TOKEN", "jp_pat_test")
    server.set_transport(api_stub(requests))
    yield requests
    server.set_transport(None)


def payload(result):
    return json.loads(result.content[0].text)


async def test_lists_tools():
    async with Client(server.mcp) as client:
        names = {t.name for t in await client.list_tools()}
    assert {"find_applications", "update_status", "list_pending", "resolve_email_review", "undo_change"} <= names


async def test_find_forwards_token_and_trims_fields(seen):
    async with Client(server.mcp) as client:
        result = await client.call_tool("find_applications", {"query": "razorpay sde"})
    assert payload(result) == [{"id": "a1", "company": "Razorpay", "title": "SDE", "status": "applied"}]
    assert seen[0].headers["authorization"] == "Bearer jp_pat_test"
    assert seen[0].url.params["q"] == "razorpay sde"


async def test_update_status_sends_body(seen):
    async with Client(server.mcp) as client:
        result = await client.call_tool("update_status", {"application_id": "a1", "status": "interview", "at": "2026-12-18T15:00:00+05:30"})
    assert payload(result)["eventId"] == 7
    assert json.loads(seen[0].content) == {"status": "interview", "at": "2026-12-18T15:00:00+05:30"}


async def test_scope_errors_surface_as_tool_errors(seen):
    async with Client(server.mcp) as client:
        with pytest.raises(ToolError, match="Not allowed"):
            await client.call_tool("resolve_email_review", {"email_id": "e1", "application_ids": ["a1"]})


async def test_requires_a_credential(monkeypatch):
    monkeypatch.delenv("JOBPILOT_TOKEN", raising=False)
    async with Client(server.mcp) as client:
        with pytest.raises(ToolError, match="Not signed in"):
            await client.call_tool("list_pending", {})
