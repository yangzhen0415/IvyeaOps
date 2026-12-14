"""Authenticated Mark image studio assets and fixed OpenAI-compatible transport."""
from __future__ import annotations
import base64
import io
import ipaddress
import socket
import asyncio
import re
import hashlib
import json
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, Response
from app.core.security import require_user_info, current_user
from app.core import hub_settings as hs
from app.core.public_api import validate_base, api_client

router = APIRouter(prefix="/api/amazon-image-studio", tags=["amazon-image-studio"])
APP_ROOT = Path(__file__).resolve().parents[3] / "vendor" / "amazon-image-studio-main" / "dist"
PATHS = {"image": {"images/generations", "images/edits", "responses"}, "text": {"chat/completions", "responses"}}
MAX_BODY = 32 * 1024 * 1024
logger = logging.getLogger(__name__)
class RequestLane:
    def __init__(self, limit: int):
        self.limit = limit
        self.active = 0
        self.waiting = 0
        self.condition = asyncio.Condition()

    @asynccontextmanager
    async def slot(self):
        async with self.condition:
            if self.waiting >= 600:
                raise HTTPException(429, "等待任务过多，请稍后提交", headers={"Retry-After": "10"})
            self.waiting += 1
            try:
                await asyncio.wait_for(self.condition.wait_for(lambda: self.active < self.limit), timeout=120)
                self.active += 1
            except asyncio.TimeoutError:
                raise HTTPException(503, "排队超时，请稍后重试", headers={"Retry-After": "10"}) from None
            finally:
                self.waiting -= 1
        try:
            yield
        finally:
            async with self.condition:
                self.active -= 1
                self.condition.notify_all()


def _limit(name: str, default: int) -> int:
    try:
        return max(1, min(300, int(os.getenv(name, str(default)))))
    except ValueError:
        return default


_lanes = {"image": RequestLane(_limit("MARK_IMAGE_CONCURRENCY", 300)),
          "text": RequestLane(_limit("MARK_TEXT_CONCURRENCY", 30))}

def account_namespace(user: dict) -> str:
    return hashlib.sha256(("mark-studio:" + str(user["id"])).encode()).hexdigest()[:32]


def provider_config(kind: str, *, resolve: bool = True) -> tuple[str, str, str]:
    prefix = "image" if kind == "image" else "assistant"
    key = str(hs.get(prefix + "_api_key") or "").strip()
    model = str(hs.get(prefix + "_model") or "").strip()
    base = str(hs.get(prefix + "_base_url") or "").strip()
    if kind == "image":
        from app.routers.assistant import _image_cfg
        configured = _image_cfg()
        key = key or str(configured.get("api_key") or "").strip()
        model = model or str(configured.get("model") or "").strip()
        base = base or str(configured.get("base_url") or "").strip()
        key = key or str(hs.get("apimart_key") or "").strip()
        model = model or "gpt-image-2"
        base = base or str(hs.get("apimart_base") or "https://api.apimart.ai/v1").strip()
    if kind == "text":
        provider = str(hs.get("assistant_provider") or "").strip()
        base = base or {"deepseek": "https://api.deepseek.com/v1", "openai": "https://api.openai.com/v1", "openrouter": "https://openrouter.ai/api/v1"}.get(provider, "")
        if provider == "deepseek":
            model = model or "deepseek-chat"
    if kind == "text" and not key:
        key = str(hs.get("deepseek_api_key") or "").strip()
        if key:
            model, base = "deepseek-chat", "https://api.deepseek.com/v1"
    if not key or not model or not base:
        raise HTTPException(409, "请先在个人连接中配置生图或文本模型、密钥及 HTTPS 接口地址")
    return validate_base(base, resolve=resolve), key, model

@router.get("/bootstrap")
def bootstrap(user: dict = Depends(require_user_info)):
    namespace = account_namespace(user)
    token = current_user.set(user)
    metadata = {}
    try:
        for kind in ("image", "text"):
            try:
                _, _, model = provider_config(kind, resolve=False)
                metadata[kind + "Ready"] = True
                metadata[kind + "Model"] = model
            except HTTPException:
                metadata[kind + "Ready"] = False
                metadata[kind + "Model"] = ""
    finally:
        current_user.reset(token)
    return {**metadata, "namespace": namespace, "brand": "Mark跨境说", "imageBaseUrl": "/api/amazon-image-studio/proxy/image", "textBaseUrl": "/api/amazon-image-studio/proxy/text", "connectionsUrl": "/connections"}

