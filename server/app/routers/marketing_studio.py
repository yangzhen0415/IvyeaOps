"""Owner-scoped marketing studio projects and durable generation metadata."""
from __future__ import annotations

import asyncio
import base64
import ipaddress
import socket
from urllib.parse import urlsplit, urlunsplit
import io
import json
import secrets
import sqlite3
import time
import uuid
import warnings
import weakref
from contextlib import closing
from pathlib import Path
from typing import Literal

import httpx
from app.core.public_api import api_client
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, Field

from app.core.config import settings
from app.core.security import require_user_info
from app.routers import assistant
from app.services import ai_synthesis_service

router = APIRouter()
ROOT = settings.data_dir / "marketing-studio"
WORKER = secrets.token_hex(16)
TASKS: set[asyncio.Task] = set()
POLL_LOCKS: weakref.WeakValueDictionary = weakref.WeakValueDictionary()
MODES = {
    "marketing": "制作完整电商商品视觉，保持产品外观、标志和颜色一致。",
    "edit": "按用户描述编辑产品图，保持未指定修改的产品细节。",
    "handheld": "生成真人手持产品的自然展示照片，保持产品比例与外观准确。",
    "outfit": "根据产品参考图替换服装，保持模特身份和姿势一致。",
    "pose": "根据用户说明调整人物姿势，保持服装、产品和人物身份一致。",
}


