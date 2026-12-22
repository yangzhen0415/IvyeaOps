"""Skill center access, private imports and read-only bundled skill regressions."""
import importlib
import io
import tarfile
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from app.core import security, skill_paths, users
from app.core.errors import ServiceError
from app.routers import skill, skill_tools
from app.services import git_import, skill_repo, skill_studio, skill_tools as tool_service, studio_audit, trash, snapshot


@pytest.fixture
def library(tmp_path, monkeypatch):
    # Some of the legacy path fixtures reload the Pydantic model modules.
    # Rebind response models before mounting the isolated application.
    importlib.reload(skill_studio)
    importlib.reload(skill)
    bundled = tmp_path / "bundled"
    admin = tmp_path / "admin"
    for directory, name, body in ((bundled, "shop/intro", "public guide"),
                                  (admin, "shop/intro", "admin edits"),
                                  (admin, "admin-only", "private")):
        path = directory / name
        path.mkdir(parents=True)
        (path / "SKILL.md").write_text(body, encoding="utf-8")
    (bundled / "shop/intro/notes.md").write_text("public reference", encoding="utf-8")
    monkeypatch.setattr(skill_paths.settings, "data_dir", tmp_path)
    monkeypatch.setattr(skill_paths, "BUNDLED_SKILLS", bundled)
    monkeypatch.setattr(skill_repo, "SKILLS_ROOT", admin)
    monkeypatch.setattr(studio_audit, "AUDIT_LOG", tmp_path / "studio/audit.log")
    monkeypatch.setattr(trash, "TRASH_DIR", tmp_path / "studio/trash")
    monkeypatch.setattr(snapshot, "SNAPSHOTS_DIR", tmp_path / "studio/snapshots")
    monkeypatch.setattr(users, "get_by_id", lambda uid: {
        "id": uid, "role": "user", "email": f"test{uid}@example.com", "status": "active",
        "permissions": ["skill-hub", "tools"] if uid in (1, 2) else [],
    })
    app = FastAPI()
    app.include_router(skill.router, prefix="/skill",
                       dependencies=[Depends(security.require_module("skill-hub"))])
    app.include_router(skill_tools.router, prefix="/tools",
                       dependencies=[Depends(security.require_module("tools"))])

    @app.exception_handler(ServiceError)
    async def error(_request, exc):
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

    def client(uid):
        c = TestClient(app)
        if uid is not None:
            role = "admin" if uid == "admin" else "user"
            c.cookies.set(security.settings.session_cookie_name, security.issue_session(uid, role))
        return c

    return client


def test_access_and_public_library(library):
    assert library(None).get("/skill/list").status_code == 401
    assert library(3).get("/skill/list").status_code == 403
    user = library(1)
    assert user.get("/skill/list").json()["total"] == 1
    assert user.get("/skill/item/admin-only").status_code == 404
    info = user.get("/skill/item/shop/intro").json()
    assert info["content_body"] == "public guide"
    assert not info["editable"] and info["source"] == "system"
    assert user.get("/skill/file/shop/intro?path=notes.md").json()["content"] == "public reference"
    assert user.put("/skill/item/shop/intro", json={"frontmatter": {}, "body": "edit"}).status_code == 403
    assert user.put("/skill/file/shop/intro", json={"path": "notes.md", "content": "edit"}).status_code == 403
    assert user.delete("/skill/item/shop/intro").status_code == 403
    assert user.post("/skill/item", json={"name": "shop/intro"}).status_code == 409
    assert user.post("/tools/pin", json={"skill_name": "shop/intro", "pinned": True}).status_code == 403
    for endpoint in ("settings", "audit", "agent-sync", "architect/prompts"):
        assert user.get(f"/skill/{endpoint}").status_code == 403
    admin = library("admin")
    assert admin.get("/skill/item/shop/intro").json()["content_body"] == "admin edits"
    assert admin.get("/skill/list?limit=1&offset=1").json()["total"] == 2
    assert admin.get("/skill/audit").status_code == 200


