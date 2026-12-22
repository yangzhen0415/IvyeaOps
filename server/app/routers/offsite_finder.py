"""Amazon 站外反查：复用安装包中的检索、去重与评分逻辑。

不包含浏览器扩展或本机配对服务；由网站登录态鉴权，检索任务保存在进程内存中。
结果只是站外公开提及的线索，不等于确认竞品付费推广。
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator

from app.core.security import require_module

_VENDOR = Path(__file__).resolve().parents[3] / "vendor" / "amazon-offsite-finder"
if not (_VENDOR / "backend").is_dir():
    raise RuntimeError("站外反查组件缺失：vendor/amazon-offsite-finder/backend")
if str(_VENDOR) not in __import__("sys").path:
    __import__("sys").path.insert(0, str(_VENDOR))

from backend.core import merge_results, source_queries  # noqa: E402
from backend.identity import resolve_product  # noqa: E402
from backend.providers import Providers, now  # noqa: E402

router = APIRouter(prefix="/api/offsite-finder", tags=["offsite-finder"], dependencies=[Depends(require_module("offsite-finder"))])

_MAX_ACTIVE_PER_USER = 2
_MAX_TRACKED = 60
_MAX_AGE_MS = 3600_000
_tasks: dict[str, dict] = {}
_active: dict[str, set[str]] = {}
_providers: Providers | None = None
_lock = asyncio.Lock()


class Target(BaseModel):
    mode: Literal["product", "brand"] = "product"
    asin: str = Field(default="", max_length=10, pattern=r"^$|^[A-Z0-9]{10}$")
    title: str = Field(default="", max_length=500)
    brand: str = Field(default="", max_length=120)
    model: str = Field(default="", max_length=120)
    product_url: str = Field(default="", max_length=1000)
    domain: str = Field(default="", max_length=253, pattern=r"^$|^(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$")

    @model_validator(mode="after")
    def meaningful(self):
        fields = (self.asin, self.title, self.brand, self.model) if self.mode == "product" else (self.brand, self.domain)
        if not any(x.strip() for x in fields):
            raise ValueError("商品模式需要 ASIN/标题/品牌/型号；品牌模式需要品牌或域名")
        return self


class SearchRequest(BaseModel):
    target: Target
    providers: list[Literal["duckduckgo", "slickdeals"]] = Field(
        default_factory=lambda: ["duckduckgo", "slickdeals"], min_length=1, max_length=2
    )
    force_refresh: bool = False
    channels: list[Literal["deals", "reddit", "youtube", "tiktok", "media", "social"]] = Field(
        default_factory=lambda: ["deals", "reddit", "youtube", "tiktok", "media", "social"], max_length=6
    )
    depth: Literal["standard", "deep"] = "standard"


async def _client():
    global _providers
    async with _lock:
        if _providers is None:
            _providers = Providers()
        return _providers


async def close_offsite_providers():
    global _providers
    async with _lock:
        if _providers is not None:
            await _providers.close()
            _providers = None


def _prune():
    import time
    cutoff = time.time() * 1000 - _MAX_AGE_MS
    for task_id, task in list(_tasks.items()):
        if task["updated_at"] < cutoff and task["status"] not in ("queued", "running"):
            _tasks.pop(task_id, None)
            owner = task["owner"]
            if owner in _active:
                _active[owner].discard(task_id)


def _response(task: dict):
    return {key: task[key] for key in (
        "id", "status", "target", "queries", "provider_runs", "results",
        "completed", "total", "identity_status", "identity_message", "error",
    ) if task.get(key) is not None}


async def _run(task_id: str, request: SearchRequest):
    task = _tasks[task_id]
    providers = await _client()
    target = request.target.model_dump()
    task["status"] = "running"
    try:
        if target["mode"] == "product" and target.get("asin") and not target.get("title"):
            task["identity_status"] = "resolving"
            identity = await resolve_product(providers.client, target["asin"])
            if identity["status"] == "success":
                for field in ("title", "brand", "model", "product_url"):
                    if not target.get(field):
                        target[field] = identity["product"].get(field, "")
                task["identity_status"] = "resolved"
            else:
                task["identity_status"] = "provided" if any(target.get(k) for k in ("brand", "model", "domain")) else "insufficient"
                task["identity_message"] = identity.get("message", "")
        task["target"] = target
        schedule = [(p, q) for p in dict.fromkeys(request.providers) for q in source_queries(p, target, request.channels, request.depth)]
        task["queries"] = list(dict.fromkeys(q for _, q in schedule))
        task["provider_runs"] = [{"provider": p, "query": q, "status": "not_executed"} for p, q in schedule]
        task["total"] = len(schedule)
        raw: list[dict] = []

        async def run_one(index: int, provider: str, query: str):
            if task_id not in _tasks:
                return
            task["provider_runs"][index]["status"] = "running"
            result = await providers.search(provider, query)
            if task_id not in _tasks:
                return
            task["provider_runs"][index] = result
            raw.extend(result["results"])
            task["results"] = merge_results(raw, target)
            task["completed"] += 1
            task["updated_at"] = now()

        work = [asyncio.create_task(run_one(i, p, q)) for i, (p, q) in enumerate(schedule)]
        try:
            await asyncio.wait_for(asyncio.gather(*work), timeout=60 if request.depth == "deep" else 30)
            statuses = [r["status"] for r in task["provider_runs"]]
            task["status"] = "completed" if all(s in ("success", "no_results") for s in statuses) else "partial"
        except asyncio.TimeoutError:
            task["status"] = "partial" if task["results"] else "failed"
            for run in task["provider_runs"]:
                if run["status"] in ("running", "not_executed"):
                    run.update(status="timeout", error_message="任务达到本次时间上限")
        finally:
            for child in work:
                child.cancel()
            await asyncio.gather(*work, return_exceptions=True)
    except asyncio.CancelledError:
        task["status"] = "cancelled"
    except Exception:
        task["status"] = "failed"
        task["error"] = "站外检索暂不可用，请稍后重试"
    finally:
        task["updated_at"] = now()


@router.get("/status")
async def status():
    return {"ready": True, "providers": [{"key": "duckduckgo", "label": "网页搜索"}, {"key": "slickdeals", "label": "Slickdeals"}]}


@router.post("/tasks", status_code=202)
async def create_task(request: SearchRequest, user: str = Depends(require_module("offsite-finder"))):
    import secrets
    _prune()
    active = {task_id for task_id in _active.get(user, set()) if _tasks.get(task_id, {}).get("status") in ("queued", "running")}
    _active[user] = active
    if len(active) >= _MAX_ACTIVE_PER_USER:
        raise HTTPException(429, "每位用户最多同时进行两个站外反查任务，请等待当前任务完成")
    task_id = secrets.token_hex(12)
    _tasks[task_id] = {
        "id": task_id, "owner": user, "status": "queued", "target": request.target.model_dump(),
        "queries": [], "provider_runs": [], "results": [], "completed": 0, "total": 0,
        "updated_at": now(),
    }
    _active.setdefault(user, set()).add(task_id)
    asyncio.create_task(_run(task_id, request))
    return {"id": task_id}


@router.get("/tasks/{task_id}")
async def get_task(task_id: str, user: str = Depends(require_module("offsite-finder"))):
    task = _tasks.get(task_id)
    if not task or task["owner"] != user:
        raise HTTPException(404, "站外反查任务不存在")
    return _response(task)


@router.delete("/tasks/{task_id}")
async def cancel_task(task_id: str, user: str = Depends(require_module("offsite-finder"))):
    task = _tasks.get(task_id)
    if not task or task["owner"] != user:
        raise HTTPException(404, "站外反查任务不存在")
    if task["status"] in ("queued", "running"):
        task["status"] = "cancelled"
        for run in task["provider_runs"]:
            if run["status"] in ("running", "not_executed"):
                run.update(status="not_executed", error_message="任务已取消")
    return _response(task)