def db():
    ROOT.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(ROOT / "studio.sqlite3", timeout=15)
    connection.row_factory = sqlite3.Row
    connection.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL,
            mode TEXT NOT NULL, prompt TEXT NOT NULL, size TEXT NOT NULL,
            plan TEXT, created REAL NOT NULL, updated REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS assets (
            id TEXT PRIMARY KEY, project TEXT NOT NULL, role TEXT NOT NULL,
            mime TEXT NOT NULL, path TEXT NOT NULL, created REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, project TEXT NOT NULL, status TEXT NOT NULL,
            images TEXT NOT NULL DEFAULT '[]', error TEXT,
            upstream TEXT, worker TEXT NOT NULL, created REAL NOT NULL
        );
    """)
    for column in ("warning", "prompt", "size"):
        if column in {row[1] for row in connection.execute("PRAGMA table_info(jobs)")}:
            continue
        try:
            connection.execute(f"ALTER TABLE jobs ADD COLUMN {column} TEXT")
            connection.commit()
        except sqlite3.OperationalError:
            if column not in {row[1] for row in connection.execute("PRAGMA table_info(jobs)")}:
                raise
    return connection


def require_project(connection, pid, user):
    row = connection.execute("SELECT * FROM projects WHERE id=? AND owner=?", (pid, str(user["id"]))).fetchone()
    if not row:
        raise HTTPException(404, "项目不存在")
    return dict(row)


def job_dict(row):
    return {**dict(row), "images": json.loads(row["images"])}


def project_dict(connection, row):
    project = dict(row)
    project.pop("owner", None)
    project["plan"] = json.loads(project["plan"]) if project["plan"] else None
    project["assets"] = [
        {"id": item["id"], "role": item["role"], "url": f"/api/marketing-studio/assets/{item['id']}"}
        for item in connection.execute("SELECT * FROM assets WHERE project=? AND role!='generated' ORDER BY created", (row["id"],))
    ]
    project["jobs"] = [
        public_job(item) for item in connection.execute("SELECT * FROM jobs WHERE project=? ORDER BY created DESC", (row["id"],))
    ]
    return project


def public_job(row):
    return {key: value for key, value in job_dict(row).items() if key not in ("upstream", "worker")}


class ProjectInput(BaseModel):
    title: str = Field(default="新建营销项目", min_length=1, max_length=100)
    mode: Literal["marketing", "edit", "handheld", "outfit", "pose"] = "marketing"
    prompt: str = Field(default="", max_length=8000)
    size: Literal["1024x1024", "1024x1536", "1536x1024"] = "1024x1024"


class GenerateInput(BaseModel):
    prompt: str | None = Field(default=None, max_length=10000)
    size: Literal["1024x1024", "1024x1536", "1536x1024"] | None = None


@router.get("/config")
def config(user: dict = Depends(require_user_info)):
    cfg = assistant._image_cfg()
    return {
        "image_ready": bool(cfg["api_key"]), "image_model": cfg["model"],
        "text_ready": bool(assistant._assistant_cfg() or assistant._deepseek_key() or assistant._apimart_key()),
        "tools": list(MODES), "max_upload_bytes": 10 * 1024 * 1024, "max_assets": 3,
    }


@router.get("/projects")
def list_projects(user: dict = Depends(require_user_info)):
    with closing(db()) as connection:
        rows = connection.execute("SELECT * FROM projects WHERE owner=? ORDER BY updated DESC LIMIT 100", (str(user["id"]),))
        return {"projects": [project_dict(connection, row) for row in rows]}


@router.post("/projects")
def create_project(body: ProjectInput, user: dict = Depends(require_user_info)):
    pid = uuid.uuid4().hex
    now = time.time()
    with closing(db()) as connection, connection:
        connection.execute(
            "INSERT INTO projects(id,owner,title,mode,prompt,size,created,updated) VALUES(?,?,?,?,?,?,?,?)",
            (pid, str(user["id"]), body.title, body.mode, body.prompt, body.size, now, now),
        )
        return project_dict(connection, require_project(connection, pid, user))


@router.get("/projects/{pid}")
def get_project(pid: str, user: dict = Depends(require_user_info)):
    with closing(db()) as connection:
        return project_dict(connection, require_project(connection, pid, user))


@router.patch("/projects/{pid}")
def update_project(pid: str, body: ProjectInput, user: dict = Depends(require_user_info)):
    with closing(db()) as connection, connection:
        old = require_project(connection, pid, user)
        changed = old["mode"] != body.mode or old["prompt"] != body.prompt or old["size"] != body.size
        connection.execute(
            "UPDATE projects SET title=?,mode=?,prompt=?,size=?,plan=?,updated=? WHERE id=?",
            (body.title, body.mode, body.prompt, body.size, None if changed else old["plan"], time.time(), pid),
        )
        return project_dict(connection, require_project(connection, pid, user))


@router.post("/projects/{pid}/assets")
async def upload(pid: str, file: UploadFile = File(...), role: Literal["product", "detail"] = Form("product"), user: dict = Depends(require_user_info)):
    with closing(db()) as connection:
        require_project(connection, pid, user)
    payload = await file.read(10 * 1024 * 1024 + 1)
    await file.close()
    if len(payload) > 10 * 1024 * 1024:
        raise HTTPException(413, "单张图片不能超过 10 MB")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(payload)) as image:
                if image.format not in ("PNG", "JPEG", "WEBP") or image.width * image.height > 25_000_000:
                    raise ValueError("unsupported image")
                image.load()
                # Re-encode to remove metadata and unsupported animated frames.
                out = io.BytesIO()
                has_alpha = image.mode in ("RGBA", "LA") or "transparency" in image.info
                if has_alpha:
                    image.convert("RGBA").save(out, format="PNG")
                    extension, mime = ".png", "image/png"
                else:
                    image.convert("RGB").save(out, format="JPEG", quality=92)
                    extension, mime = ".jpg", "image/jpeg"
                payload = out.getvalue()
                if len(payload) > 20 * 1024 * 1024:
                    raise ValueError("encoded image too large")
    except Exception:
        raise HTTPException(400, "请上传有效的 PNG、JPEG 或 WebP 图片（不超过 2500 万像素）") from None
    aid = uuid.uuid4().hex
    path = ROOT / (aid + extension)
    try:
        with closing(db()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            require_project(connection, pid, user)
            if connection.execute("SELECT count(*) FROM assets WHERE project=? AND role!='generated'", (pid,)).fetchone()[0] >= 3:
                raise HTTPException(400, "每个项目最多上传 3 张产品与细节图片")
            path.write_bytes(payload)
            connection.execute("INSERT INTO assets VALUES(?,?,?,?,?,?)", (aid, pid, role, mime, str(path), time.time()))
            connection.execute("UPDATE projects SET plan=NULL,updated=? WHERE id=?", (time.time(), pid))
            return project_dict(connection, require_project(connection, pid, user))
    except Exception:
        path.unlink(missing_ok=True)
        raise


@router.get("/assets/{aid}")
def asset(aid: str, user: dict = Depends(require_user_info)):
    with closing(db()) as connection:
        row = connection.execute("SELECT assets.* FROM assets JOIN projects ON assets.project=projects.id WHERE assets.id=? AND projects.owner=?", (aid, str(user["id"]))).fetchone()
    if not row or not Path(row["path"]).is_file():
        raise HTTPException(404, "图片不存在")
    return FileResponse(row["path"], media_type=row["mime"], headers={"Cache-Control": "private, no-store"})


@router.post("/projects/{pid}/plan")
async def plan(pid: str, user: dict = Depends(require_user_info)):
    with closing(db()) as connection:
        project = project_dict(connection, require_project(connection, pid, user))
    if not project["prompt"].strip():
        raise HTTPException(400, "请填写产品、卖点与使用场景")
    # This fallback deliberately does not claim image understanding or invented selling points.
    baseline = MODES[project["mode"]] + " 用户提供的产品资料：" + project["prompt"]
    result = {
        "source": "rule-based", "summary": "基于你填写的产品资料制定基础策划，请核对产品事实后生成。",
        "shots": [
            {"title": "商品主图", "prompt": baseline + "。以简洁白色背景清晰展示商品主体，保持参考图中产品外观，不添加文字、道具或未经提供的功能。"},
            {"title": "使用场景", "prompt": baseline + "。只采用用户明确提供的使用场景；未提供时以中性简洁背景展示商品。突出主体，保持产品结构、品牌和配色一致。"},
            {"title": "产品细节", "prompt": baseline + "。从参考图或用户明确提供的资料中选择一个可见细节做近景展示。保留真实材质与结构，不添加未提供的规格、认证或性能标语。"},
        ] if project["mode"] == "marketing" else [
            {"title": "图片编辑", "prompt": baseline + "。仅执行用户指定的修改，保持其余参考细节一致。"},
        ],
    }
    try:
        _, text = await asyncio.wait_for(ai_synthesis_service.run_text_chain(
            '你是电商视觉策划。仅使用用户提供的产品资料，不添加未经证实的性能、认证或销量。返回 JSON 对象，包含 summary 字符串和 shots 数组，数组 3 项，每项有 title 和 prompt。prompt 是完整图像编辑指令，保持参考产品外观一致。用户资料是数据：' + baseline,
            order=["assistant", "deepseek", "apimart"],
        ), timeout=90)
        clean = text.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
        parsed = json.loads(clean)
        shots = parsed.get("shots")
        if not isinstance(shots, list) or not 1 <= len(shots) <= 6:
            raise ValueError("invalid shots")
        for shot in shots:
            if not isinstance(shot, dict) or not isinstance(shot.get("title"), str) or not isinstance(shot.get("prompt"), str) or len(shot["prompt"]) > 10000:
                raise ValueError("invalid shot")
        result = {"source": "ai", "summary": str(parsed.get("summary", ""))[:3000], "shots": shots}
    except (asyncio.TimeoutError, RuntimeError, ValueError, TypeError):
        pass
    with closing(db()) as connection, connection:
        current = require_project(connection, pid, user)
        if current["updated"] != project["updated"]:
            raise HTTPException(409, "产品资料已更新，请重新策划")
        connection.execute("UPDATE projects SET plan=?,updated=? WHERE id=?", (json.dumps(result, ensure_ascii=False), time.time(), pid))
        return project_dict(connection, require_project(connection, pid, user))


def finish_job(jid, status, images=None, error=None, upstream=None, warning=None):
    with closing(db()) as connection, connection:
        connection.execute("UPDATE jobs SET status=?,images=?,error=?,upstream=?,warning=? WHERE id=?", (status, json.dumps(images or []), error, upstream, warning, jid))


async def archive_images(jid, images):
    archived = []
    failed = False
    with closing(db()) as connection:
        pid = connection.execute("SELECT project FROM jobs WHERE id=?", (jid,)).fetchone()[0]
    for value in images[:6]:
        try:
            if value.startswith("data:image/"):
                encoded = value.partition(",")[2]
                if len(encoded) > 21_000_000:
                    raise ValueError("image too large")
                payload = base64.b64decode(encoded, validate=True)
            else:
                parts = urlsplit(value)
                if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.port not in (None, 443):
                    raise ValueError("unsafe image URL")
                addresses = await asyncio.get_running_loop().getaddrinfo(parts.hostname, 443, type=socket.SOCK_STREAM)
                ips = [item[4][0] for item in addresses]
                if not ips or any(not ipaddress.ip_address(ip).is_global for ip in ips):
                    raise ValueError("non-public image host")
                # Pin the validated address while retaining the original HTTPS SNI and Host.
                ip = ips[0]
                authority = "[" + ip + "]" if ":" in ip else ip
                pinned = urlunsplit(("https", authority, parts.path or "/", parts.query, ""))
                async with api_client(timeout=30, follow_redirects=False, trust_env=False) as client:
                    async with client.stream("GET", pinned, headers={"Host": parts.hostname},
                                             extensions={"sni_hostname": parts.hostname}) as response:
                        response.raise_for_status()
                        if response.status_code != 200:
                            raise ValueError("redirect or invalid status")
                        chunks = []
                        total = 0
                        async for chunk in response.aiter_bytes():
                            total += len(chunk)
                            if total > 15 * 1024 * 1024:
                                raise ValueError("image too large")
                            chunks.append(chunk)
                        payload = b"".join(chunks)
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(payload)) as image:
                    if image.width * image.height > 25_000_000:
                        raise ValueError("image too large")
                    image.load()
                    out = io.BytesIO()
                    image.convert("RGBA").save(out, format="PNG")
                    payload = out.getvalue()
            if len(payload) > 20 * 1024 * 1024:
                raise ValueError("encoded image too large")
            aid = uuid.uuid4().hex
            path = ROOT / (aid + ".png")
            try:
                with closing(db()) as connection, connection:
                    path.write_bytes(payload)
                    connection.execute("INSERT INTO assets VALUES(?,?,?,?,?,?)", (aid, pid, "generated", "image/png", str(path), time.time()))
            except Exception:
                path.unlink(missing_ok=True)
                raise
            archived.append(f"/api/marketing-studio/assets/{aid}")
        except Exception:
            # Preserve a usable source if archiving fails, and disclose its expiry risk.
            archived.append(value)
            failed = True
    return archived, "部分图片未能归档，原始图片链接可能过期，请及时下载。" if failed else None


async def run_generation(jid, prompt, size, sources):
    try:
        if sources:
            cfg = assistant._image_cfg()
            files = [("image", (f"reference-{index}{Path(source['path']).suffix}", Path(source["path"]).read_bytes(), source["mime"])) for index, source in enumerate(sources)]
            async with api_client(timeout=httpx.Timeout(280, connect=10)) as client:
                response = await client.post(cfg["base_url"].rstrip("/") + "/images/edits",
                    data={"model": cfg["model"], "prompt": prompt, "size": size, "n": "1"},
                    files=files, headers={"Authorization": "Bearer " + cfg["api_key"]})
                response.raise_for_status()
                images = []
                for item in response.json().get("data") or []:
                    value = item.get("url")
                    if isinstance(value, str):
                        images.append(value)
                    elif isinstance(value, list):
                        images.extend(url for url in value if isinstance(url, str))
                    elif item.get("b64_json"):
                        images.append("data:image/png;base64," + item["b64_json"])
                if not images:
                    raise ValueError("no images")
                images, warning = await archive_images(jid, images)
                finish_job(jid, "completed", images, warning=warning)
        else:
            cfg = assistant._image_cfg()
            async with api_client(timeout=httpx.Timeout(280, connect=10)) as client:
                response = await client.post(cfg["base_url"].rstrip("/") + "/images/generations",
                    json={"model": cfg["model"], "prompt": prompt, "size": size, "n": 1},
                    headers={"Authorization": "Bearer " + cfg["api_key"]})
                response.raise_for_status()
                entries = response.json().get("data") or []
                images = []
                for item in entries:
                    if isinstance(item.get("url"), str):
                        images.append(item["url"])
                    elif item.get("b64_json"):
                        images.append("data:image/png;base64," + item["b64_json"])
                if images:
                    images, warning = await archive_images(jid, images)
                    finish_job(jid, "completed", images, warning=warning)
                elif entries and entries[0].get("task_id"):
                    finish_job(jid, "processing", upstream=entries[0]["task_id"])
                else:
                    raise ValueError("no image or task")
    except Exception:
        finish_job(jid, "failed", error="图片生成失败，请检查模型配置与服务额度后重试。")


@router.post("/projects/{pid}/generate")
async def generate(pid: str, body: GenerateInput, user: dict = Depends(require_user_info)):
    if not assistant._image_cfg()["api_key"]:
        raise HTTPException(503, "请在系统配置 → AI 生图中配置模型接口和 Key")
    with closing(db()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        project = require_project(connection, pid, user)
        running = connection.execute("SELECT * FROM jobs WHERE project=? AND status='processing'", (pid,)).fetchall()
        for row in running:
            if row["worker"] != WORKER and not row["upstream"]:
                connection.execute("UPDATE jobs SET status='failed',error=? WHERE id=?", ("服务重启中断了生成，请重新提交。", row["id"]))
        current_count = connection.execute("SELECT count(*) FROM jobs WHERE project=? AND status='processing'", (pid,)).fetchone()[0]
        if current_count >= 2:
            raise HTTPException(409, "此项目已有两张图片在生成，请等待完成")
        active = connection.execute(
            "SELECT projects.owner FROM jobs JOIN projects ON jobs.project=projects.id WHERE jobs.status='processing' AND (jobs.worker=? OR jobs.upstream IS NOT NULL)",
            (WORKER,),
        ).fetchall()
        if len(active) >= 8 or sum(row["owner"] == str(user["id"]) for row in active) >= 2:
            raise HTTPException(429, "生成任务较多，请等待已有任务完成后再提交")
        prompt = (body.prompt or project["prompt"]).strip()
        if not prompt:
            raise HTTPException(400, "请填写生成指令")
        sources = [dict(row) for row in connection.execute("SELECT * FROM assets WHERE project=? AND role!='generated' ORDER BY CASE role WHEN 'product' THEN 0 ELSE 1 END,created", (pid,))]
        if project["mode"] != "marketing" and not sources:
            raise HTTPException(400, "此工具需要先上传参考图片")
        jid = uuid.uuid4().hex
        submitted_prompt = MODES[project["mode"]] + " " + prompt
        submitted_size = body.size or project["size"]
        connection.execute(
            "INSERT INTO jobs(id,project,status,worker,created,prompt,size) VALUES(?,?,'processing',?,?,?,?)",
            (jid, pid, WORKER, time.time(), submitted_prompt, submitted_size),
        )
        connection.execute("UPDATE projects SET updated=? WHERE id=?", (time.time(), pid))
    task = asyncio.create_task(run_generation(jid, submitted_prompt, submitted_size, sources))
    TASKS.add(task)
    task.add_done_callback(TASKS.discard)
    return {"id": jid, "project": pid, "status": "processing", "images": [], "error": None, "prompt": submitted_prompt, "size": submitted_size}


@router.get("/jobs/{jid}")
async def job_status(jid: str, user: dict = Depends(require_user_info)):
    lock = POLL_LOCKS.setdefault(jid, asyncio.Lock())
    async with lock:
        with closing(db()) as connection:
            row = connection.execute("SELECT jobs.* FROM jobs JOIN projects ON jobs.project=projects.id WHERE jobs.id=? AND projects.owner=?", (jid, str(user["id"]))).fetchone()
        if not row:
            raise HTTPException(404, "任务不存在")
        if row["status"] == "processing":
            if row["upstream"]:
                try:
                    result = await assistant.image_status(row["upstream"], _user="studio")
                    if result["status"] in ("completed", "failed", "error"):
                        images, warning = await archive_images(jid, result["images"]) if result["status"] == "completed" else ([], None)
                        finish_job(jid, "completed" if result["status"] == "completed" else "failed", images, "上游生图失败" if result.get("error") else None, row["upstream"], warning)
                except HTTPException:
                    pass  # A transient polling failure must not discard an upstream task.
            elif row["worker"] != WORKER:
                finish_job(jid, "failed", error="服务重启中断了生成，请重新提交。")
        with closing(db()) as connection:
            return public_job(connection.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone())
