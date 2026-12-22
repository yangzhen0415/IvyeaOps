"""选品档案：浏览器插件回传的商品与 Keepa 数据。

数据只保存在当前账号的数据目录；插件令牌与登录会话分离，可单独撤销。
原始响应使用 gzip 压缩保存，列表接口只返回摘要字段。
"""
from __future__ import annotations

import gzip
import json
import os
import re
import secrets
import time
from pathlib import Path
from typing import Any

_ASIN = re.compile(r"^[A-Z0-9]{10}$")
_SAFE_ID = re.compile(r"^[a-f0-9]{32}$")
MAX_DELIVERY_BYTES = 24 * 1024 * 1024
MAX_TREND_BYTES = 8 * 1024 * 1024


def _root() -> Path:
    from app.core.security import user_data_dir
    root = Path(user_data_dir()) / "browser-companion"
    root.mkdir(parents=True, exist_ok=True)
    (root / "devices").mkdir(exist_ok=True)
    (root / "raw").mkdir(exist_ok=True)
    return root


def _read(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _write(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, default=str), encoding="utf-8")
    temp.replace(path)


def _deliveries() -> list[dict[str, Any]]:
    return _read(_root() / "deliveries.json", [])


def _save_deliveries(rows: list[dict[str, Any]]) -> None:
    _write(_root() / "deliveries.json", rows)


def issue_device_token(device_name: str) -> dict[str, str]:
    device_id = secrets.token_hex(16)
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    record = {"device_id": device_id, "device_name": device_name[:60], "token_hash": _hash(token),
              "created_at": now, "last_seen": now}
    devices = _read(_root() / "devices" / "index.json", [])
    devices = [row for row in devices if not _expired(row)]
    devices.append(record)
    _write(_root() / "devices" / "index.json", devices)
    return {"device_id": device_id, "token": token, "expires_in": _token_ttl()}


def _hash(token: str) -> str:
    import hashlib
    return hashlib.sha256(token.encode()).hexdigest()


def _token_ttl() -> int:
    return int(os.getenv("BROWSER_COMPANION_TOKEN_DAYS", "30")) * 86400


def _expired(row: dict[str, Any]) -> bool:
    return int(row.get("created_at", 0)) + _token_ttl() < time.time()


def authenticate(token: str) -> dict[str, Any] | None:
    if not token or len(token) > 200:
        return None
    digest = _hash(token)
    for row in _read(_root() / "devices" / "index.json", []):
        if not _expired(row) and secrets.compare_digest(str(row.get("token_hash")), digest):
            row["last_seen"] = int(time.time())
            return row
    return None


def revoke_device(device_id: str) -> bool:
    if not _SAFE_ID.match(device_id):
        return False
    devices = _read(_root() / "devices" / "index.json", [])
    kept = [row for row in devices if row.get("device_id") != device_id]
    _write(_root() / "devices" / "index.json", kept)
    return len(kept) != len(devices)


def list_devices() -> list[dict[str, Any]]:
    rows = _read(_root() / "devices" / "index.json", [])
    return [{**row, "token_hash": ""} for row in rows if not _expired(row)]


def touch_device(device_id: str) -> None:
    devices = _read(_root() / "devices" / "index.json", [])
    for row in devices:
        if row.get("device_id") == device_id:
            row["last_seen"] = int(time.time())
    _write(_root() / "devices" / "index.json", devices)


def create_run(marketplace: str, filters: dict[str, Any], page_url: str) -> dict[str, Any]:
    run_id = secrets.token_hex(12)
    run = {"id": run_id, "marketplace": marketplace, "filters": filters, "page_url": page_url[:500],
           "status": "collecting", "created_at": int(time.time()), "items": []}
    _write(_root() / "runs" / f"{run_id}.json", run)
    return run


