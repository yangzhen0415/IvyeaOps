"""Session-based developer console and bearer-token text API."""
import hashlib
import os
import secrets
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from app.core.config import settings
from app.core.security import ADMIN_ID, require_module, require_user_info
from app.services import users_service

console = APIRouter(dependencies=[Depends(require_module("developer-api"))])
gateway = APIRouter()
bearer = HTTPBearer(auto_error=False)
DAILY_LIMIT = 20


def upstream():
    base = os.getenv("IVYEA_API_UPSTREAM_URL", "").strip().rstrip("/")
    key = os.getenv("IVYEA_API_UPSTREAM_KEY", "").strip()
    models = list(dict.fromkeys(os.getenv("IVYEA_API_MODELS", "").replace(",", " ").split()))
    return base, key, models if base.startswith("https://") and key else []


def connect():
    db = sqlite3.connect(settings.data_dir / "developer_api.sqlite3", timeout=10)
    db.execute("""
        CREATE TABLE IF NOT EXISTS api_keys (
            owner TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, prefix TEXT NOT NULL
        )
    """)
    db.execute("""
        CREATE TABLE IF NOT EXISTS daily_usage (
            owner TEXT NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL,
            PRIMARY KEY (owner, day)
        )
    """)
    return db


def digest(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


@console.get("")
def overview(response: Response, user: dict = Depends(require_user_info)):
    response.headers["Cache-Control"] = "no-store"
    with closing(connect()) as db:
        row = db.execute("SELECT prefix FROM api_keys WHERE owner = ?", (str(user["id"]),)).fetchone()
    return {"key_prefix": row[0] if row else None, "models": upstream()[2], "daily_limit": DAILY_LIMIT}


@console.post("/key")
def create_key(response: Response, user: dict = Depends(require_user_info)):
    response.headers["Cache-Control"] = "no-store"
    key = "ivyea_" + secrets.token_urlsafe(32)
    with closing(connect()) as db, db:
        db.execute(
            "INSERT OR REPLACE INTO api_keys(owner, digest, prefix) VALUES(?, ?, ?)",
            (str(user["id"]), digest(key), key[:14]),
        )
    return {"key": key, "key_prefix": key[:14]}


@console.delete("/key", status_code=204)
def revoke_key(user: dict = Depends(require_user_info)):
    with closing(connect()) as db, db:
        db.execute("DELETE FROM api_keys WHERE owner = ?", (str(user["id"]),))


def api_user(credentials: HTTPAuthorizationCredentials | None = Depends(bearer)) -> str:
    if credentials and credentials.credentials.startswith("ivyea_"):
        with closing(connect()) as db:
            row = db.execute("SELECT owner FROM api_keys WHERE digest = ?", (digest(credentials.credentials),)).fetchone()
        if row:
            owner = row[0]
            if owner == ADMIN_ID:
                return owner
            user = users_service.get_by_id(int(owner))
            if user and user["status"] == "active" and "developer-api" in user.get("permissions", []):
                return owner
    raise HTTPException(401, "API Key 无效或账号未获授权", headers={"WWW-Authenticate": "Bearer"})


@gateway.get("/models")
def list_models(_owner: str = Depends(api_user)):
    return {"object": "list", "data": [
        {"id": model, "object": "model", "created": 0, "owned_by": "ivyeaops"}
        for model in upstream()[2]
    ]}


class Message(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(max_length=4000)


class ChatRequest(BaseModel):
    model: str = Field(max_length=200)
    messages: list[Message] = Field(min_length=1, max_length=12)
    max_tokens: int = Field(default=512, ge=1, le=1024)
    stream: Literal[False] = False


def reserve_request(owner: str):
    today = datetime.now(timezone.utc).date().isoformat()
    with closing(connect()) as db, db:
        cursor = db.execute("""
            INSERT INTO daily_usage(owner, day, requests) VALUES(?, ?, 1)
            ON CONFLICT(owner, day) DO UPDATE SET requests = requests + 1
            WHERE requests < ?
        """, (owner, today, DAILY_LIMIT))
        if cursor.rowcount != 1:
            raise HTTPException(429, "今日调用次数已用完")


@gateway.post("/chat/completions")
async def chat(body: ChatRequest, owner: str = Depends(api_user)):
    base, key, models = upstream()
    if not models:
        raise HTTPException(503, "模型服务尚未配置")
    if body.model not in models:
        raise HTTPException(400, "模型不可用")
    if sum(len(message.content) for message in body.messages) > 12000:
        raise HTTPException(400, "消息内容总长度不能超过 12000 字符")
    reserve_request(owner)
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            result = await client.post(
                base + "/chat/completions",
                json=body.model_dump(),
                headers={"Authorization": f"Bearer {key}"},
            )
            result.raise_for_status()
            payload = result.json()
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "上游模型调用失败") from None
    return JSONResponse(payload, headers={"Cache-Control": "no-store"})
