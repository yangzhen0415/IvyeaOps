"""Exercise actual cookie checks with isolated local accounts and no cloud calls."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core import audit, hub_settings, security
from app.core.config import settings
from app.main import app
from app.services import users_service

ROUTES = {
    "console": "/api/personal-ops/console",
    "dashboard": "/api/home/watch",
    "store": "/api/store/profit",
    "bi": "/api/bi/status",
    "automation": "/api/personal-ops/automation",
    "inbox": "/api/inbox",
}
PRIVATE = "do-not-log-this-value"


def client(uid=None):
    c = TestClient(app, headers={"Origin": "http://localhost:5174"})
    if uid is not None:
        role = "admin" if uid == security.ADMIN_ID else "user"
        c.cookies.set(settings.session_cookie_name, security.issue_session(uid, role))
    return c


@pytest.fixture
def accounts(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(users_service, "_DB", tmp_path / "users.sqlite3")
    users_service.init_db()
    audit.init_db()
    people = []
    for name in ["one", "two"]:
        uid = users_service.create_user(name + "@example.com", PRIVATE)["id"]
        users_service.set_status(uid, "active")
        people.append((uid, client(uid)))
    return client(security.ADMIN_ID), *people


def grant(admin, uid, *keys):
    response = admin.post(f"/api/auth/admin/users/{uid}/permissions", json={"permissions": keys})
    assert response.status_code == 200, response.text
    return response.json()["permissions"]


def test_six_grants_are_independent_and_revocable(accounts):
    admin, (uid, first), (_, second) = accounts
    path = f"/api/auth/admin/users/{uid}/permissions"
    assert first.post(path, json={"permissions": list(ROUTES)}).status_code == 403
    assert first.get("/api/audit?fmt=csv").status_code == 403
    for key, route in ROUTES.items():
        assert grant(admin, uid, key, "agents", "audit", "users") == [key]
        assert first.get("/api/auth/me").json()["permissions"] == [key]
        for other, url in ROUTES.items():
            r = first.get(url)
            if other == key:
                assert r.status_code in ((200, 400) if key == "store" else (200,)), (url, r.text)
            else:
                assert r.status_code == 403, (url, r.text)
        assert second.get(route).status_code == 403
    assert grant(admin, uid, *ROUTES) == list(ROUTES)
    for path in ["/api/automation/overview", "/api/audit", "/api/auth/admin/users"]:
        assert first.get(path).status_code == 403
    assert grant(admin, uid, "mail") == ["mail"]
    for path in ROUTES.values():
        assert first.get(path).status_code == 403
    assert first.get("/api/mail/messages").status_code == 200
    events = admin.get("/api/audit?module=users").json()["rows"]
    assert events[0]["changes"] == {"added": ["mail"], "removed": sorted(ROUTES)}
    assert events[0]["target"] == str(uid)
    assert events[0]["target_name"] == "one@example.com"
    assert admin.get("/api/audit?module=users&actor=one%40example.com").json()["total"] == len(events)
    assert not admin.get("/api/audit?module=users&actor=two%40example.com").json()["total"]
    assert events[-1]["changes"]["added"] == ["console"]


def test_personal_credentials_workspaces_and_history(accounts, monkeypatch):
    admin, (uid, first), (uid2, second) = accounts
    cfg = {"lingxing_openapi_appid": "app-test-1", "lingxing_openapi_secret": PRIVATE,
           "mail_address": "private@qq.com", "mail_password": PRIVATE,
           "assistant_api_key": PRIVATE, "assistant_provider": "openai", "assistant_model": "local-test"}
    assert first.patch("/api/connections", json={"settings": cfg}).status_code == 422
    grant(admin, uid, *ROUTES)
    grant(admin, uid2, *ROUTES)
    r = first.patch("/api/connections", json={"settings": cfg})
    assert r.status_code == 200, r.text
    assert PRIVATE not in r.text
    assert first.get("/api/connections").json()["configured"]["mail_password"]
    assert not second.get("/api/connections").json()["configured"]["mail_password"]
    assert cfg["mail_address"] not in second.get("/api/connections").text
    assert first.post(ROUTES["dashboard"], json={"asin": "B00EXAMPLE"}).status_code == 200
    assert len(first.get(ROUTES["dashboard"]).json()) == 1
    assert second.get(ROUTES["dashboard"]).json() == []
    assert first.get(ROUTES["dashboard"]+"?data_source=custom").status_code == 403
    post = first.post(ROUTES["automation"], json={"at": "14:35", "prompt": PRIVATE})
    assert post.status_code == 200
    assert second.get(ROUTES["automation"]).json()["items"] == []
    assert second.delete(ROUTES["automation"] + "/" + str(post.json()["id"])).status_code == 404
    assert len(first.get(ROUTES["automation"]).json()["items"]) == 1
    assert second.post(ROUTES["console"], json={"prompt": PRIVATE}).status_code == 400
    async def fake_model(prompt):
        yield "test result"
    monkeypatch.setattr("app.services.ai_synthesis_service.stream_assistant_prompt", fake_model)
    assert first.post(ROUTES["console"], json={"prompt": PRIVATE}).status_code == 200
    assert second.get(ROUTES["console"]).json()["runs"] == []
    assert first.get(ROUTES["console"]).json()["runs"][0]["prompt"] == PRIVATE
    from app.services import mail_service, lingxing_service
    from app.services.bi import warehouse
    paths = set()
    for ident in (uid, uid2, security.ADMIN_ID):
        token = security.current_user.set({"id": ident, "role": "admin" if ident == security.ADMIN_ID else "user"})
        try:
            paths.update([mail_service._db_path(), lingxing_service._db_path(), warehouse.db_path(), hub_settings._path()])
            if ident == uid:
                assert PRIVATE not in hub_settings._path().read_text(encoding="utf-8")
        finally:
            security.current_user.reset(token)
    assert len(paths) == 12
    grant(admin, uid)
    assert "mail_address" not in first.get("/api/connections").json()["settings"]
    assert first.get(ROUTES["automation"]).status_code == 403
    for fmt in ("json", "csv"):
        response = admin.get("/api/audit?fmt="+fmt)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert PRIVATE not in response.text
        assert "private@qq.com" not in response.text


def test_login_and_denial_log(accounts):
    admin, (_, first), _ = accounts
    c = client()
    for password, expected in [("wrong-secret", 401), (PRIVATE, 200)]:
        r = c.post("/api/auth/login", json={"username": "one@example.com", "password": password})
        assert r.status_code == expected, r.text
    assert c.post("/api/auth/logout").status_code == 200
    assert first.get("/api/audit").status_code == 403
    page = admin.get("/api/audit")
    assert PRIVATE not in page.text and "wrong-secret" not in page.text
    events = page.json()["rows"]
    assert any(e["module"] == "auth" and e["action"] == "login" and e["outcome"] == "ok" for e in events)
    assert any(e["module"] == "auth" and e["action"] == "login" and e["outcome"] != "ok" for e in events)
    assert any(e["target"] == "GET /api/audit" and e["outcome"] == "denied" for e in events)


@pytest.mark.asyncio
async def test_automation_checks_owner_before_scheduled_run(accounts, monkeypatch):
    from datetime import datetime
    from app.routers import personal_ops as ops
    admin, (uid, first), (uid2, second) = accounts
    calls = []

    async def fake_model(prompt):
        calls.append((security.current_user.get()["id"], hub_settings.get("assistant_model")))
        yield "done"

    async def tick(day):
        await ops._tick(datetime(2026, 12, day, 9, 5, tzinfo=ops.CST))
        while ops._background:
            await ops.asyncio.gather(*list(ops._background.values()))

    monkeypatch.setattr("app.services.ai_synthesis_service.stream_assistant_prompt", fake_model)
    for ident, client_ in ((uid, first), (uid2, second)):
        grant(admin, ident, "automation")
        assert client_.patch("/api/connections", json={"settings": {
            "assistant_provider": "openai", "assistant_api_key": PRIVATE, "assistant_model": f"model-{ident}"
        }}).status_code == 200
        assert client_.post(ROUTES["automation"], json={"prompt": PRIVATE, "at": "09:05"}).status_code == 200
    grant(admin, uid2)
    await tick(10)
    await tick(10)
    assert calls == [(uid, f"model-{uid}")]
    grant(admin, uid2, "automation")
    users_service.set_status(uid, "suspended")
    await tick(11)
    assert calls[-1] == (uid2, f"model-{uid2}") and len(calls) == 2
    assert second.get(ROUTES["automation"]).json()["runs"][0]["result"] == "done"
    assert PRIVATE not in admin.get("/api/audit").text
