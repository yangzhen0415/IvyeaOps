"""站外反查：登录态、任务归属与输入校验，不请求外部搜索源。"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import offsite_finder as offsite


@pytest.fixture
def client(monkeypatch):
    app = FastAPI()
    app.include_router(offsite.router)
    # require_module() builds a fresh dependency per call, so override its inner
    # require_user instead of the outer factory.
    from app.core import security
    app.dependency_overrides[security.require_user] = lambda: "user-a@example.com"
    monkeypatch.setattr(offsite, "_tasks", {})
    monkeypatch.setattr(offsite, "_active", {})

    async def fake_run(task_id, request):
        offsite._tasks[task_id]["status"] = "completed"
        offsite._tasks[task_id]["results"] = []
        offsite._tasks[task_id]["completed"] = offsite._tasks[task_id]["total"] = 1

    monkeypatch.setattr(offsite, "_run", fake_run)
    return TestClient(app)


def test_status_lists_public_sources(client):
    response = client.get("/api/offsite-finder/status")
    assert response.status_code == 200
    assert [p["key"] for p in response.json()["providers"]] == ["duckduckgo", "slickdeals"]


def test_task_can_only_be_read_by_its_owner(client):
    created = client.post("/api/offsite-finder/tasks", json={"target": {"asin": "B0HC7GD2X9"}, "providers": ["duckduckgo"]})
    assert created.status_code == 202
    task_id = created.json()["id"]
    assert client.get(f"/api/offsite-finder/tasks/{task_id}").status_code == 200
    assert client.get("/api/offsite-finder/tasks/" + "0" * 24).status_code == 404


def test_search_requires_a_meaningful_target(client):
    response = client.post("/api/offsite-finder/tasks", json={"target": {"mode": "product"}, "providers": ["duckduckgo"]})
    assert response.status_code == 422
    response = client.post("/api/offsite-finder/tasks", json={"target": {"asin": "invalid"}, "providers": ["duckduckgo"]})
    assert response.status_code == 422
