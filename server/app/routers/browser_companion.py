"""选品档案与浏览器助手之间的接口。

与网页登录共用账号；插件使用独立设备令牌，只可调用本路由，不接触账号密码。
"""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request, UploadFile, File
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.core.security import require_module
from app.services.browser_companion import store

router = APIRouter(prefix="/api/browser-companion", tags=["browser-companion"])
MAX_ITEMS = 100


def require_device(authorization: str = Header(default="")) -> dict[str, Any]:
    scheme, _, token = authorization.partition(" ")
    device = store.authenticate(token) if scheme.lower() == "bearer" else None
    if not device:
        raise HTTPException(401, "插件连接已失效，请在选品档案中重新生成配对令牌")
    return device


class DeviceRequest(BaseModel):
    device_name: str = Field(default="浏览器助手", max_length=60)


class SessionRequest(DeviceRequest):
    pass
ACCESS = Depends(require_module("product-dossier"))


@router.post("/session", dependencies=[Depends(require_module("product-dossier"))])
def create_session(request: DeviceRequest, user: dict = Depends(require_module("product-dossier"))):
    # The website creates the device credential from an authenticated session; the extension
    # stores only the returned token and never receives the user's session cookie.
    issued = store.issue_device_token(request.device_name)
    return {"token": issued["token"], "device_id": issued["device_id"], "expires_in": issued["expires_in"]}


@router.get("/devices", dependencies=[Depends(require_module("product-dossier"))])
def devices(user: dict = Depends(require_module("product-dossier"))):
    return {"items": store.list_devices()}


@router.delete("/devices/{device_id}", dependencies=[Depends(require_module("product-dossier"))])
def revoke(device_id: str, user: dict = Depends(require_module("product-dossier"))):
    if not store.revoke_device(device_id):
        raise HTTPException(404, "设备不存在")
    return {"ok": True}


@router.get("/me")
def me(device: dict = Depends(require_device)):
    return {"device": {"id": device["device_id"], "name": device.get("device_name")}}


@router.get("/products", dependencies=[Depends(require_module("product-dossier"))])
def products(q: str = "", status: str = "all", limit: int = 100,
             user: dict = Depends(require_module("product-dossier"))):
    return store.list_products(q, status, max(1, min(limit, MAX_ITEMS)))


@router.get("/trends/{marketplace}/{asin}", dependencies=[Depends(require_module("product-dossier"))])
def trend(marketplace: str, asin: str, user: dict = Depends(require_module("product-dossier"))):
    if not store._ASIN.match(asin):
        raise HTTPException(404, "商品不存在")
    return {"series": store.latest_trend(marketplace.upper(), asin)}


class RunRequest(BaseModel):
    marketplace: str = Field(default="US", max_length=2)
    effective_filters: dict[str, Any] = Field(default_factory=dict)
    page_url: str = Field(default="", max_length=500)


@router.post("/runs", status_code=202)
def create_run(request: RunRequest, device: dict = Depends(require_device)):
    run = store.create_run(request.marketplace.upper(), request.effective_filters, request.page_url)
    return {"id": run["id"], "marketplace": run["marketplace"]}


@router.get("/runs/{run_id}/collection-batch")
def collection_batch(run_id: str, device: dict = Depends(require_device)):
    try:
        return store.collection_batch(run_id)
    except KeyError:
        raise HTTPException(404, "采集任务不存在") from None


class DeliverRequest(BaseModel):
    delivery_id: str = Field(min_length=8, max_length=64)
    source: str = Field(default="sellersprite_browser", max_length=40)
    fetched_at: str = Field(default="", max_length=40)
    effective_filters: dict[str, Any] = Field(default_factory=dict)
    request_summary: dict[str, Any] = Field(default_factory=dict)
    items: list[dict[str, Any]] = Field(min_length=1, max_length=MAX_ITEMS)


@router.post("/runs/{run_id}/deliver")
def deliver(run_id: str, request: DeliverRequest, device: dict = Depends(require_device)):
    try:
        return store.deliver_products(run_id, request.delivery_id, request.source, request.fetched_at,
                                     request.request_summary, request.items)
    except KeyError:
        raise HTTPException(404, "采集任务不存在") from None
    except ValueError:
        raise HTTPException(422, "商品数据格式不正确") from None


@router.post("/runs/{run_id}/fail")
def fail_run(run_id: str, payload: dict[str, Any], device: dict = Depends(require_device)):
    if not store.get_run(run_id):
        raise HTTPException(404, "采集任务不存在")
    return {"status": "failed"}


