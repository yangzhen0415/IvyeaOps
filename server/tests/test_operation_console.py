"""Integration contract for the two console routes. No network or real accounts."""
from contextlib import ExitStack
from io import BytesIO
from time import monotonic, sleep
from types import SimpleNamespace
from zipfile import ZipFile

import pytest
from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from app.core import audit, config, hub_settings, security, skill_paths, users
from app.core.errors import ServiceError
from app.routers import ivyea_agent, personal_ops, skill
from app.services import ai_synthesis_service, console_extensions, operation_skills
from app.services import skill_repo, snapshot, studio_audit

CATALOG = "/api/skill/operations"
DESK = "/api/personal-ops/console"
EXT = "/api/personal-ops/extensions"
STREAM = "/api/ivyea-agent/chat/stream"
ACTIVE = "library/amazon/ppc-stop-loss"
HIDDEN = "library/awesome-design-skills/template"


@pytest.fixture
def desk(tmp_path, monkeypatch):
    bundled, admin = tmp_path / "bundled", tmp_path / "admin"
    for base, marker in ((bundled, "BUNDLED"), (admin, "ADMIN")):
        for name in [*operation_skills.BUILTINS, HIDDEN, "amazon/historical"]:
            path = base / name
            path.mkdir(parents=True)
            (path / "SKILL.md").write_text(f"{marker}-GUIDE {name}", encoding="utf-8")
    for settings in (config.settings, security.settings, skill_paths.settings):
        monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(skill_paths, "BUNDLED_SKILLS", bundled)
    monkeypatch.setattr(skill_repo, "SKILLS_ROOT", admin)
    monkeypatch.setattr(studio_audit, "AUDIT_LOG", tmp_path / "audit.log")
    monkeypatch.setattr(snapshot, "SNAPSHOTS_DIR", tmp_path / "snapshots")
    audit.init_db()
    grants = {1: ["console", "skill-hub"], 2: ["console", "skill-hub"], 3: ["console"], 4: ["skill-hub"], 5: []}

    def person(uid):
        return dict(id=uid, role="user", status="active", email=f"user{uid}@example.org", permissions=grants[uid])

    monkeypatch.setattr(users, "get_by_id", person)
    monkeypatch.setattr(personal_ops.users_service, "get_by_id", person)
    monkeypatch.setattr(hub_settings, "get", lambda k, default=None: {
        "assistant_api_key": "test-only", "assistant_provider": "openai",
        "assistant_model": "model-" + str(security.current_user.get()["id"]),
    }.get(k, default))
    calls, searches, streams = [], [], []

    async def run_model(prompt):
        calls.append((hub_settings.get("assistant_model"), prompt))
        yield f"answer-{len(calls)}"

    async def lookup(source, term, site, is_asin, key):
        searches.append((security.current_user.get()["id"], source, term, site))
        return {"activity": "MOCK-EVIDENCE"}

    def stream(payload):
        streams.append(payload)
        yield b'event: final\ndata: {"answer":"synthetic"}\n\n'

    monkeypatch.setattr(console_extensions, "_retrieve", lookup)
    monkeypatch.setattr(ai_synthesis_service, "stream_assistant_prompt", run_model)
    monkeypatch.setattr(ivyea_agent._bridge, "handles", lambda sid: False)
    monkeypatch.setattr(ivyea_agent, "_with_ops_bridge", lambda payload, request: payload)
    monkeypatch.setattr(ivyea_agent.svc, "chat_stream", stream)
    monkeypatch.setattr(ivyea_agent.svc, "ensure_available", lambda: {"available": True})
    app = FastAPI()
    app.include_router(skill.router, prefix="/api/skill", dependencies=[Depends(security.require_module("skill-hub"))])
    app.include_router(personal_ops.router, prefix="/api/personal-ops")
    app.include_router(ivyea_agent.router, prefix="/api/ivyea-agent",
                       dependencies=[Depends(security.require_module("agents"))])

    @app.exception_handler(ServiceError)
    async def service_error(request, exc):
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

    with ExitStack() as stack:
        def client(uid):
            c = stack.enter_context(TestClient(app))
            if uid is not None:
                role = "admin" if uid == "admin" else "user"
                c.cookies.set(security.settings.session_cookie_name, security.issue_session(uid, role))
            return c
        yield SimpleNamespace(client=client, calls=calls, searches=searches, streams=streams)


def _finish(c, payload):
    response = c.post(DESK, json=payload)
    assert response.status_code == 200, response.text
    ident = response.json()["id"]
    until = monotonic() + 5
    while monotonic() < until:
        run = next(row for row in c.get(DESK).json()["runs"] if row["id"] == ident)
        if run["status"] != "running":
            assert run["status"] == "ok", run
            return run
        sleep(.01)
    pytest.fail("local mock task did not finish")


def test_catalog_hides_unrelated_bundles_and_separates_personal_imports(desk):
    admin, one, two = [desk.client(uid) for uid in ("admin", 1, 2)]
    for c in (admin, one, two):
        rows = c.get(CATALOG).json()
        assert len(rows) == 29
        assert all(not item["personal"] and item["title"] and item["category"] for item in rows)
        assert {row["name"] for row in rows} == set(operation_skills.BUILTINS)
        assert c.post(DESK, json={"prompt": "test", "operation_skill": HIDDEN}).status_code == 404
    for c, name in ((one, "private-one"), (admin, "private-admin")):
        md = f"---\nname: {name}\ndescription: test\n---\nprivate guide {name}"
        response = c.post("/api/skill/import/local", files={"file": ("SKILL.md", md.encode())})
        assert response.status_code == 201, response.text
        assert [r["name"] for r in c.get(CATALOG).json() if r["personal"]] == [name]
        assert two.post(DESK, json={"prompt": "test", "operation_skill": name}).status_code == 404
    assert len(two.get(CATALOG).json()) == 29
    _finish(one, {"prompt": "analyse", "operation_skill": "private-one"})
    assert "private guide private-one" in desk.calls[-1][1]
    assert not desk.searches