@router.post("/proxy/{kind}/{endpoint:path}")
async def proxy(kind: str, endpoint: str, request: Request, user: dict = Depends(require_user_info)):
    if endpoint not in PATHS.get(kind, set()):
        raise HTTPException(404, "不支持的模型接口")
    origin = request.headers.get("origin")
    if origin and origin != str(request.base_url).rstrip("/"):
        raise HTTPException(403, "不允许跨站请求")
    owner = account_namespace(user)
    if request.headers.get("x-mark-account") != owner:
        raise HTTPException(403, "登录账户已变化，请重新打开生图工作室")
    token = current_user.set(user)
    try:
        async with _lanes[kind].slot():
            return await _proxy_request(kind, endpoint, request)
    finally:
        current_user.reset(token)

async def _proxy_request(kind: str, endpoint: str, request: Request):
    exact_size = request.headers.get("x-mark-output-size", "")
    if exact_size:
        if not re.fullmatch(r"\d{1,5}x\d{1,5}", exact_size):
            raise HTTPException(422, "目标图片尺寸无效")
        width, height = map(int, exact_size.split("x"))
        if min(width, height) < 1 or max(width, height) > 8192 or width * height > 24_000_000:
            raise HTTPException(422, "目标图片尺寸超出支持范围")
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_BODY:
            raise HTTPException(413, "请求图片过大")
    base, key, model = await asyncio.to_thread(provider_config, kind)
    content_type = request.headers.get("content-type", "")
    kwargs = {}
    if content_type.startswith("application/json"):
        try:
            payload = json.loads(body)
            if not isinstance(payload, dict):
                raise ValueError()
        except (ValueError, UnicodeDecodeError):
            raise HTTPException(400, "无效 JSON")
        payload["model"] = model
        payload.pop("api_key", None)
        if not isinstance(payload.get("n", 1), int) or payload.get("n", 1) not in range(1, 5):
            raise HTTPException(400, "每次最多生成四张图片")
        if kind == "image" and urlsplit(base).hostname == "api.apimart.ai" and endpoint == "images/generations":
            # Match the workbench's existing Apimart transport contract.
            payload = {k: v for k, v in payload.items() if k in {"model", "prompt", "size", "n"}}
            payload.setdefault("size", "1024x1024")
        kwargs["json"] = payload
    elif content_type.startswith("multipart/form-data") and endpoint == "images/edits":
        # Parse only after the complete request size has been bounded above.
        async def receive():
            return {"type": "http.request", "body": bytes(body), "more_body": False}
        form = await Request(request.scope, receive).form()
        data, files = {}, []
        for name, value in form.multi_items():
            if hasattr(value, "read"):
                files.append((name, (value.filename, await value.read(), value.content_type)))
            elif name not in {"model", "api_key"}:
                data[name] = str(value)
        if data.get("n", "1") not in {"1", "2", "3", "4"}:
            raise HTTPException(400, "每次最多生成四张图片")
        data["model"] = model
        kwargs.update(data=data, files=files)
    else:
        raise HTTPException(415, "不支持的请求类型")
    try:
        async with api_client(timeout=httpx.Timeout(600, connect=20)) as client:
            response_body, media_type = await request_model(client, base, endpoint, kind, key, kwargs)
            if kind == "image" and endpoint in {"images/generations", "images/edits"} and urlsplit(base).hostname == "api.apimart.ai":
                try:
                    submission = json.loads(response_body)
                except (ValueError, UnicodeDecodeError):
                    raise HTTPException(502, "模型返回了无效响应")
                response_body = bytearray(json.dumps(await resolve_apimart_result(client, base, key, submission)).encode())
                media_type = "application/json"
        requested_size = exact_size or str((kwargs.get("json") or kwargs.get("data") or {}).get("size", ""))
        if kind == "image" and endpoint in {"images/generations", "images/edits"} and (exact_size or requested_size in {"1464x600", "600x450", "970x600"}):
            response_body = await exact_aplus_output(response_body, requested_size)
            media_type = "application/json"
        return Response(bytes(response_body), media_type=media_type, headers={"Cache-Control": "no-store"})
    except httpx.HTTPError:
        raise HTTPException(502, "模型服务暂时不可用")