def get_run(run_id: str) -> dict[str, Any] | None:
    if not re.fullmatch(r"[a-f0-9]{24}", run_id):
        return None
    return _read(_root() / "runs" / f"{run_id}.json", None)


def _trend_request(run_id: str, asin: str, marketplace: str) -> str:
    import hashlib
    return hashlib.sha1(f"{run_id}:{marketplace}:{asin}".encode()).hexdigest()[:32]


def deliver_products(run_id: str, delivery_id: str, source: str, fetched_at: str,
                     request_summary: dict[str, Any], items: list[dict[str, Any]]) -> dict[str, Any]:
    run = get_run(run_id)
    if not run:
        raise KeyError("run not found")
    deliveries = _deliveries()
    receipts = _read(_root() / "receipts.json", [])
    for receipt in receipts:
        if receipt.get("delivery_id") == delivery_id and receipt.get("run_id") == run_id:
            return receipt
    fresh = 0
    refreshed = 0
    skipped = 0
    for raw in items:
        asin = str(raw.get("asin") or "").upper()
        if not _ASIN.match(asin):
            raise ValueError("invalid asin")
        key = f"{run['marketplace']}:{asin}"
        record = {"asin": asin, "marketplace": run["marketplace"], "source": source,
                  "fetched_at": fetched_at[:40], "data": _clean_product(raw), "raw_ref": ""}
        existing = next((row for row in deliveries if row["key"] == key), None)
        if existing and int(existing.get("fetched_ts", 0)) >= int(time.time()) - 86400:
            skipped += 1
            continue
        raw_ref = _store_raw("products", delivery_id, asin, raw.get("product_data"))
        record["raw_ref"] = raw_ref
        record["fetched_ts"] = int(time.time())
        record["key"] = key
        if existing:
            refreshed += 1
            deliveries.remove(existing)
        else:
            fresh += 1
        deliveries.append(record)
    receipt = {"run_id": run_id, "delivery_id": delivery_id, "received_count": len(items),
               "new_count": fresh, "refreshed_count": refreshed, "skipped_fresh_count": skipped,
               "parent_duplicate_count": 0}
    _save_deliveries(deliveries)
    receipts.append(receipt)
    _write(_root() / "receipts.json", receipts[-500:])
    run["items"] = [{"asin": row["asin"], "status": "pending", "request_id": _trend_request(run_id, row["asin"], run["marketplace"])}
                    for row in deliveries if row["key"].startswith(run["marketplace"] + ":")]
    run["status"] = "trends"
    _write(_root() / "runs" / f"{run_id}.json", run)
    return receipt


def _clean_product(raw: dict[str, Any]) -> dict[str, Any]:
    allowed = ("title", "brand", "image_url", "product_url", "category", "currency_code", "price",
               "monthly_sales", "monthly_revenue", "rating", "review_count", "bsr", "parent_asin")
    return {key: raw[key] for key in allowed if raw.get(key) not in (None, "")}


def _store_raw(kind: str, delivery_id: str, asin: str, payload: Any) -> str:
    name = f"{kind}-{delivery_id}-{asin}.json.gz"
    path = _root() / "raw" / name
    path.write_bytes(gzip.compress(json.dumps(payload, ensure_ascii=False, default=str).encode(), 6))
    return f"raw/{name}"


def collection_batch(run_id: str) -> dict[str, Any]:
    run = get_run(run_id)
    if not run:
        raise KeyError("run not found")
    items = run.get("items") or []
    completed = sum(1 for row in items if row["status"] == "completed")
    return {"run_id": run_id, "list_received": bool(items), "items": items,
            "completed": completed, "cached": 0, "failed": sum(1 for row in items if row["status"] == "failed"),
            "pending": sum(1 for row in items if row["status"] in ("pending", "claimed")),
            "total": len(items)}


