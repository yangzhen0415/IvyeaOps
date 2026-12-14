"""Account-owned credentials. Never accepts an owner id or returns raw secrets."""
from __future__ import annotations

import json
import os
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core import hub_settings as hs
from app.core.security import connection_owner
from app.core.video_config import video_base, video_config
from app.core import audit
from app.core.public_api import validate_base, api_client

router = APIRouter(prefix="/connections", dependencies=[Depends(connection_owner)])
FIELDS = {
    "video_api_key", "video_base_url", "video_model",
    "assistant_provider", "assistant_model", "assistant_base_url", "assistant_api_key",
    "image_model", "image_base_url", "image_api_key", "apimart_key", "apimart_base",
    "deepseek_api_key", "openai_api_key", "sorftime_key", "sif_key", "sellersprite_key", "ruiguan_token",
}
SECRETS = {k for k in FIELDS if k.endswith(("_key", "_token"))}
LX_FIELDS = {"lingxing_openapi_appid", "lingxing_openapi_secret"}
MAIL_FIELDS = {"mail_address", "mail_password"}
SECRETS.update({"lingxing_openapi_secret", "mail_password"})


def _allowed():
    from app.core.security import current_user
    keys = set(FIELDS)
    if hs.personal_context():
        grants = set(current_user.get().get("permissions") or [])
        if grants & {"bi", "store"}:
            keys.update(LX_FIELDS)
        if "inbox" in grants:
            keys.update(MAIL_FIELDS)
    return keys


def _business_settings(changes):
    for group, name, secret in (
        (LX_FIELDS, "lingxing_openapi_appid", "lingxing_openapi_secret"),
        (MAIL_FIELDS, "mail_address", "mail_password"),
    ):
        if not group.intersection(changes):
            continue
        if changes.get(secret) == "":
            changes[name] = ""
            continue
        cfg = hs.load()
        account = changes.get(name, cfg.get(name, ""))
        if not account or not changes.get(secret, cfg.get(secret)) or (
            cfg.get(name) != account and not changes.get(secret)
        ):
            raise HTTPException(422, "请同时填写账号和对应凭证。更换账号时请重新填写凭证。")
        if group == LX_FIELDS:
            if len(account) > 128 or not account.isascii() or not account.isprintable():
                raise HTTPException(422, "领星 App ID 格式不正确")
            from app.services import lingxing_service
            lingxing_service.init_db()
        else:
            from app.services import mail_providers
            if len(account) > 254 or account.count("@") != 1 or any(ch.isspace() for ch in account):
                raise HTTPException(422, "请输入有效的邮箱地址")
            provider = mail_providers.detect(account, mx=[])
            if not provider.get("imap_host") or not provider.get("smtp_host"):
                raise HTTPException(422, "请使用可自动识别的邮箱，如 QQ、163 或 Gmail。")
    if LX_FIELDS.intersection(changes):
        changes["lingxing_enabled"] = changes.get("lingxing_openapi_secret") != ""
        if not changes["lingxing_enabled"]:
            changes["bi_sync_enabled"] = False



class Changes(BaseModel):
    settings: dict[str, str] = Field(default_factory=dict)
    clear: list[str] = Field(default_factory=list)


def public_settings():
    cfg = hs.load()
    allowed = _allowed()
    return {
        "settings": {k: cfg.get(k, "") for k in allowed - SECRETS},
        "configured": {k: bool(hs.get(k)) for k in SECRETS & allowed},
        "scope": "personal" if hs.personal_context() else "admin",
    }


@router.get("")
def read():
    return public_settings()


@router.patch("")
def update(body: Changes):
    video_fields = (set(body.settings) | set(body.clear)) & {"video_base_url", "video_api_key", "video_model"}
    try:
        return _save_connections(body, video_fields)
    except HTTPException as exc:
        if video_fields:
            audit.record("settings", "video_save_failed", outcome="error",
                         target=",".join(sorted(video_fields)),
                         detail={"status": exc.status_code, "reason": exc.detail})
        raise