def failure_detail(status: int, raw: bytes, key: str, kwargs: dict):
    """Return bounded, redacted diagnostics and retry only explicit rejection codes."""
    try:
        data = json.loads(raw)
        error = data.get("error", data) if isinstance(data, dict) else {}
        if not isinstance(error, dict):
            error = {}
    except (ValueError, UnicodeDecodeError):
        error = {}
    code = str(error.get("code") or error.get("type") or "")[:100]
    message = str(error.get("message") or "")[:2000]
    for secret in (key, (kwargs.get("json") or {}).get("prompt"), (kwargs.get("data") or {}).get("prompt")):
        if secret:
            message = message.replace(str(secret), "[已隐藏]")
            code = code.replace(str(secret), "[已隐藏]")
    def redact(text):
        text = re.sub(r"https?://\S+|Bearer\s+\S+|sk-[\w.\-]+|[A-Za-z0-9_\-]{32,}", "[已隐藏]", text, flags=re.I)
        return re.sub(r"[\x00-\x1f\x7f]", " ", text)[:400]
    message, code = redact(message), redact(code)
    retry_codes = {"rate_limit_exceeded", "concurrency_limit_exceeded", "channel_unavailable", "no_available_channel", "too_many_requests"}
    transient = status in {403, 429, 503} and code.lower() in retry_codes
    fallback = {401: "Key 无效或失效", 402: "余额或计费限制", 403: "请求被上游拒绝，尚不能判定为权限问题", 429: "上游限流", 400: "请求参数不被接受"}.get(status, "模型服务拒绝请求")
    detail = f"上游 HTTP {status}：{message or fallback}"
    if code:
        detail += f"（错误码：{code}）"
    if not error and status == 403:
        detail += "；响应不是标准 JSON 错误，可能来自网关或防护页面"
    return detail, transient, code


async def request_model(client, base, endpoint, kind, key, kwargs):
    for attempt in range(3):
        retry = False
        async with client.stream("POST", base + "/" + endpoint, headers={"Authorization": "Bearer " + key}, **kwargs) as result:
            if result.status_code >= 300:
                raw = bytearray()
                async for chunk in result.aiter_bytes():
                    raw.extend(chunk[:max(0, 16384 - len(raw))])
                    if len(raw) >= 16384:
                        break
                detail, transient, code = failure_detail(result.status_code, bytes(raw), key, kwargs)
                logger.warning("studio_upstream_rejected kind=%s host=%s status=%s code=%s transient=%s attempt=%s", kind, urlsplit(base).hostname, result.status_code, code, transient, attempt + 1)
                if transient and attempt < 2:
                    retry = True
                else:
                    raise HTTPException(502, detail)
            else:
                body = bytearray()
                async for chunk in result.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > 128 * 1024 * 1024:
                        raise HTTPException(502, "模型响应过大")
                return body, result.headers.get("content-type", "application/json")
        if retry:
            await asyncio.sleep(2 ** (attempt + 1))


def resize_aplus_image(encoded: str, size: str) -> str:
    from PIL import Image, ImageOps
    data = base64.b64decode(encoded, validate=True)
    if len(data) > 20 * 1024 * 1024:
        raise ValueError("image too large")
    with Image.open(io.BytesIO(data)) as image:
        if image.width * image.height > 24_000_000:
            raise ValueError("image too large")
        dimensions = tuple(map(int, size.split("x")))
        if image.size == dimensions:
            return encoded
        # Preserve all product content when a provider ignores requested size.
        output = ImageOps.pad(ImageOps.exif_transpose(image).convert("RGB"), dimensions, method=Image.Resampling.LANCZOS, color="white")
        stream = io.BytesIO()
        output.save(stream, format="PNG")
        return base64.b64encode(stream.getvalue()).decode("ascii")


async def exact_aplus_output(body, size):
    try:
        payload = json.loads(body)
        images = payload.get("data")
        if not isinstance(images, list):
            return body  # Do not turn asynchronous task submissions into images.
        for entry in images[:4]:
            if not isinstance(entry, dict):
                continue
            encoded = entry.get("b64_json")
            if not encoded and isinstance(entry.get("url"), str):
                encoded = await download_provider_image(entry["url"])
            if isinstance(encoded, str):
                entry["b64_json"] = await asyncio.to_thread(resize_aplus_image, encoded, size)
                entry.pop("url", None)
        return json.dumps(payload).encode()
    except (ValueError, TypeError, OSError):
        raise HTTPException(502, "上游图片无法转换为指定 A+ 像素尺寸") from None


