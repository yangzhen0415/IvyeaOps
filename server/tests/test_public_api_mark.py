"""Offline checks for user-chosen API hosts; no paid requests."""
import socket
import asyncio
import httpx
import pytest
from fastapi import HTTPException
from app.core import public_api as api


@pytest.mark.parametrize('ip', ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1'])
def test_blocks_non_public_dns(monkeypatch, ip):
    monkeypatch.setattr(socket, 'getaddrinfo', lambda *a, **k: [(2, 1, 6, '', (ip, 443))])
    with pytest.raises(HTTPException):
        api.validate_base('https://custom-provider.example/v1')


def test_custom_public_provider_and_yylx_normalization(monkeypatch):
    monkeypatch.setattr(socket, 'getaddrinfo', lambda *a, **k: [(2, 1, 6, '', ('8.8.8.8', 443))])
    assert api.validate_base('https://custom-provider.example/api/v1/') == 'https://custom-provider.example/api/v1'
    assert api.validate_base('https://app.yylx.io') == 'https://app.yylx.io/v1'


@pytest.mark.parametrize('url', ['http://example.com', 'https://user:pass@example.com', 'https://example.com:8443', 'https://example.com:bad', 'https://example.com/v1?key=secret', 'https://example.com/#secret', 'https://example.com\\@127.0.0.1', 'https://example.com\n'])
def test_rejects_invalid_urls(url):
    with pytest.raises(HTTPException):
        api.validate_base(url)


def test_mixed_dns_answers_fail_closed(monkeypatch):
    monkeypatch.setattr(socket, 'getaddrinfo', lambda *a, **k: [(2, 1, 6, '', (ip, 443)) for ip in ['8.8.8.8', '10.0.0.1']])
    with pytest.raises(HTTPException):
        api.validate_base('https://provider.example/v1')


def test_connection_is_pinned_and_rechecks_dns(monkeypatch):
    from app.core import hub_settings as hs
    monkeypatch.setattr(hs, 'get', lambda k: 'https://provider.example/v1' if k == 'image_base_url' else '')
    monkeypatch.setattr(api, 'public_addresses', lambda host: ['8.8.8.8'])
    captured = []
    async def upstream(self, request):
        captured.append(request)
        return httpx.Response(200)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, 'handle_async_request', upstream)
    async def run():
        async with api.PublicAPITransport() as transport:
            await transport.handle_async_request(httpx.Request('POST', 'https://provider.example/v1/images/generations'))
            def rebound(host):
                raise HTTPException(422, 'blocked')
            monkeypatch.setattr(api, 'public_addresses', rebound)
            with pytest.raises(HTTPException):
                await transport.handle_async_request(httpx.Request('POST', 'https://provider.example/v1/images/generations'))
    asyncio.run(run())
    assert len(captured) == 1
    assert captured[0].url.host == '8.8.8.8'
    assert captured[0].headers['Host'] == 'provider.example'
    assert captured[0].extensions['sni_hostname'] == 'provider.example'
