"""Public HTTPS model endpoints, with DNS pinned for configured API requests."""
import asyncio
import ipaddress
import socket
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException


def public_addresses(host: str) -> list[str]:
    try:
        addresses = list(dict.fromkeys(row[4][0] for row in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)))
        if not addresses or any(not ipaddress.ip_address(ip).is_global or ipaddress.ip_address(ip).is_multicast for ip in addresses):
            raise ValueError()
        return addresses
    except (OSError, ValueError):
        raise HTTPException(422, "接口域名必须能解析到公网地址，不能使用本机、内网或保留地址") from None


def validate_base(value: str, *, resolve: bool = True) -> str:
    try:
        u = urlsplit(value)
        if (u.scheme != "https" or not u.hostname or u.username is not None or u.password is not None
                or u.port not in (None, 443) or u.query or u.fragment
                or any(c.isspace() or ord(c) < 32 for c in value) or "\\" in value):
            raise ValueError()
    except ValueError:
        raise HTTPException(422, "接口须使用公网 HTTPS 地址和 443 端口，不能包含账号、密钥或查询参数") from None
    if resolve:
        public_addresses(u.hostname)
    # YYLX documents this API prefix; do not guess prefixes for other providers.
    if u.hostname.lower() == "app.yylx.io" and u.path in ("", "/"):
        return "https://app.yylx.io/v1"
    return value.rstrip("/")


class PublicAPITransport(httpx.AsyncHTTPTransport):
    def __init__(self):
        super().__init__()
        from app.core import hub_settings as hs
        self.hosts = set()
        for name in ("assistant_base_url", "image_base_url", "apimart_base"):
            try:
                host = httpx.URL(str(hs.get(name) or "")).host
                if host:
                    self.hosts.add(host)
            except httpx.InvalidURL:
                continue

    async def handle_async_request(self, request):
        if request.url.host in self.hosts:
            validate_base(str(request.url), resolve=False)
            ips = await asyncio.to_thread(public_addresses, request.url.host)
            host = request.url.host
            # Pin the actual connection to the checked IP. Keep TLS verification
            # and virtual hosting on the original hostname; never follow redirects.
            request.headers["Host"] = host
            request.extensions["sni_hostname"] = host
            request.url = request.url.copy_with(host=ips[0])
        return await super().handle_async_request(request)


def api_client(**kwargs):
    kwargs.update(follow_redirects=False, trust_env=False)
    kwargs.setdefault("transport", PublicAPITransport())
    return httpx.AsyncClient(**kwargs)