def test_local_upload_and_concurrent_owners(library, tmp_path):
    def upload(uid):
        user = library(uid)
        doc = f"---\nname: private-guide\ndescription: local\n---\n\nbody-{uid}"
        r = user.post("/skill/import/local", files={"file": ("SKILL.md", doc.encode())})
        assert r.status_code == 201 and r.json()["imported_name"] == "private-guide"
        assert f"body-{uid}" in user.get("/skill/item/private-guide").json()["content_body"]
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(upload, (1, 2)))
    user, other = library(1), library(2)
    for name, contents, status in [
        ("private-guide", b"duplicate", 409), ("shop/intro", b"reserved", 409),
        ("../bad", b"invalid", 400), ("empty", b"  ", 400), ("broken", b"\xff", 400),
        ("big", b"a" * (2 * 1024 * 1024 + 1), 413),
    ]:
        assert user.post("/skill/import/local", files={"file": ("SKILL.md", contents)},
                         data={"target_name": name}).status_code == status
    assert library("admin").get("/skill/item/private-guide").status_code == 404
    assert user.put("/skill/item/private-guide", json={"frontmatter": {}, "body": "edit"}).status_code == 200
    snap = user.post("/skill/snapshots", json={"name": "private-guide"}).json()
    assert user.get("/skill/snapshots?name=private-guide").json()[0]["id"] == snap["id"]
    assert other.get("/skill/snapshots?name=private-guide").json() == []
    trash_id = user.delete("/skill/item/private-guide").json()["id"]
    assert other.get("/skill/trash").json() == []
    assert other.post(f"/skill/trash/{trash_id}/restore").status_code == 404
    assert user.post(f"/skill/trash/{trash_id}/restore").status_code == 200
    assert "edit" in user.get("/skill/item/private-guide").json()["content_body"]
    assert "body-2" in other.get("/skill/item/private-guide").json()["content_body"]
    assert not (tmp_path / "studio/trash").exists()


def test_github_import_and_personal_runner(library, tmp_path, monkeypatch):
    def fetch(url):
        assert url == "https://codeload.github.com/example/catalog/tar.gz/HEAD"
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            for path, content in (("SKILL.md", b"---\nname: guide\ntool: {runtime: mcp}\n---\nhelp"),
                                  ("references/demo.md", b"sample")):
                entry = tarfile.TarInfo("catalog-master/docs/guide/" + path)
                entry.size = len(content)
                tar.addfile(entry, io.BytesIO(content))
        return buf.getvalue()

    async def text_model(detail, params):
        yield "test", "text only"

    monkeypatch.setattr(git_import, "_default_fetcher", fetch)
    monkeypatch.setattr(tool_service, "_run_llm_only", text_model)
    user = library(1)
    r = user.post("/skill/import/github", json={"repo": "https://github.com/example/catalog",
                                                 "subdir": "docs/guide", "branch": ""})
    assert r.status_code == 201 and r.json()["snapshot_id"]
    assert (tmp_path / "users/1/skills/guide/references/demo.md").read_bytes() == b"sample"
    assert not (tmp_path / "studio/snapshots").exists()
    assert user.get("/skill/file/guide?path=references/demo.md").json()["content"] == "sample"
    assert library(2).get("/skill/item/guide").status_code == 404
    tools = {s["name"]: s for s in user.get("/tools/list").json()["tools"]}
    assert not tools["shop/intro"]["editable"]
    assert tools["shop/intro"]["runtime"] == "llm-only"
    assert "text only" in user.post("/tools/run", json={"skill_name": "shop/intro"}).text
    assert tools["guide"]["runtime"] == "llm-only"
    assert "text only" in user.post("/tools/run", json={"skill_name": "guide"}).text
    assert len(user.get("/tools/runs?skill_name=guide").json()) == 1
    assert library(2).get("/tools/runs?skill_name=guide").json() == []
