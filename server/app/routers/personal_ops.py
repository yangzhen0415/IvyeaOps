"""Granted, account-local AI tasks. No agent, shell or access to platform credentials."""
from __future__ import annotations

import asyncio
import logging
import sqlite3
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core import audit, hub_settings as hs
from app.core.security import connection_owner, current_user, require_module, user_data_dir
from app.services import users_service

router = APIRouter(dependencies=[Depends(connection_owner)])
desk = APIRouter(prefix="/console", dependencies=[Depends(require_module("console"))])
auto = APIRouter(prefix="/automation", dependencies=[Depends(require_module("automation"))])
CST = timezone(timedelta(hours=8))
logger = logging.getLogger("ivyea.personal_ops")
_background = {}


async def mail_access(user=Depends(connection_owner)):
    if user["role"] != "admin" and not {"mail", "inbox"}.intersection(user.get("permissions") or []):
        raise HTTPException(403, "未授权收件箱")


def _path():
    return user_data_dir() / "personal_tasks.sqlite3"


def _db():
    c = sqlite3.connect(_path(), timeout=5)
    c.row_factory = sqlite3.Row
    c.executescript("""
        CREATE TABLE IF NOT EXISTS schedules(
            id INTEGER PRIMARY KEY AUTOINCREMENT, prompt TEXT NOT NULL, at TEXT NOT NULL,
            enabled INTEGER DEFAULT 1, last_day TEXT DEFAULT '');
        CREATE TABLE IF NOT EXISTS runs(
            id INTEGER PRIMARY KEY, source TEXT NOT NULL, prompt TEXT NOT NULL,
            created INTEGER NOT NULL, status TEXT NOT NULL, result TEXT DEFAULT '');
    """)
    with c:
        c.execute("UPDATE runs SET status='failed', result='运行中断，请确认后重试' "
                  "WHERE status='running' AND created<?", (int(time.time())-600,))
    return c


class Prompt(BaseModel):
    prompt: str = Field(min_length=2, max_length=12000)


class Schedule(Prompt):
    at: str = Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")


class Toggle(BaseModel):
    enabled: bool


def _require_model():
    if not (hs.get("assistant_api_key") and hs.get("assistant_provider") and hs.get("assistant_model")):
        raise HTTPException(400, "请先在「我的连接」保存文字模型、接口类型和 API Key")


def _launch(name, fn, *args):
    key = (str(current_user.get()["id"]), name)
    if key in _background and not _background[key].done():
        return
    task = asyncio.create_task(fn(*args))
    _background[key] = task

    def done(t):
        if _background.get(key) is t:
            _background.pop(key, None)
        if not t.cancelled() and t.exception():
            logger.warning("个人任务异常 %s", type(t.exception()).__name__)
    task.add_done_callback(done)


def _granted(module):
    cu = current_user.get()
    if not cu:
        return False
    if cu["role"] == "admin":
        return True
    owner = users_service.get_by_id(int(cu["id"]))
    return bool(owner and owner["status"] == "active" and module in owner["permissions"])


async def _run(ident, source, prompt):
    from app.services.ai_synthesis_service import stream_assistant_prompt
    async def generate():
        return "".join([chunk async for chunk in stream_assistant_prompt(prompt)]).strip()
    try:
        if not _granted(source):
            raise PermissionError()
        _require_model()
        result = await asyncio.wait_for(generate(), timeout=300)
        if not result:
            raise ValueError()
        status = "ok"
    except Exception:
        result, status = "文字模型未返回结果，请检查个人连接、额度和授权。", "failed"
    with closing(_db()) as c, c:
        c.execute("UPDATE runs SET status=?,result=? WHERE id=?", (status, result[:100000], ident))
    audit.record(source, "finish", outcome=status)