async def download_provider_image(url: str) -> str:
    """Only called for URLs returned by the configured provider, never browser URLs."""
    try:
        parts = urlsplit(url)
        if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.port not in (None, 443):
            raise ValueError("unsafe URL")
        addresses = await asyncio.get_running_loop().getaddrinfo(parts.hostname, 443, type=socket.SOCK_STREAM)
        ips = [item[4][0] for item in addresses]
        if not ips or any(not ipaddress.ip_address(ip).is_global for ip in ips):
            raise ValueError("unsafe address")
        authority = "[" + ips[0] + "]" if ":" in ips[0] else ips[0]
        pinned = urlunsplit(("https", authority, parts.path or "/", parts.query, ""))
        async with httpx.AsyncClient(timeout=30, follow_redirects=False, trust_env=False) as client:
            async with client.stream("GET", pinned, headers={"Host": parts.hostname}, extensions={"sni_hostname": parts.hostname}) as response:
                if response.status_code != 200 or not response.headers.get("content-type", "").startswith("image/"):
                    raise ValueError("invalid image response")
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    data.extend(chunk)
                    if len(data) > 20 * 1024 * 1024:
                        raise ValueError("image too large")
        return base64.b64encode(data).decode("ascii")
    except (ValueError, OSError, httpx.HTTPError):
        raise HTTPException(502, "模型图片下载失败，请重试")

async def inline_provider_images(payload: dict) -> dict:
    images = []
    for image in (payload.get("data") or [])[:4]:
        if not isinstance(image, dict):
            continue
        if isinstance(image.get("b64_json"), str):
            images.append({"b64_json": image["b64_json"]})
        elif isinstance(image.get("url"), str):
            images.append({"b64_json": await download_provider_image(image["url"])})
    if not images:
        raise HTTPException(502, "模型没有返回有效图片")
    return {"data": images}

async def resolve_apimart_result(client: httpx.AsyncClient, base: str, key: str, submission: dict) -> dict:
    """Poll only the task just submitted by this authenticated request."""
    entries = submission.get("data") or []
    if not isinstance(entries, list) or not entries or not isinstance(entries[0], dict):
        raise HTTPException(502, "模型未返回图片或任务")
    task_id = entries[0].get("task_id")
    if not task_id:
        return await inline_provider_images(submission)
    if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,160}", task_id):
        raise HTTPException(502, "模型任务标识无效")
    for attempt in range(100):
        if attempt:
            await asyncio.sleep(5)
        response = await client.get(base + "/tasks/" + task_id, headers={"Authorization": "Bearer " + key})
        if response.status_code != 200:
            raise HTTPException(502, "模型任务查询失败")
        if len(response.content) > 2 * 1024 * 1024:
            raise HTTPException(502, "模型任务响应过大")
        try:
            data = response.json().get("data") or {}
            status = data.get("status")
        except (ValueError, AttributeError):
            raise HTTPException(502, "模型任务响应无效")
        if status in {"failed", "error", "cancelled"}:
            raise HTTPException(502, "模型生成任务失败，请检查服务额度或重试")
        if status == "completed":
            images = []
            for image in (data.get("result") or {}).get("images") or []:
                if not isinstance(image, dict):
                    continue
                urls = image.get("url")
                for url in urls if isinstance(urls, list) else [urls]:
                    if isinstance(url, str) and url.startswith("https://"):
                        images.append({"url": url})
                if isinstance(image.get("b64_json"), str):
                    images.append({"b64_json": image["b64_json"]})
            if not images:
                raise HTTPException(502, "模型任务完成但没有图片")
            return await inline_provider_images({"data": images})
    raise HTTPException(504, "模型生成超时，请稍后重试")

@router.get("/app/{asset:path}")
def app_asset(asset: str, user: dict = Depends(require_user_info)):
    root = APP_ROOT.resolve()
    target = (root / (asset or "index.html")).resolve()
    if not target.is_relative_to(root):
        raise HTTPException(404)
    if not target.is_file():
        if Path(asset).suffix:
            raise HTTPException(404)
        target = root / "index.html"
    if not target.is_file():
        raise HTTPException(503, "生图工作室构建文件尚未安装")
    cache = "private, max-age=31536000, immutable" if asset.startswith("assets/") else "no-store"
    return FileResponse(target, headers={"Cache-Control": cache, "X-Content-Type-Options": "nosniff"})
