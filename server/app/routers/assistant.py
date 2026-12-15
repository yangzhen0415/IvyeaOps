"""任务台作图：文生图、改图、附图短句柄、会话文件取用。

只做 HTTP 这一层；任务、落盘、校验都在 ``app.services.assistant_media``
（2026-12-08 解耦整改，见 docs/decisions/0062）。生图账号只有一套，见 services/image_model.py。
"""
from __future__ import annotations

from typing import AsyncGenerator, List
import json
import httpx
from app.core.public_api import api_client

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel

from app.core.security import require_user
from app.services import assistant_media as media
from app.services.ai_synthesis_service import (
    ASSISTANT_PROVIDER_BASE, _apimart_base, _apimart_key, _deepseek_key, assistant_text_cfg,
)

router = APIRouter()


def _assistant_cfg() -> dict:
    """Return the user-configured AI-chat model, or {} to use the default chain."""
    return assistant_text_cfg()


class Msg(BaseModel):
    role: str
    content: str


class ChatReq(BaseModel):
    messages: List[Msg]


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


async def _deepseek_chat(messages: List[Msg]) -> AsyncGenerator[str, None]:
    key = _deepseek_key()
    if not key:
        raise RuntimeError("DeepSeek key 未配置")
    payload = {
        "model": "deepseek-chat",
        "messages": [{"role": m.role, "content": m.content} for m in messages],
        "stream": True,
        "max_tokens": 4096,
    }
    async with api_client(timeout=httpx.Timeout(300, connect=30)) as c:
        async with c.stream("POST", "https://api.deepseek.com/chat/completions",
                            json=payload, headers={"Authorization": f"Bearer {key}"}) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line.startswith("data:"):
                    continue
                raw = line[5:].strip()
                if raw == "[DONE]":
                    break
                try:
                    ev = json.loads(raw)
                except Exception:
                    continue
                choices = ev.get("choices", [])
                if choices:
                    t = choices[0].get("delta", {}).get("content", "")
                    if t:
                        yield t


async def _apimart_chat(messages: List[Msg]) -> AsyncGenerator[str, None]:
    key = _apimart_key()
    if not key:
        raise RuntimeError("Apimart key 未配置")
    system = " ".join(m.content for m in messages if m.role == "system")
    msgs = [{"role": m.role, "content": m.content} for m in messages if m.role in ("user", "assistant")]
    payload = {"model": "claude-sonnet-4-6", "max_tokens": 4096, "messages": msgs, "stream": True}
    if system:
        payload["system"] = system
    async with api_client(timeout=httpx.Timeout(300, connect=30)) as c:
        async with c.stream("POST", f"{_apimart_base()}/messages", json=payload,
                            headers={"Authorization": f"Bearer {key}", "anthropic-version": "2023-06-01"}) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line.startswith("data:"):
                    continue
                raw = line[5:].strip()
                try:
                    ev = json.loads(raw)
                except Exception:
                    continue
                if ev.get("type") == "content_block_delta":
                    t = ev.get("delta", {}).get("text", "")
                    if t:
                        yield t


async def _configured_chat(cfg: dict, messages: List[Msg]) -> AsyncGenerator[str, None]:
    """Stream from a user-configured OpenAI-compatible chat endpoint."""
    provider = cfg["provider"]
    key = cfg["api_key"]
    if not key:
        raise RuntimeError(f"{provider} key 未配置")
    if provider == "anthropic":
        # Anthropic-native API (messages endpoint)
        base = cfg["base_url"] or "https://api.anthropic.com/v1"
        system = " ".join(m.content for m in messages if m.role == "system")
        msgs = [{"role": m.role, "content": m.content} for m in messages if m.role in ("user", "assistant")]
        payload = {"model": cfg["model"] or "claude-sonnet-4-6", "max_tokens": 4096, "messages": msgs, "stream": True}
        if system:
            payload["system"] = system
        async with api_client(timeout=httpx.Timeout(300, connect=30)) as c:
            async with c.stream("POST", f"{base}/messages", json=payload,
                                headers={"Authorization": f"Bearer {key}", "anthropic-version": "2023-06-01"}) as r:
                r.raise_for_status()
                async for line in r.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    try:
                        ev = json.loads(line[5:].strip())
                    except Exception:
                        continue
                    if ev.get("type") == "content_block_delta":
                        t = ev.get("delta", {}).get("text", "")
                        if t:
                            yield t
        return
    # OpenAI-compatible (deepseek/openai/openrouter/groq/together/xiaomi/kimi/custom)
    base = cfg["base_url"] or ASSISTANT_PROVIDER_BASE.get(provider, "")
    if not base:
        raise RuntimeError(f"{provider} 需要填写 Base URL")
    payload = {
        "model": cfg["model"] or "",
        "messages": [{"role": m.role, "content": m.content} for m in messages],
        "stream": True, "max_tokens": 4096,
    }
    async with api_client(timeout=httpx.Timeout(300, connect=30)) as c:
        async with c.stream("POST", f"{base.rstrip('/')}/chat/completions",
                            json=payload, headers={"Authorization": f"Bearer {key}"}) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line.startswith("data:"):
                    continue
                raw = line[5:].strip()
                if raw == "[DONE]":
                    break
                try:
                    ev = json.loads(raw)
                except Exception:
                    continue
                choices = ev.get("choices", [])
                if choices:
                    t = choices[0].get("delta", {}).get("content", "")
                    if t:
                        yield t