def _queue(source, prompt, *, schedule=None, day=None):
    prompt = prompt.strip()
    if len(prompt) < 2:
        raise HTTPException(422, "请填写任务描述")
    _require_model()
    with closing(_db()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        if c.execute("SELECT count(*) FROM runs WHERE status='running'").fetchone()[0] >= 2:
            raise HTTPException(429, "已有两个任务在运行")
        if schedule is not None and not c.execute(
            "UPDATE schedules SET last_day=? WHERE id=? AND enabled=1 AND last_day<>?",
            (day, schedule, day)
        ).rowcount:
            return
        ident = c.execute("INSERT INTO runs(source,prompt,created,status) VALUES(?,?,?,'running')",
                          (source, prompt, int(time.time()))).lastrowid
        c.execute("DELETE FROM runs WHERE source=? AND status<>'running' AND id NOT IN "
                  "(SELECT id FROM runs WHERE source=? ORDER BY id DESC LIMIT 100)", (source, source))
    _launch(("task", ident), _run, ident, source, prompt)
    audit.record(source, "scheduled" if schedule else "start")
    return {"id": ident}


def _history(source):
    with closing(_db()) as c:
        return [dict(row) for row in c.execute(
            "SELECT id,created,status,prompt,result FROM runs WHERE source=? ORDER BY id DESC LIMIT 50", (source,))]


@desk.get("")
def tasks():
    return {"runs": _history("console")}


@desk.post("")
async def start(body: Prompt):
    return _queue("console", body.prompt)


@auto.get("")
def schedules():
    with closing(_db()) as c:
        items = [dict(r) for r in c.execute("SELECT * FROM schedules ORDER BY id DESC")]
    return {"runs": _history("automation"), "items": items}


@auto.post("")
def add(body: Schedule):
    _require_model()
    if len(body.prompt.strip()) < 2:
        raise HTTPException(422, "请填写任务描述")
    with closing(_db()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        if c.execute("SELECT count(*) FROM schedules").fetchone()[0] >= 10:
            raise HTTPException(409, "最多保留 10 个定时任务")
        ident = c.execute("INSERT INTO schedules(prompt,at) VALUES(?,?)", (body.prompt.strip(),body.at)).lastrowid
    return {"id": ident}


@auto.patch("/{sid}")
def toggle(sid: int, body: Toggle):
    with closing(_db()) as c, c:
        if not c.execute("UPDATE schedules SET enabled=? WHERE id=?", (body.enabled,sid)).rowcount:
            raise HTTPException(404, "任务不存在")
    return {"ok": True}


@auto.delete("/{sid}")
def remove(sid: int):
    with closing(_db()) as c, c:
        if not c.execute("DELETE FROM schedules WHERE id=?", (sid,)).rowcount:
            raise HTTPException(404, "任务不存在")
    return {"ok": True}


@auto.post("/{sid}/run")
async def run_now(sid: int):
    with closing(_db()) as c:
        row = c.execute("SELECT prompt FROM schedules WHERE id=?", (sid,)).fetchone()
    if not row:
        raise HTTPException(404, "任务不存在")
    return _queue("automation", row["prompt"])


router.include_router(desk)
router.include_router(auto)


async def _dispatch_scheduled(sid, prompt, day):
    # Stagger simultaneous tasks. Re-check both authorization and the schedule
    # on every retry. _queue claims last_day atomically before starting work.
    for attempt in range(121):
        if attempt:
            await asyncio.sleep(15)
        if not _granted("automation"):
            return
        with closing(_db()) as c:
            if not c.execute("SELECT 1 FROM schedules WHERE id=? AND enabled=1 AND last_day<>?",
                             (sid, day)).fetchone():
                return
        try:
            _queue("automation", prompt, schedule=sid, day=day)
            return
        except HTTPException as exc:
            if exc.status_code != 429:
                break
    audit.record("automation", "skipped", outcome="failed")


async def _tick(now):
    for owner in users_service.list_users():
        if owner["status"] != "active" or owner["role"] != "user":
            continue
        token = current_user.set(owner)
        try:
            grants = set(owner["permissions"])
            if "bi" in grants and now.minute % 10 == 0 and hs.get("bi_sync_enabled"):
                from app.services.bi import sync
                _launch("bi", sync.sync_once)
            if "automation" not in grants or not _path().is_file():
                continue
            day = now.date().isoformat()
            with closing(_db()) as c:
                due = c.execute("SELECT * FROM schedules WHERE enabled=1 AND at=? AND last_day<>?",
                                (now.strftime("%H:%M"),day)).fetchall()
            for row in due:
                _launch(("schedule", row["id"]), _dispatch_scheduled, row["id"], row["prompt"], day)
        except Exception as exc:
            logger.warning("个人调度检查失败 %s", type(exc).__name__)
        finally:
            current_user.reset(token)


async def scheduler():
    previous = None
    while True:
        now = datetime.now(CST)
        minute = int(now.timestamp()) // 60
        if minute != previous:
            try:
                await _tick(now)
                previous = minute
            except Exception as exc:
                logger.warning("个人调度暂时不可用 %s", type(exc).__name__)
        await asyncio.sleep(15)