def _save_connections(body: Changes, video_fields: set[str]):
    if (set(body.settings) | set(body.clear)) - _allowed():
        raise HTTPException(422, "包含不支持的配置项")
    if set(body.clear) - SECRETS:
        raise HTTPException(422, "只能清除凭证字段")
    changes = {}
    for name, value in body.settings.items():
        value = value.strip()
        if len(value) > 4096:
            raise HTTPException(422, "配置内容过长")
        if name == "video_base_url":
            value = video_base(value)
        elif name.endswith(("_url", "_base")) and value:
            value = validate_base(value)
        if name == "video_api_key" and value:
            if not value.isascii() or not value.isprintable() or " " in value or value.startswith(("enc:", "http:", "https:")):
                raise HTTPException(422, "请仅粘贴百炼 API Key，不要包含地址、空格或 Bearer 前缀。")
            if name in body.clear:
                raise HTTPException(422, "请先取消清除，再保存新的视频 Key。")
        if name == "video_model" and value and value not in {"wan2.6-t2v", "wan2.6-i2v"}:
            raise HTTPException(422, "请选择受支持的通义万相视频模型")
        # A blank password input means keep; clearing is explicit.
        if name not in SECRETS or value:
            changes[name] = value
    changes.update({k: "" for k in body.clear})
    _business_settings(changes)
    if video_fields and "video_api_key" not in body.clear:
        if not changes.get("video_api_key") and not hs.get("video_api_key"):
            raise HTTPException(422, "还没有填写视频 Key，请粘贴百炼 API Key 后保存。")
        if "video_base_url" not in changes:
            video_base(hs.get("video_base_url") or "", stored=True)
    hs.save(changes)
    if video_fields:
        # Read through the same path as the video job, not the in-memory draft.
        base, key = video_config()
        if key != changes.get("video_api_key", key) or base != changes.get("video_base_url", base):
            raise HTTPException(500, "无法确认视频配置已写入当前账号，请重新保存。")
    return public_settings()


def _rpc_result(response: httpx.Response):
    response.raise_for_status()
    try:
        result = response.json()
    except ValueError:
        events = [line[5:].strip() for line in response.text.splitlines() if line.startswith("data:")]
        result = next((json.loads(s) for s in reversed(events) if s.startswith("{")), {})
    if "error" in result:
        raise ValueError("MCP rejected request")
    return result.get("result", {})


@router.post("/test/{kind}")
async def test(kind: str):
    """Read-only credential probes; no generation, tool execution or CLI sync."""
    if kind not in {"text", "image", "sorftime", "sif"}:
        raise HTTPException(422, "此连接暂不支持在线测试")
    try:
        async with api_client(timeout=20, follow_redirects=False, trust_env=False) as client:
            if kind in {"sorftime", "sif"}:
                key = str(hs.get(kind + "_key") or "")
                if not key:
                    raise HTTPException(400, "请先保存自己的 Key")
                url = "https://mcp.sorftime.com" if kind == "sorftime" else "https://mcp.sif.com/mcp"
                headers = {"Accept": "application/json, text/event-stream"}
                params = {"key": key} if kind == "sorftime" else None
                if kind == "sif":
                    headers["Authorization"] = "Bearer " + key
                resp = await client.post(url, params=params, headers=headers, json={
                    "jsonrpc": "2.0", "id": 1, "method": "initialize",
                    "params": {"protocolVersion": "2024-11-05", "capabilities": {},
                               "clientInfo": {"name": "MarkWorkbench", "version": "1.0"}},
                })
                initialized = _rpc_result(resp)
                if not initialized.get("protocolVersion"):
                    raise ValueError("Invalid initialize response")
                if resp.headers.get("mcp-session-id"):
                    headers["Mcp-Session-Id"] = resp.headers["mcp-session-id"]
                headers["MCP-Protocol-Version"] = initialized["protocolVersion"]
                notification = await client.post(url, params=params, headers=headers,
                    json={"jsonrpc": "2.0", "method": "notifications/initialized"})
                notification.raise_for_status()
                result = _rpc_result(await client.post(url, params=params, headers=headers,
                    json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}))
                if not isinstance(result.get("tools"), list):
                    raise ValueError("Invalid tools response")
                return {"ok": True, "detail": f"MCP 握手成功，当前页返回 {len(result['tools'])} 个工具"}
            from app.services.ai_synthesis_service import ASSISTANT_PROVIDER_BASE
            prefix = "assistant" if kind == "text" else "image"
            provider = str(hs.get("assistant_provider") or "openai")
            key = hs.get(prefix + "_api_key") or (hs.get("apimart_key") if kind == "image" else "")
            base = hs.get(prefix + "_base_url") or (
                hs.get("apimart_base") if kind == "image" else ASSISTANT_PROVIDER_BASE.get(provider, "https://api.anthropic.com/v1" if provider == "anthropic" else ""))
            if not key or not base:
                raise HTTPException(400, "请先保存 Key 和接口地址／服务商")
            headers = {"Authorization": "Bearer " + str(key)}
            if kind == "text" and provider == "anthropic":
                headers = {"x-api-key": str(key), "anthropic-version": "2023-06-01"}
            resp = await client.get(str(base).rstrip("/") + "/models", headers=headers)
            resp.raise_for_status()
            data = resp.json()
            if not isinstance(data.get("data"), list):
                raise ValueError("Not a model listing")
            return {"ok": True, "detail": f"模型列表可访问，返回 {len(data['data'])} 个模型；未执行生成任务"}
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        # Never return request URLs, headers, upstream response bodies or keys.
        raise HTTPException(400, f"上游返回 HTTP {exc.response.status_code}；请检查权限、地址及 Key") from None
    except Exception:
        raise HTTPException(400, "连接测试未通过：请检查网络、凭证及接口协议；未执行生成任务") from None