def claim_trend(run_id: str, request_id: str) -> dict[str, Any]:
    run = _require_item(run_id, request_id, ("pending", "failed"))
    item = next(row for row in run["items"] if row["request_id"] == request_id)
    return {"request_id": request_id, "candidate_id": item["asin"], "run_id": run_id,
            "marketplace": run["marketplace"], "asin": item["asin"]}


def _require_item(run_id: str, request_id: str, states: tuple[str, ...]) -> dict[str, Any]:
    run = get_run(run_id)
    if not run:
        raise KeyError("run not found")
    for item in run["items"]:
        if item["request_id"] == request_id and item["status"] in states:
            item["status"] = "claimed"
            _write(_root() / "runs" / f"{run_id}.json", run)
            return run
    raise KeyError("trend request not found")


def deliver_trend(run_id: str, request_id: str, delivery_id: str, series: list[dict[str, Any]],
                  raw_payload: Any) -> dict[str, Any]:
    run = get_run(run_id)
    if not run:
        raise KeyError("run not found")
    item = next((row for row in run["items"] if row["request_id"] == request_id), None)
    if not item:
        raise KeyError("trend request not found")
    point_count = sum(len(row.get("points") or []) for row in series)
    if not series or not point_count:
        raise ValueError("empty trend")
    snapshot = _read(_root() / "trends" / "index.json", [])
    snapshot_id = len(snapshot) + 1
    raw_ref = _store_raw("trends", delivery_id, item["asin"], raw_payload)
    snapshot.append({"snapshot_id": snapshot_id, "request_id": request_id, "asin": item["asin"],
                      "marketplace": run["marketplace"], "series": series[:20], "raw_ref": raw_ref,
                      "saved_at": int(time.time())})
    _write(_root() / "trends" / "index.json", snapshot)
    item.update(status="completed", snapshot_id=snapshot_id)
    _write(_root() / "runs" / f"{run_id}.json", run)
    return {"status": "saved", "snapshot_id": snapshot_id, "request_id": request_id,
            "candidate_id": item["asin"], "delivery_id": delivery_id,
            "series_count": len(series), "point_count": point_count}


def fail_trend(run_id: str, request_id: str, message: str) -> dict[str, Any]:
    run = get_run(run_id)
    if not run:
        raise KeyError("run not found")
    for item in run["items"]:
        if item["request_id"] == request_id:
            item.update(status="failed", error=message[:500])
            _write(_root() / "runs" / f"{run_id}.json", run)
            return {"status": "failed", "request_id": request_id}
    raise KeyError("trend request not found")


def list_products(query: str = "", status: str = "all", limit: int = 100) -> dict[str, Any]:
    deliveries = _deliveries()
    trends = _read(_root() / "trends" / "index.json", [])
    latest_trend: dict[str, Any] = {}
    for row in trends:
        latest_trend[f"{row['marketplace']}:{row['asin']}"] = row
    rows = []
    for record in reversed(deliveries):
        data = record["data"]
        text = f"{data.get('title', '')} {record['asin']} {data.get('brand', '')}".lower()
        if query and query.lower() not in text:
            continue
        has_trend = f"{record['marketplace']}:{record['asin']}" in latest_trend
        if status == "complete" and not has_trend:
            continue
        if status == "collecting" and has_trend:
            continue
        row = {**data, "asin": record["asin"], "marketplace": record["marketplace"],
               "source": record["source"], "fetched_at": record["fetched_at"], "has_trend": has_trend}
        if record.get("sourcing"):
            row["sourcing"] = record["sourcing"]
        rows.append(row)
    return {"items": rows[:limit], "total": len(rows)}


def run_ids() -> list[str]:
    return [path.stem for path in (_root() / "runs").glob("*.json")]


def latest_trend(marketplace: str, asin: str) -> list[dict[str, Any]]:
    rows = [row for row in _read(_root() / "trends" / "index.json", [])
            if row["marketplace"] == marketplace and row["asin"] == asin]
    return rows[-1]["series"] if rows else []