def test_permission_boundaries(desk):
    anon, console, library, denied = [desk.client(uid) for uid in (None, 3, 4, 5)]
    for path in (CATALOG, DESK, EXT):
        assert anon.get(path).status_code == 401
        assert denied.get(path).status_code == 403
    assert console.get(CATALOG).status_code == 403
    assert library.get(CATALOG).status_code == 200
    assert console.get(EXT).status_code == library.get(EXT).status_code == 200
    assert console.post(DESK, json={"prompt": "test", "operation_skill": ACTIVE}).status_code == 403
    assert library.post(DESK, json={"prompt": "test"}).status_code == 403
    assert library.post(DESK + "/document", files={"file": ("data.txt", b"test")}).status_code == 403
    assert console.post(STREAM, json={"message": "test", "operation_skill": ACTIVE}).status_code == 403
    assert console.post(DESK, json={"prompt": "test", "extensions": ["sif"]}).status_code == 400
    assert not desk.searches and not desk.calls and not desk.streams


def test_personal_turn_uses_only_selected_skill_extension_and_own_history(desk):
    one, two = desk.client(1), desk.client(2)
    prompt = "分析英国站「garden hose」"
    row = _finish(one, {"prompt": prompt, "operation_skill": ACTIVE, "extensions": ["web"],
                        "goal": True, "documents": "私有附件「never-search-this」"})
    assert desk.searches == [(1, "web", "garden hose", "UK")]
    model, body = desk.calls[-1]
    assert model == "model-1"
    assert all(s in body for s in ("BUNDLED-GUIDE", "MOCK-EVIDENCE", "私有附件", "目标模式", prompt))
    assert "ADMIN-GUIDE" not in body
    assert "私有附件" not in row["prompt"] and "BUNDLED-GUIDE" not in row["prompt"]
    assert row["result"] == "answer-1"
    assert not two.get(DESK).json()["runs"]
    follow = {"prompt": "继续分析", "previous_id": row["id"]}
    assert two.post(DESK, json=follow).status_code == 404
    _finish(one, follow)
    assert "answer-1" in desk.calls[-1][1] and "继续分析" in desk.calls[-1][1]
    assert all(s not in desk.calls[-1][1] for s in ("BUNDLED-GUIDE", "MOCK-EVIDENCE", "私有附件", "目标模式"))
    _finish(two, {"prompt": "新任务"})
    assert desk.calls[-1] == ("model-2", "新任务")
    assert len(desk.searches) == 1


def test_admin_stream_injects_context_once_and_drops_local_fields(desk):
    admin = desk.client("admin")
    body = {"message": "分析美国站「travel mug」", "operation_skill": ACTIVE, "extensions": ["web"],
            "approval": "auto", "goal_mode": True, "plan_mode": False, "auto_skill": True,
            "system": "role prompt", "attachments": [{"text": "私有附件「confidential」"}]}
    response = admin.post(STREAM, json=body)
    assert response.status_code == 200 and "synthetic" in response.text, response.text
    assert desk.searches == [("admin", "web", "travel mug", "US")]
    payload = desk.streams[-1]
    assert payload["message"] == body["message"]
    assert all(s in payload["system"] for s in ("role prompt", "ADMIN-GUIDE", "MOCK-EVIDENCE"))
    assert not payload["use_tools"] and payload["plan_mode"] and payload.get("approval", "none") == "none"
    assert not {"extensions", "operation_skill", "goal_mode", "auto_skill"}.intersection(payload)
    assert admin.post(STREAM, json={"message": "ordinary", "approval": "auto", "plan_mode": False}).status_code == 200
    assert desk.streams[-1]["approval"] == "auto" and "system" not in desk.streams[-1]
    assert admin.post(STREAM, json={"message": "no", "operation_skill": HIDDEN}).status_code == 404
    assert len(desk.searches) == 1 and len(desk.streams) == 2


def test_console_document_formats_and_limits(desk):
    c = desk.client(1)

    def upload(name, body):
        return c.post(DESK + "/document", files={"file": (name, body)})

    assert upload("sample.csv", "列一,列二".encode("gb18030")).json()["text"] == "列一,列二"
    assert upload("test.md", b"x"*13000).json() == {"text": "x"*12000, "chars": 12000, "truncated": True}
    assert upload("empty.txt", b"").status_code == 413
    assert upload("large.csv", b"x" * (4*1024*1024+1)).status_code == 413
    assert upload("invalid.exe", b"invalid").status_code == 415
    assert upload("invalid.pdf", b"invalid").status_code == 422
    buf = BytesIO()
    with ZipFile(buf, "w") as archive:
        archive.writestr("word/document.xml",
                         '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                         '<w:p><w:t>test doc</w:t></w:p></w:document>')
    assert upload("demo.docx", buf.getvalue()).json()["text"] == "test doc"
    from openpyxl import Workbook
    workbook = Workbook()
    workbook.active.append(["sample", "metric"])
    workbook.active.append(["cost", "25"])
    data = BytesIO()
    workbook.save(data)
    assert "cost" in upload("demo.xlsx", data.getvalue()).json()["text"]
    assert not desk.searches and not desk.calls
