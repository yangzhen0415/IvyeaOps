"""Offline transport guard tests; never contact a paid provider."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.routers import amazon_image_studio as studio

@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(studio.router)
    app.dependency_overrides[studio.require_user_info] = lambda: {"id": 101}
    return TestClient(app, headers={"X-Mark-Account": studio.account_namespace({"id": 101})})

def test_namespace_is_scoped_and_contains_no_settings():
    first = studio.bootstrap({"id": 101})
    assert first == studio.bootstrap({"id": 101})
    assert first["namespace"] != studio.bootstrap({"id": 102})["namespace"]
    assert "api_key" not in str(first)


def test_bootstrap_handles_unconfigured_image_without_raising(monkeypatch):
    monkeypatch.setattr(studio.hs, "get", lambda k: {
        "assistant_api_key": "text-key",
        "assistant_model": "text-model",
        "assistant_base_url": "https://api.deepseek.com/v1",
    }.get(k, ""))
    from app.services import image_model
    monkeypatch.setattr(image_model, "cfg", lambda: {
        "api_key": "", "model": "gpt-image-2", "base_url": "https://api.apimart.ai/v1",
    })
    data = studio.bootstrap({"id": 101})
    assert data["imageReady"] is False
    assert data["textReady"] is True
    assert data["namespace"] == studio.account_namespace({"id": 101})


@pytest.mark.parametrize("base", ["http://api.openai.com/v1", "https://127.0.0.1/v1", "https://127.0.0.2/v1", "https://user:pass@api.openai.com/v1", "https://api.openai.com:8443/v1", "https://api.openai.com/v1?redirect=http://localhost"])
def test_rejects_unsafe_provider(monkeypatch, base):
    monkeypatch.setattr(studio.hs, "get", lambda k: {"image_api_key": "private", "image_model": "model", "image_base_url": base}.get(k))
    with pytest.raises(studio.HTTPException):
        studio.provider_config("image")

def test_missing_personal_credentials_fail_closed(monkeypatch):
    monkeypatch.setattr(studio.hs, "get", lambda k: "")
    from app.services import image_model
    monkeypatch.setattr(image_model, "cfg", lambda: {
        "model": "gpt-image-2", "api_key": "", "base_url": "https://api.apimart.ai/v1",
    })
    with pytest.raises(studio.HTTPException) as error:
        studio.provider_config("image")
    assert error.value.status_code == 409

def test_arbitrary_proxy_paths_rejected(client):
    assert client.post('/api/amazon-image-studio/proxy/image/http://localhost/admin', json={}).status_code == 404
    assert client.post('/api/amazon-image-studio/proxy/image/models', json={}).status_code == 404

def test_assets_require_login():
    app = FastAPI()
    app.include_router(studio.router)
    response = TestClient(app).get('/api/amazon-image-studio/app/')
    assert response.status_code in (401, 403)

def test_asset_traversal(client):
    assert client.get('/api/amazon-image-studio/app/%2e%2e%2fLICENSE').status_code == 404


def test_planning_stream_has_its_own_three_slots_and_yields_before_completion(client, monkeypatch):
    import asyncio
    import httpx

    async def check():
        lane = studio.RequestLane(3)
        monkeypatch.setattr(studio, "_planning_lane", lane)
        original_client = httpx.AsyncClient
        closed = []
        event = b'data: {"choices":[{"delta":{"content":"{\\\"product\\\":"}}]}\n\n'

        class Stream(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield event
                yield b'data: [DONE]\n\n'

            async def aclose(self):
                closed.append(True)

        def handle(request):
            assert b'"stream":true' in request.content
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=Stream())

        async def prepare(kind, endpoint, request):
            assert kind == "text"
            return "https://provider.test/v1", "test-key", {"json": {"stream": False}}, ""

        monkeypatch.setattr(studio, "_prepare_request", prepare)
        monkeypatch.setattr(studio, "api_client", lambda **kwargs: original_client(transport=httpx.MockTransport(handle), **kwargs))
        monkeypatch.setattr(studio, "_lanes", {"image": studio.RequestLane(1)})
        async with studio._lanes["image"].slot():
            replies = [await studio._stream_image_plan("chat/completions", None) for _ in range(3)]
            assert lane.active == 3
            fourth = asyncio.create_task(studio._stream_image_plan("chat/completions", None))
            await asyncio.sleep(.02)
            assert not fourth.done()
            first = replies.pop()
            assert first.headers["x-accel-buffering"] == "no"
            assert await anext(first.body_iterator) == event
            assert lane.active == 3
            await first.body_iterator.aclose()
            replies.append(await asyncio.wait_for(fourth, timeout=1))
            for response in replies:
                assert await anext(response.body_iterator) == event
                await response.body_iterator.aclose()
            assert lane.active == 0 and len(closed) == 4

    asyncio.run(check())


def test_managed_edit_saves_urls_and_deduplicates_active_prompt(client, monkeypatch, tmp_path):
    import asyncio
    import io
    import time
    from PIL import Image

    monkeypatch.setattr(studio.studio_media.settings, "data_dir", tmp_path)
    monkeypatch.setattr(studio, "provider_config", lambda kind: ("https://image.example.com/v1", "test-key", "image"))
    buffer = io.BytesIO()
    Image.new("RGB", (1200, 900), "tan").save(buffer, "JPEG")
    contents = buffer.getvalue()
    submissions, downloads = [], []
    done = False

    async def upstream(client, base, endpoint, kind, key, kwargs, max_attempts):
        submissions.append((endpoint, max_attempts))
        while not done:
            await asyncio.sleep(.01)
        return b'{"data":[{"url":"https://example.com/test-image.jpg"}]}', "application/json"

    async def image_download(url):
        downloads.append(url)
        return contents

    monkeypatch.setattr(studio, "request_model", upstream)
    monkeypatch.setattr(studio, "fetch_provider_image", image_download)
    owner = studio.account_namespace({"id": 101})
    task_id = "a" * 32
    path = f"/api/amazon-image-studio/tasks/{owner}/{task_id}"
    with client:
        for attempt in (task_id, task_id, "b" * 32):
            response = client.post("/api/amazon-image-studio/proxy/image/images/edits",
                                   data={"prompt": "test edit"}, files={"image[]": ("ref.jpg", contents, "image/jpeg")},
                                   headers={"X-Mark-Image-Task": attempt})
            assert response.status_code == 202
            assert response.json() == {"task_id": task_id}
        assert client.get(path).json()["status"] == "running"
        done = True
        for _ in range(100):
            job = client.get(path).json()
            if job["status"] != "running":
                break
            time.sleep(.02)
        assert job["status"] == "done", job
        assert submissions == [("images/edits", 1)] and len(downloads) == 1
        image = job["result"]["data"][0]
        assert set(image) == {"url", "thumbnail_url", "width", "height"}
        assert client.get(image["url"]).content == contents
        thumb = client.get(image["thumbnail_url"])
        assert thumb.headers["content-type"] == "image/webp"
        with Image.open(io.BytesIO(thumb.content)) as decoded:
            assert decoded.size == (512, 384)
        assert client.get(path.replace(owner, "0" * 32)).status_code == 404
        assert client.get(image["url"].replace(owner, "0" * 32)).status_code == 404


def test_missing_server_thumbnail_is_cached_without_changing_original(client, monkeypatch, tmp_path):
    from PIL import Image
    monkeypatch.setattr(studio.studio_media.settings, "data_dir", tmp_path)
    owner = studio.account_namespace({"id": 101})
    folder = studio.studio_media.studio_root() / owner / "images"
    folder.mkdir(parents=True)
    name = "c" * 64 + ".png"
    original = folder / name
    Image.new("RGB", (970, 600), "blue").save(original)
    before = original.read_bytes()
    thumb = f"/api/amazon-image-studio/media/{owner}/{name}/thumbnail"
    first = client.get(thumb)
    assert first.status_code == 200
    cached = folder / (name + ".thumb.webp")
    assert client.get(thumb).content == first.content == cached.read_bytes()
    assert original.read_bytes() == before

def test_proxy_uses_validated_account_and_server_model(client, monkeypatch):
    import httpx
    import json
    real_client = httpx.AsyncClient
    seen = {}
    def config(kind):
        assert studio.current_user.get()["id"] == 101
        return "https://api.openai.com/v1", "server-only-secret", "personal-model"
    def respond(request):
        seen["authorization"] = request.headers["authorization"]
        seen["payload"] = json.loads(request.content)
        return httpx.Response(200, json={"data": [{"b64_json": "offline-fixture"}]})
    monkeypatch.setattr(studio, "provider_config", config)
    monkeypatch.setattr(studio.httpx, "AsyncClient", lambda **kwargs: real_client(**{**kwargs, "transport": httpx.MockTransport(respond)}))
    response = client.post('/api/amazon-image-studio/proxy/image/images/generations', json={"model": "untrusted", "api_key": "untrusted", "prompt": "offline"})
    assert response.status_code == 200
    assert seen["authorization"] == "Bearer server-only-secret"
    assert seen["payload"]["model"] == "personal-model"
    assert "api_key" not in seen["payload"]
    assert "server-only-secret" not in response.text


def test_account_switch_is_rejected(client):
    response = client.post('/api/amazon-image-studio/proxy/image/images/generations', json={}, headers={"X-Mark-Account": studio.account_namespace({"id": 102})})
    assert response.status_code == 403

def test_queue_overflow_rejected_before_body(client):
    lane = studio._lanes["image"]
    lane.waiting = 600
    try:
        assert client.post('/api/amazon-image-studio/proxy/image/images/generations', content=b"invalid").status_code == 429
    finally:
        lane.waiting = 0


def test_300_same_account_requests_and_text_are_independent(monkeypatch):
    import asyncio
    import httpx
    from fastapi.responses import JSONResponse
    app = FastAPI()
    app.include_router(studio.router)
    app.dependency_overrides[studio.require_user_info] = lambda: {"id": 101}
    async def run():
        lanes = {"image": studio.RequestLane(300), "text": studio.RequestLane(1)}
        monkeypatch.setattr(studio, "_lanes", lanes)
        started = asyncio.Event()
        release = asyncio.Event()
        count = 0
        async def fake(kind, endpoint, request):
            nonlocal count
            assert studio.current_user.get()["id"] == 101
            if kind == "image":
                count += 1
                if count == 300:
                    started.set()
                await release.wait()
            return JSONResponse({"ok": True})
        monkeypatch.setattr(studio, "_proxy_request", fake)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers={"X-Mark-Account": studio.account_namespace({"id":101})}) as c:
            tasks = [asyncio.create_task(c.post('/api/amazon-image-studio/proxy/image/images/generations',json={})) for _ in range(300)]
            await asyncio.wait_for(started.wait(), 10)
            assert lanes["image"].active == 300
            extra = asyncio.create_task(c.post('/api/amazon-image-studio/proxy/image/images/generations',json={}))
            await asyncio.sleep(.02)
            assert not extra.done() and count == 300
            assert (await c.post('/api/amazon-image-studio/proxy/text/chat/completions',json={})).status_code == 200
            release.set()
            responses = await asyncio.gather(*tasks, extra)
            assert all(r.status_code == 200 for r in responses)
            assert count == 301 and lanes["image"].active == 0 and lanes["image"].waiting == 0
    asyncio.run(run())


def test_cancelled_waiter_and_failed_request_release_capacity():
    import asyncio
    async def run():
        lane = studio.RequestLane(1)
        async def wait():
            async with lane.slot():
                pass
        async with lane.slot():
            task = asyncio.create_task(wait())
            await asyncio.sleep(.01)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert lane.waiting == 0 and lane.active == 1
        with pytest.raises(ValueError):
            async with lane.slot():
                raise ValueError('offline')
        assert lane.active == 0
    asyncio.run(run())


def test_apimart_async_submission_is_resolved_without_exposing_task_route(client, monkeypatch):
    import httpx
    import json
    real_client = httpx.AsyncClient
    calls = []
    async def download(url):
        return "fixture-b64:" + url
    monkeypatch.setattr(studio, "download_provider_image", download)
    monkeypatch.setattr(studio, "provider_config", lambda kind: ("https://api.apimart.ai/v1", "private", "gpt-image-2"))
    def respond(request):
        calls.append(request)
        if request.method == "POST":
            payload = json.loads(request.content)
            assert payload == {"model": "gpt-image-2", "prompt": "fixture", "n": 1, "size": "1024x1024"}
            return httpx.Response(200, json={"data": [{"task_id": "fixture-task-1"}]})
        assert request.url.path == "/v1/tasks/fixture-task-1"
        assert request.headers["authorization"] == "Bearer private"
        return httpx.Response(200, json={"data": {"status": "completed", "result": {"images": [{"url": ["https://cdn.example.com/one.png", "https://cdn.example.com/two.png"]}]}}})
    monkeypatch.setattr(studio.httpx, "AsyncClient", lambda **kwargs: real_client(**{**kwargs, "transport": httpx.MockTransport(respond)}))
    result = client.post('/api/amazon-image-studio/proxy/image/images/generations', json={"prompt": "fixture", "n": 1, "response_format": "b64_json"})
    assert result.status_code == 200
    assert result.json() == {"data": [{"b64_json": "fixture-b64:https://cdn.example.com/one.png"}, {"b64_json": "fixture-b64:https://cdn.example.com/two.png"}]}
    assert len(calls) == 2
    assert studio._lanes["image"].active == 0
    assert client.get('/api/amazon-image-studio/proxy/image/tasks/fixture-task-1').status_code == 405

def test_apimart_untrusted_task_identifier_rejected():
    import asyncio
    with pytest.raises(studio.HTTPException) as error:
        asyncio.run(studio.resolve_apimart_result(None, 'https://api.apimart.ai/v1', 'private', {"data": [{"task_id": "../../admin"}]}))
    assert error.value.status_code == 502

def test_provider_image_private_network_is_rejected(monkeypatch):
    import asyncio
    async def addresses(*args, **kwargs):
        return [(None, None, None, None, ('127.0.0.1', 443))]
    async def run():
        loop = asyncio.get_running_loop()
        monkeypatch.setattr(loop, 'getaddrinfo', addresses)
        with pytest.raises(studio.HTTPException) as error:
            await studio.download_provider_image('https://cdn.example.com/image.png')
        assert error.value.status_code == 502
    asyncio.run(run())

@pytest.mark.parametrize('status', [400, 401, 402, 403, 429, 500])
def test_upstream_status_is_actionable_without_leaking_body(client, monkeypatch, status):
    import httpx
    real_client = httpx.AsyncClient
    monkeypatch.setattr(studio, 'provider_config', lambda kind: ('https://api.openai.com/v1', 'private-key', 'model'))
    monkeypatch.setattr(studio.httpx, 'AsyncClient', lambda **kwargs: real_client(**{**kwargs, 'transport': httpx.MockTransport(lambda request: httpx.Response(status, text='private upstream body'))}))
    response = client.post('/api/amazon-image-studio/proxy/image/images/generations', json={'prompt':'offline'})
    assert response.status_code == 502
    assert 'HTTP '+str(status) in response.json()['detail']
    assert 'private' not in response.text
def test_provider_failure_redacts_credentials_and_prompt():
    import json
    detail, retry, code = studio.failure_detail(403, json.dumps({'error': {'code':'permission_denied','message':'private-key '+ 'PRIVATE PROMPT'}}).encode(), 'private-key', {'json':{'prompt':'PRIVATE PROMPT'}})
    assert 'private-key' not in detail and 'PRIVATE PROMPT' not in detail
    assert not retry and code == 'permission_denied'


def test_only_explicit_transient_rejections_are_retried(monkeypatch):
    import asyncio, httpx
    async def run():
        count = 0
        async def no_sleep(seconds): pass
        monkeypatch.setattr(studio.asyncio, 'sleep', no_sleep)
        def respond(request):
            nonlocal count
            count += 1
            if count == 1:
                return httpx.Response(403, json={'error':{'code':'concurrency_limit_exceeded','message':'busy'}})
            return httpx.Response(200,json={'data':[]})
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as c:
            await studio.request_model(c,'https://example.com/v1','images/generations','image','key',{'json':{'prompt':'test'}})
        assert count == 2
        count = 0
        def forbidden(request):
            nonlocal count
            count += 1
            return httpx.Response(403,json={'error':{'code':'permission_denied','message':'denied'}})
        async with httpx.AsyncClient(transport=httpx.MockTransport(forbidden)) as c:
            with pytest.raises(studio.HTTPException):
                await studio.request_model(c,'https://example.com/v1','images/generations','image','key',{'json':{'prompt':'test'}})
        assert count == 1
    asyncio.run(run())
@pytest.mark.parametrize('size', ['1464x600','600x450','970x600'])
def test_exact_aplus_output_pixels(size):
    import io, base64, json, asyncio
    from PIL import Image
    source = io.BytesIO()
    Image.new('RGB',(100,100),'red').save(source,format='PNG')
    encoded = base64.b64encode(source.getvalue()).decode()
    body = json.dumps({'data':[{'b64_json':encoded}]}).encode()
    output = asyncio.run(studio.exact_aplus_output(body,size))
    payload = json.loads(output)
    with Image.open(io.BytesIO(base64.b64decode(payload['data'][0]['b64_json']))) as image:
        assert image.size == tuple(map(int,size.split('x')))
    # Input reference data is never modified.
    assert json.loads(body)['data'][0]['b64_json'] == encoded
@pytest.mark.parametrize('target', ['600x450','1200x900','1464x600','970x600','1234x567'])
def test_final_size_survives_model_size_normalization(client, monkeypatch, target):
    import io, json, base64, httpx
    from PIL import Image
    source=io.BytesIO();Image.new('RGB',(944,704),'red').save(source,format='PNG')
    encoded=base64.b64encode(source.getvalue()).decode()
    real_client=httpx.AsyncClient
    monkeypatch.setattr(studio,'provider_config',lambda kind:('https://api.openai.com/v1','private','model'))
    def respond(request):
        assert json.loads(request.content)['size']=='944x704'
        assert 'x-mark-output-size' not in request.headers
        return httpx.Response(200,json={'data':[{'b64_json':encoded}]})
    monkeypatch.setattr(studio.httpx,'AsyncClient',lambda **kw:real_client(**{**kw,'transport':httpx.MockTransport(respond)}))
    result=client.post('/api/amazon-image-studio/proxy/image/images/generations',headers={'X-Mark-Output-Size':target},json={'prompt':'fixture','size':'944x704'})
    assert result.status_code==200,result.text
    with Image.open(io.BytesIO(base64.b64decode(result.json()['data'][0]['b64_json']))) as image:
        assert image.size==tuple(map(int,target.split('x')))


def test_invalid_output_size_rejected_before_provider(client):
    assert client.post('/api/amazon-image-studio/proxy/image/images/generations',headers={'X-Mark-Output-Size':'99999x99999'},json={}).status_code==422
