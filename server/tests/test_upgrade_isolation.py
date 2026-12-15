"""Account isolation across the upstream agent, report and media refactors."""
import asyncio
import base64
import json

import pytest

from app.core import hub_settings as hs, security
from app.core.config import settings
from app.services import ai_synthesis_service as ai


@pytest.fixture
def personal(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    token = security.current_user.set({"id": 101, "role": "user", "email": "one@example.com", "permissions": ["tools"]})
    hs.save({"assistant_provider": "openai", "assistant_model": "personal-only", "assistant_api_key": "test-personal-key"})
    try:
        yield tmp_path
    finally:
        security.current_user.reset(token)


def forbidden(*a, **kw):
    raise AssertionError("must not inspect or invoke host agent credentials")


@pytest.mark.asyncio
async def test_personal_synthesis_cannot_reach_host_agents(personal, monkeypatch):
    from app.services.agent_backends import registry
    for name in ("current", "current_id", "get", "detect_all"):
        monkeypatch.setattr(registry, name, forbidden)
    async def completion(prompt):
        assert hs.get("assistant_model") == "personal-only"
        yield "personal result"
    monkeypatch.setattr(ai, "stream_assistant_prompt", completion)
    assert await ai.generate_text("task") == "personal result"
    assert await ai.run_text_chain("task") == ("assistant", "personal result")
    assert await ai.generate_text_provider("assistant", "task") == "personal result"
    assert ai.generate_text_sync("task") == "personal result"
    assert ai.has_text_provider()
    for provider in ("codex", "claude", "ivyea-agent"):
        with pytest.raises(RuntimeError, match="个人 HTTP"):
            await ai.generate_text_provider(provider, "task")
    with pytest.raises(RuntimeError, match="不开放"):
        await ai.run_native("task", "system")


@pytest.mark.asyncio
async def test_personal_insight_options_and_sources(personal, monkeypatch):
    from app.routers import insight
    from app.services.agent_backends import registry
    from app.services.insight import jobs, keyword_sources
    from app.services import report_sources
    from app.services.watchlist import sources
    for name in ("current", "current_id", "get", "detect_all"):
        monkeypatch.setattr(registry, name, forbidden)
    info = await insight.options(cu=security.current_user.get())
    assert [a["id"] for a in info["agents"]] == ["assistant"]
    assert [a["id"] for a in info["sources"]] == ["sorftime"]
    assert info["current_agent"] == "assistant"
    assert jobs.clean_agent("assistant") == "assistant"
    with pytest.raises(ValueError):
        jobs.clean_agent("codex")
    with pytest.raises(ValueError):
        keyword_sources.get("helium10")
    with pytest.raises(ValueError):
        report_sources.normalize_data_source("custom:admin-data")
    with pytest.raises(Exception) as denied:
        sources.data_source("custom:admin-data")
    assert denied.value.status_code == 403


@pytest.mark.asyncio
async def test_media_refs_jobs_and_sync_results_are_private(personal, monkeypatch):
    from app.services import assistant_media as media, image_model
    from app.core.errors import ServiceError
    # A real image header, no provider call.
    uri = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nfixture").decode()
    ref = media.store_ref(uri)["ref"]
    ref_id = ref.split("://")[1]
    first = media.ref_image(ref_id)[0]
    jid = "edit_" + "a" * 16
    media._EDIT_JOBS[media._memory_key(jid)] = {"status": "completed", "images": ["one"], "error": None, "ts": 1}
    media._persist_job(jid)
    assert (await media.image_status(jid))["images"] == ["one"]
    sync_id = image_model.task_of({"data": [{"url": "https://example.com/one.png"}]})
    assert image_model.sync_result(sync_id)[1].endswith("one.png")
    other = security.current_user.set({"id": 102, "role": "user", "email": "two@example.com"})
    try:
        with pytest.raises(ServiceError):
            media.ref_image(ref_id)
        assert (await media.image_status(jid))["status"] == "failed"
        with pytest.raises(ServiceError) as missing:
            image_model.sync_result(sync_id)
        assert missing.value.status_code == 404
        second = media.store_ref(uri)["ref"].split("://")[1]
        assert media.ref_image(second)[0].parent != first.parent
    finally:
        security.current_user.reset(other)


def test_erp_tokens_and_health_are_private(personal):
    from app.services import lingxing_openapi as lx
    hs.save({"lingxing_openapi_appid": "test-one", "lingxing_openapi_secret": "test-one-secret"})
    lx._save_token({"access_token": "fixture-one"})
    first_path = lx._token_path()
    lx._mark_connection(True)
    other = security.current_user.set({"id": 102, "role": "user", "email": "two@example.com"})
    try:
        hs.save({"lingxing_openapi_appid": "test-two", "lingxing_openapi_secret": "test-two-secret"})
        assert lx._token_path() != first_path
        assert lx._load_token() == {}
        assert lx.connection_state()["ok"] is None
    finally:
        security.current_user.reset(other)
    assert lx._load_token()["access_token"] == "fixture-one"
    assert lx.connection_state()["ok"] is True