@router.post("/chat")
async def chat(req: ChatReq, _user: str = Depends(require_user)) -> StreamingResponse:
    if not req.messages:
        raise HTTPException(400, "messages cannot be empty")

    cfg = _assistant_cfg()

    async def gen() -> AsyncGenerator[str, None]:
        # User-configured model takes priority; no silent fallback so the user
        # sees real errors from their chosen provider.
        if cfg:
            provider = cfg["provider"]
            try:
                got = False
                async for t in _configured_chat(cfg, req.messages):
                    got = True
                    yield _sse({"type": "token", "text": t, "provider": provider})
                if got:
                    yield _sse({"type": "done", "provider": provider})
                    return
            except Exception as e:
                yield _sse({"type": "error", "detail": f"{provider}: {e}"})
                return

        # No explicit config → default deepseek → apimart chain.
        last_err = None
        for provider, fn in (("deepseek", _deepseek_chat), ("apimart", _apimart_chat)):
            got = False
            try:
                async for t in fn(req.messages):
                    got = True
                    yield _sse({"type": "token", "text": t, "provider": provider})
                if got:
                    yield _sse({"type": "done", "provider": provider})
                    return
            except Exception as e:
                last_err = f"{provider}: {e}"
                continue
        yield _sse({"type": "error", "detail": last_err or "无可用 AI（请在系统配置中填 DeepSeek 或 Apimart key）"})

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


class ImageReq(BaseModel):
    prompt: str
    size: str = "1024x1024"
    n: int = 1
    # Optional source image(s) for image-to-image editing. Accepts http(s) URLs or
    # base64 data URLs (data:image/...;base64,...). When present, the model edits
    # the given image instead of generating from scratch.
    image_urls: List[str] | None = None


@router.post("/image")
async def image_submit(req: ImageReq, _user: str = Depends(require_user)) -> dict:
    """Submit an image job (async). Returns a task_id the client polls via
    /image/status. With a source image -> true editing (/images/edits, run as a
    background job); otherwise text-to-image (/images/generations)."""
    return await media.submit_image(req.prompt, req.size, req.n, req.image_urls)


class ImageRefReq(BaseModel):
    """任务台把一张附图换成短句柄。data_url 只接受 data:image/...;base64,..."""
    data_url: str


@router.post("/image/ref")
def image_ref(req: ImageRefReq, _user: str = Depends(require_user)) -> dict:
    """把一张 data URL 附图落盘，返回 `ivyea-ref://<id>` 句柄。"""
    return media.store_ref(req.data_url)


@router.get("/image/ref/{ref_id}")
def image_ref_file(ref_id: str, _user: str = Depends(require_user)) -> FileResponse:
    """按句柄取回原图 —— 会话记录里那张缩略图就是从这里来的。"""
    path, mime = media.ref_image(ref_id)
    return FileResponse(path, media_type=mime)


@router.get("/session-file/{name}")
def session_file_download(name: str, filename: str = "",
                          _user: str = Depends(require_user)) -> FileResponse:
    """把当初传的那份原件下回来。

    **一律强制下载，绝不 inline 渲染**（理由见 assistant_media.session_file_download）。
    """
    path, shown = media.session_file_download(name, filename)
    return FileResponse(path, media_type="application/octet-stream", filename=shown)


@router.get("/session-image/{name}")
def session_image_file(name: str, _user: str = Depends(require_user)) -> FileResponse:
    """取回 agent 夹在回答里的那张图。"""
    path, mime = media.session_image(name)
    return FileResponse(path, media_type=mime)


@router.get("/image/status")
async def image_status(task_id: str, _user: str = Depends(require_user)) -> dict:
    return await media.image_status(task_id)


@router.get("/status")
def status(_user: str = Depends(require_user)) -> dict:
    cfg = _assistant_cfg()
    return {"image_ready": media.image_ready(), "deepseek": bool(_deepseek_key()),
            "chat_configured": bool(cfg.get("api_key")), "chat_provider": cfg.get("provider", "")}