@router.post("/trend-requests/{request_id}/claim")
def claim_trend(request_id: str, device: dict = Depends(require_device)):
    run = _run_for_request(request_id)
    try:
        claimed = store.claim_trend(run, request_id)
        return {**claimed, "candidate_id": claimed["candidate_id"]}
    except KeyError:
        raise HTTPException(404, "趋势任务不存在") from None


class TrendDelivery(BaseModel):
    delivery_id: str = Field(min_length=8, max_length=64)
    series: list[dict[str, Any]] = Field(min_length=1, max_length=20)
    raw_payload: Any = None
    granularity: str = ""
    range_start: str = ""
    range_end: str = ""


@router.post("/trend-requests/{request_id}/deliver")
def deliver_trend(request_id: str, request: TrendDelivery, device: dict = Depends(require_device)):
    run = _run_for_request(request_id)
    try:
        return store.deliver_trend(run, request_id, request.delivery_id, request.series, request.raw_payload)
    except KeyError:
        raise HTTPException(404, "趋势任务不存在") from None
    except ValueError:
        raise HTTPException(422, "趋势数据为空") from None


@router.post("/trend-requests/{request_id}/fail")
def fail_trend(request_id: str, payload: dict[str, Any], device: dict = Depends(require_device)):
    run = _run_for_request(request_id)
    try:
        return store.fail_trend(run, request_id, str(payload.get("message") or "采集失败"))
    except KeyError:
        raise HTTPException(404, "趋势任务不存在") from None


def _run_for_request(request_id: str) -> str:
    for run_id in store.run_ids():
        run = store.get_run(run_id)
        if run and any(row["request_id"] == request_id for row in run.get("items", [])):
            return run_id
    raise HTTPException(404, "趋势任务不存在")


@router.post("/runs/{run_id}/sourcing/prepare")
def sourcing_prepare(run_id: str, device: dict = Depends(require_device)):
    try:
        return store.sourcing_prepare(run_id)
    except KeyError:
        raise HTTPException(404, "采集任务不存在") from None


class SourcingDelivery(BaseModel):
    source_image: str = Field(min_length=10, max_length=2000)
    currency: str = Field(default="CNY", max_length=3)
    response_json: str = Field(min_length=2, max_length=2_000_000)


@router.post("/runs/{run_id}/sourcing/{candidate_id}/deliver")
def sourcing_deliver(run_id: str, candidate_id: str, request: SourcingDelivery, device: dict = Depends(require_device)):
    try:
        return store.sourcing_deliver(run_id, candidate_id, request.source_image, request.response_json)
    except KeyError:
        raise HTTPException(404, "货源任务不存在") from None
    except ValueError:
        raise HTTPException(422, "1688 返回的数据无法确认，未写入货源") from None


@router.post("/runs/{run_id}/sourcing/{candidate_id}/fail")
def sourcing_fail(run_id: str, candidate_id: str, payload: dict[str, Any], device: dict = Depends(require_device)):
    try:
        return store.sourcing_fail(run_id, candidate_id, str(payload.get("error_code") or "request_failed"), payload.get("diagnostic"))
    except KeyError:
        raise HTTPException(404, "货源任务不存在") from None


@router.get("/archive.json", dependencies=[Depends(require_module("product-dossier"))])
def export_archive(user: dict = Depends(require_module("product-dossier"))):
    import gzip
    import json
    # gzip keeps the archive small; the JSON inside stays easy for people and models to read.
    body = gzip.compress(json.dumps(store.export_archive(), ensure_ascii=False, default=str).encode("utf-8"), 6)
    return Response(body, media_type="application/gzip",
                    headers={"Content-Disposition": 'attachment; filename="product-dossier.json.gz"'})


@router.post("/archive.json", dependencies=[Depends(require_module("product-dossier"))])
async def import_archive(file: UploadFile = File(...), user: dict = Depends(require_module("product-dossier"))):
    import gzip
    import json
    raw = await file.read(32 * 1024 * 1024 + 1)
    if len(raw) > 32 * 1024 * 1024:
        raise HTTPException(413, "文件超过 32MB")
    try:
        text = gzip.decompress(raw).decode("utf-8") if raw[:2] == b"\x1f\x8b" else raw.decode("utf-8-sig")
        result = store.import_archive(json.loads(text))
    except (ValueError, OSError):
        raise HTTPException(422, "不是有效的选品档案 JSON（支持本站导出的 .json.gz 或 .json）") from None
    return result
