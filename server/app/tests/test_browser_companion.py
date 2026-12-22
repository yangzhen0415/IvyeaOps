"""选品档案：配对令牌、回传幂等、账号隔离和压缩 JSON 导入导出。不请求外部平台。"""
import gzip
import io
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core import security
from app.routers import browser_companion as companion
from app.services.browser_companion import store


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(security, "user_data_dir", lambda: str(tmp_path))
    app = FastAPI()
    app.include_router(companion.router)
    app.dependency_overrides[security.require_user] = lambda: "user-a@example.com"
    return TestClient(app)


def _pair(client):
    response = client.post("/api/browser-companion/session", json={"device_name": "test"})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['token']}"}


def _run(client, headers):
    response = client.post("/api/browser-companion/runs", json={"marketplace": "US"}, headers=headers)
    assert response.status_code == 202
    return response.json()["id"]


def test_device_token_is_required(client):
    assert client.get("/api/browser-companion/me").status_code == 401
    assert client.get("/api/browser-companion/me", headers=_pair(client)).status_code == 200


def test_deliver_is_idempotent_and_scoped(client):
    headers = _pair(client)
    run_id = _run(client, headers)
    items = [{"asin": "B0HC7GD2X9", "title": "Glass jar", "price": 9.99, "image_url": "https://m.media-amazon.com/test.jpg"}]
    first = client.post(f"/api/browser-companion/runs/{run_id}/deliver", headers=headers,
                        json={"delivery_id": "delivery-0001", "items": items})
    assert first.status_code == 200
    receipt = first.json()
    assert receipt["received_count"] == receipt["new_count"] == 1
    again = client.post(f"/api/browser-companion/runs/{run_id}/deliver", headers=headers,
                        json={"delivery_id": "delivery-0001", "items": items})
    assert again.json() == receipt
    assert client.get("/api/browser-companion/runs/unknown/collection-batch", headers=headers).status_code == 404
    listing = client.get("/api/browser-companion/products").json()
    assert listing["total"] == 1
    trend_request = listing["items"][0]
    assert trend_request["has_trend"] is False


def test_sourcing_requires_a_valid_response(client):
    headers = _pair(client)
    run_id = _run(client, headers)
    client.post(f"/api/browser-companion/runs/{run_id}/deliver", headers=headers, json={
        "delivery_id": "delivery-0002",
        "items": [{"asin": "B0HC7GD2X9", "image_url": "https://m.media-amazon.com/test.jpg"}],
    })
    batch = client.post(f"/api/browser-companion/runs/{run_id}/sourcing/prepare", headers=headers).json()
    item = next(row for row in batch["items"] if row["status"] == "pending")
    valid = {"api": "mtop.com.alibaba.cbu.crossborder.lp.imagesearch",
             "data": {"retCode": "S0000", "result": {"currentPage": "1", "data": [
                 {"offerId": "123456789", "title": "Glass jar supplier", "price": "3.2"}]}}}
    response = client.post(f"/api/browser-companion/runs/{run_id}/sourcing/{item['candidate_id']}/deliver", headers=headers,
                           json={"source_image": item["source_image"], "response_json": json.dumps(valid)})
    assert response.status_code == 200
    product = client.get("/api/browser-companion/products").json()["items"][0]
    assert product["sourcing"]["items"][0]["title"] == "Glass jar supplier"
    invalid = client.post(f"/api/browser-companion/runs/{run_id}/sourcing/{item['candidate_id']}/deliver", headers=headers,
                          json={"source_image": item["source_image"], "response_json": "{}"})
    assert invalid.status_code == 422


def test_archive_export_and_import(client):
    headers = _pair(client)
    run_id = _run(client, headers)
    client.post(f"/api/browser-companion/runs/{run_id}/deliver", headers=headers, json={
        "delivery_id": "delivery-0003", "items": [{"asin": "B0HC7GD2X9", "title": "Jar"}],
    })
    exported = client.get("/api/browser-companion/archive.json")
    assert exported.status_code == 200
    payload = json.loads(gzip.decompress(exported.content))
    assert payload["format"] == "ivyeaops.product-dossier.v1"
    assert client.post("/api/browser-companion/archive.json", files={"file": ("bad.json", io.BytesIO(b"{}"), "application/json")}).status_code == 422
    restored = client.post("/api/browser-companion/archive.json",
                            files={"file": ("archive.json.gz", io.BytesIO(exported.content), "application/gzip")})
    assert restored.status_code == 200
    assert restored.json()["products_added"] == 0
    payload["products"].append({"asin": "B0HC7GD2XA", "marketplace": "US", "title": "Second"})
    merged = client.post("/api/browser-companion/archive.json",
                         files={"file": ("archive.json", io.BytesIO(json.dumps(payload).encode()), "application/json")})
    assert merged.json()["products_added"] == 1


def test_import_rejects_unknown_format(client):
    response = client.post("/api/browser-companion/archive.json", files={"file": ("x.json", io.BytesIO(b'{"format":"x"}'), "application/json")})
    assert response.status_code == 422
    assert store.export_archive()["products"] == []