_SOURCING_IMAGE_HOSTS = ("m.media-amazon.com", ".ssl-images-amazon.com", ".alicdn.com")


def _valid_source_image(value: Any) -> bool:
    if not isinstance(value, str) or len(value) > 2000:
        return False
    from urllib.parse import urlsplit
    try:
        parts = urlsplit(value)
        host = parts.hostname or ""
        return (parts.scheme == "https" and not parts.port and not parts.username and not parts.password
                and not parts.query and not parts.fragment
                and (host in _SOURCING_IMAGE_HOSTS[:1] or any(host.endswith(suffix) for suffix in _SOURCING_IMAGE_HOSTS[1:])))
    except ValueError:
        return False


def sourcing_prepare(run_id: str) -> dict[str, Any]:
    run = get_run(run_id)
    if not run:
        raise KeyError("run not found")
    deliveries = _deliveries()
    items = []
    for record in deliveries:
        if not record["key"].startswith(run["marketplace"] + ":"):
            continue
        image = record["data"].get("image_url")
        candidate_id = record["asin"]
        existing = run.setdefault("sourcing", {})
        state = existing.get(candidate_id)
        if state and state["status"] in ("completed", "skipped"):
            items.append({"candidate_id": candidate_id, "asin": candidate_id, "status": state["status"], "source_image": ""})
        elif not _valid_source_image(image):
            existing[candidate_id] = {"status": "skipped", "reason": "缺少可公开图搜的商品图片"}
            items.append({"candidate_id": candidate_id, "asin": candidate_id, "status": "skipped", "source_image": ""})
        else:
            items.append({"candidate_id": candidate_id, "asin": candidate_id, "status": state["status"] if state else "pending",
                          "source_image": image})
    _write(_root() / "runs" / f"{run_id}.json", run)
    return {"run_id": run_id, "items": items, "dossier_pending": 0}


