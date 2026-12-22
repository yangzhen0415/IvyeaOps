"""Offline task extension contract and account boundary tests."""
import asyncio
import json

import httpx
import pytest

from app.core.errors import ServiceError
from app.core.security import current_user
from app.services import console_extensions as ext


ADMIN = {"role": "admin", "id": "admin"}
USER = {"role": "user", "id": 7, "permissions": ["console"]}
SKILLS = {"role": "user", "id": 8, "permissions": ["skill-hub"]}


@pytest.fixture
def wire(monkeypatch):
    def get_setting(name):
        uid = current_user.get()["id"]
        return "" if uid == 8 else f"private-{uid}-{name}"

    calls = []

    def reply(request):
        calls.append(request)
        if request.url.host == "html.duckduckgo.com":
            return httpx.Response(200, text=(
                '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2F">Kitchen<b> market</b></a>'
                '<a class="result__snippet">demand <b>grows</b></a>'
            ))
        if request.url.host == "saas.eric-bot.com":
            return httpx.Response(200, json={"success": True, "data": [{"title": "patent A"}]})
        body = json.loads(request.content)
        if body["method"] == "initialize":
            return httpx.Response(200, json={"result": {"protocolVersion": "2024-11-05"}},
                                  headers={"mcp-session-id": "test-session"})
        if body["method"] == "notifications/initialized":
            return httpx.Response(202)
        assert request.headers["mcp-session-id"] == "test-session"
        assert body["method"] == "tools/call"
        return httpx.Response(200, text='data: {"result":{"content":[{"type":"text","text":"{\\"sales\\":42}"}]}}\n\n')

    client = httpx.AsyncClient
    monkeypatch.setattr(ext.hub_settings, "get", get_setting)
    monkeypatch.setattr(ext.httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(reply), **kw))
    return calls


def test_status_is_private_and_local(wire):
    initial = current_user.get()
    rows = asyncio.run(ext.list_extensions(SKILLS))
    assert [row["id"] for row in rows if row["configured"]] == ["web"]
    assert next(row for row in rows if row["id"] == "patent")["locked"]
    admin = asyncio.run(ext.list_extensions(ADMIN))
    assert len(admin) == 5 and all(row["configured"] for row in admin)
    assert "private-" not in repr(admin)
    assert current_user.get() is initial
    assert not wire


@pytest.mark.parametrize("user,selected,prompt,status", [
    (SKILLS, ["web"], "「help」", 403),
    (USER, ["sorftime", "patent"], "「test」", 403),
    (USER, ["web", "anything"], "「test」", 422),
    (USER, ["web"], "unmarked personal notes", 422),
    (USER, ["web"], 'private data {"foo":"bar"}', 422),
    (USER, ["web"], "私密「user@example.org」", 422),
    (USER, ["web"], "「https://example.org」", 422),
    (ADMIN, ["patent"], "B012345678", 422),
    ({**SKILLS, "permissions": ["console"]}, ["web", "sif"], "「test」", 400),
])
def test_invalid_requests_rejected_before_any_call(wire, user, selected, prompt, status):
    with pytest.raises(ServiceError) as err:
        asyncio.run(ext.build_extension_context(user, selected, prompt))
    assert err.value.status_code == status
    assert not wire


def test_queries_use_selected_sources_and_owner_credentials_once(wire):
    token = current_user.set(ADMIN)
    try:
        result = asyncio.run(ext.build_extension_context(
            USER, ["sif", "sellersprite", "sorftime", "sif"], "私有资料 123，请看英国站「travel mug」的趋势"))
        assert current_user.get() == ADMIN
    finally:
        current_user.reset(token)
    assert result.count("42") == 3 and "private" not in result
    assert len(wire) == 9 and all("123" not in r.content.decode() for r in wire)
    tools = {req.url.host: req for req in wire if json.loads(req.content)["method"] == "tools/call"}
    sif = tools["mcp.sif.com"]
    assert sif.headers["Authorization"] == "Bearer private-7-sif_key"
    assert json.loads(sif.content)["params"] == {"name": "market_get_keyword_demand",
                                               "arguments": {"country": "UK", "keyword": "travel mug"}}
    sf = tools["mcp.sorftime.com"]
    assert sf.url.params["key"] == "private-7-sorftime_key"
    assert json.loads(sf.content)["params"]["arguments"]["keyword_support_site"] == "GB"
    ss = tools["mcp.sellersprite.com"]
    assert ss.headers["secret-key"] == "private-7-sellersprite_key"
    assert json.loads(ss.content)["params"]["name"] == "keyword_research_trends"


def test_explicit_web_and_patent_only(wire):
    assert asyncio.run(ext.build_extension_context(USER, [], "私有资料")) == ""
    assert not wire
    output = asyncio.run(ext.build_extension_context(ADMIN, ["web", "patent"], "私有资料，产品名：tea cup。"))
    assert "https://example.org/" in output and "demand grows" in output and "patent A" in output
    assert len(wire) == 2
    page = next(r for r in wire if r.method == "GET")
    assert page.url.params["q"] == "tea cup" and "authorization" not in page.headers
    lookup = next(r for r in wire if r.method == "POST")
    assert lookup.headers["Token"] == "private-admin-ruiguan_token"
    assert json.loads(lookup.content)["product_title"] == "tea cup"


def test_asin_and_auth_failures_do_not_leak(wire, monkeypatch):
    asyncio.run(ext.build_extension_context(USER, ["sellersprite"], "查日本站 ASIN: b012345678 的价格"))
    assert json.loads(wire[-1].content)["params"] == {
        "name": "asin_detail", "arguments": {"marketplace": "JP", "asins": ["B012345678"]}}

    async def lookup(source, term, site, is_asin, key):
        if source == "sif":
            return {"note": key}
        raise ValueError("private token in endpoint")

    monkeypatch.setattr(ext, "_retrieve", lookup)
    result = asyncio.run(ext.build_extension_context(USER, ["sif", "sorftime"], "「travel mug」"))
    assert "private" not in result and "Sorftime MCP查询失败" in result
    with pytest.raises(ServiceError) as error:
        asyncio.run(ext.build_extension_context(USER, ["sorftime"], "「tea」"))
    assert error.value.status_code == 502 and "private" not in str(error.value)
