"""Use the same DashScope endpoint rules for saving, submitting and polling."""
import re

from fastapi import HTTPException

from app.core import hub_settings

DEFAULT_BASE = "https://dashscope.aliyuncs.com/api/v1"
_BEIJING = re.compile(
    r"(?:https://)?(?P<host>dashscope\.aliyuncs\.com|"
    r"(?:ws|llm)-[a-z0-9-]{1,59}\.cn-beijing\.maas\.aliyuncs\.com)"
    r"(?::443)?(?:/api/v1|/compatible-mode/v1|/v1)?/?",
    re.IGNORECASE | re.ASCII,
)


def video_base(value: str, *, stored: bool = False) -> str:
    value = value.strip() or DEFAULT_BASE
    match = _BEIJING.fullmatch(value)
    if match:
        return "https://" + match["host"].lower() + "/api/v1"
    # Preserve previously supported international deployments on read.
    if stored and re.fullmatch(r"https://dashscope-(?:intl|us)\.aliyuncs\.com(?::443)?/api/v1/?", value):
        return value.rstrip("/")
    raise HTTPException(400 if stored else 422, "视频地址仅支持百炼北京地域。请使用默认地址，或复制北京业务空间的 DashScope 地址。")


def video_config() -> tuple[str, str]:
    cfg = hub_settings.load()
    return video_base(cfg.get("video_base_url") or "", stored=True), (cfg.get("video_api_key") or "").strip()