def _sourcing_items(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        raise ValueError("invalid sourcing response")
    if str(payload.get("api") or "").lower() != "mtop.com.alibaba.cbu.crossborder.lp.imagesearch":
        raise ValueError("unexpected sourcing api")
    data = payload.get("data") or {}
    result = data.get("result") or {}
    rows = result.get("data")
    if not isinstance(rows, list):
        raise ValueError("missing sourcing items")
    items = []
    for row in rows[:3]:
        if not isinstance(row, dict):
            raise ValueError("invalid sourcing item")
        offer_id = str(row.get("offerId") or "")
        title = str(row.get("title") or "").strip()
        if not re.fullmatch(r"\d{5,25}", offer_id) or not title:
            raise ValueError("invalid sourcing item")
        items.append({
            "offer_id": offer_id, "title": title[:500],
            "link": f"https://detail.1688.com/offer/{offer_id}.html",
            "image_url": str(row.get("imageUrl") or "")[:2048],
            "price": str(row.get("price")) if row.get("price") not in (None, "") else "",
            "company_name": str(row.get("companyName") or "")[:200],
            "location": " / ".join(str(row.get(key)) for key in ("companyProvince", "companyCity") if row.get(key)),
        })
    if not items:
        raise ValueError("empty sourcing items")
    return items


def sourcing_deliver(run_id: str, candidate_id: str, source_image: str, response_json: str) -> dict[str, Any]:
    run = get_run(run_id)
    if not run:
        raise KeyError("run not found")
    if candidate_id not in {row["asin"] for row in run["items"]}:
        raise KeyError("sourcing candidate not found")
    if not _valid_source_image(source_image) or len(response_json) > 2_000_000:
        raise ValueError("invalid sourcing payload")
    try:
        payload = json.loads(response_json)
    except ValueError:
        raise ValueError("invalid sourcing json") from None
    items = _sourcing_items(payload)
    deliveries = _deliveries()
    for record in deliveries:
        if record["asin"] == candidate_id and record["marketplace"] == run["marketplace"]:
            record["sourcing"] = {"currency": "CNY", "items": items, "saved_at": int(time.time())}
    _save_deliveries(deliveries)
    run.setdefault("sourcing", {})[candidate_id] = {"status": "completed", "source_image": source_image}
    _write(_root() / "runs" / f"{run_id}.json", run)
    return {"status": "completed", "candidate_id": candidate_id}


def sourcing_fail(run_id: str, candidate_id: str, error_code: str, diagnostic: Any = None) -> dict[str, Any]:
    run = get_run(run_id)
    if not run:
        raise KeyError("run not found")
    if candidate_id not in {row["asin"] for row in run["items"]}:
        raise KeyError("sourcing candidate not found")
    state = run.setdefault("sourcing", {})
    if state.get(candidate_id, {}).get("status") != "completed":
        state[candidate_id] = {"status": "failed", "error_code": error_code[:40],
                              "diagnostic": diagnostic if isinstance(diagnostic, dict) else None}
        _write(_root() / "runs" / f"{run_id}.json", run)
    return {"status": state.get(candidate_id, {}).get("status", "failed"), "candidate_id": candidate_id}


def export_archive() -> dict[str, Any]:
    deliveries = _deliveries()
    return {"format": "ivyeaops.product-dossier.v1", "exported_at": int(time.time()),
            "products": [{**row["data"], "asin": row["asin"], "marketplace": row["marketplace"],
                          "source": row["source"], "fetched_at": row["fetched_at"],
                          "sourcing": row.get("sourcing")} for row in deliveries],
            "trends": _read(_root() / "trends" / "index.json", [])}


def import_archive(payload: Any) -> dict[str, int]:
    if not isinstance(payload, dict) or payload.get("format") != "ivyeaops.product-dossier.v1":
        raise ValueError("unsupported archive")
    products = payload.get("products")
    trends = payload.get("trends")
    if not isinstance(products, list) or not isinstance(trends, list) or len(products) > 5000:
        raise ValueError("invalid archive")
    deliveries = _deliveries()
    known = {row["key"] for row in deliveries}
    added = 0
    for raw in products:
        if not isinstance(raw, dict):
            raise ValueError("invalid product")
        asin = str(raw.get("asin") or "").upper()
        marketplace = str(raw.get("marketplace") or "").upper()
        if not _ASIN.match(asin) or not re.fullmatch(r"[A-Z]{2}", marketplace):
            raise ValueError("invalid product")
        key = f"{marketplace}:{asin}"
        if key in known:
            continue
        known.add(key)
        deliveries.append({"key": key, "asin": asin, "marketplace": marketplace,
                          "source": str(raw.get("source") or "imported")[:40],
                          "fetched_at": str(raw.get("fetched_at") or "")[:40],
                          "fetched_ts": int(time.time()), "data": _clean_product(raw), "raw_ref": "",
                          "sourcing": raw.get("sourcing") if isinstance(raw.get("sourcing"), dict) else None})
        added += 1
    existing_trends = _read(_root() / "trends" / "index.json", [])
    seen = {(row.get("marketplace"), row.get("asin")) for row in existing_trends}
    merged_trends = 0
    for raw in trends:
        if not isinstance(raw, dict) or not isinstance(raw.get("series"), list):
            raise ValueError("invalid trend")
        key = (str(raw.get("marketplace") or "").upper(), str(raw.get("asin") or "").upper())
        if key in seen or not _ASIN.match(key[1]):
            continue
        seen.add(key)
        existing_trends.append({"snapshot_id": len(existing_trends) + 1, "request_id": "", "asin": key[1],
                                "marketplace": key[0], "series": raw["series"][:20], "raw_ref": "",
                                "saved_at": int(time.time())})
        merged_trends += 1
    _save_deliveries(deliveries)
    _write(_root() / "trends" / "index.json", existing_trends)
    return {"products_added": added, "trends_added": merged_trends}
