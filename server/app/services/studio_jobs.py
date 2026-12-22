"""Durable status and one submission per active prompt in an account."""
from __future__ import annotations

import json
import sqlite3
import time
from contextlib import closing, contextmanager

from app.services.studio_media import studio_root


# Allow the worker to finish after the browser stops automatic status checks.
WORKER_LIMIT_SECONDS = 600


@contextmanager
def _database():
    root = studio_root()
    root.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(root / "jobs.sqlite3", timeout=5)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("""CREATE TABLE IF NOT EXISTS jobs (
            owner TEXT NOT NULL, id TEXT NOT NULL, prompt_hash TEXT NOT NULL,
            created REAL NOT NULL, status TEXT NOT NULL, result TEXT, error TEXT,
            PRIMARY KEY (owner, id)
        )""")
        db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS studio_active_prompt
            ON jobs (owner, prompt_hash) WHERE status = 'running'""")
        db.execute("""CREATE TABLE IF NOT EXISTS job_aliases (
            owner TEXT NOT NULL, id TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (owner, id)
        )""")
        yield db


def reserve(owner: str, task_id: str, prompt_hash: str) -> tuple[str, bool]:
    with _database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("UPDATE jobs SET status='unknown', error=? WHERE owner=? AND status='running' AND created<?",
                   ("等待任务状态超时，请检查上游记录。", owner, time.time() - WORKER_LIMIT_SECONDS - 30))
        same_id = db.execute("SELECT id FROM jobs WHERE owner=? AND id=? UNION ALL "
                             "SELECT target FROM job_aliases WHERE owner=? AND id=?",
                             (owner, task_id, owner, task_id)).fetchone()
        if same_id:
            return same_id["id"], False
        active = db.execute("SELECT id FROM jobs WHERE owner=? AND prompt_hash=? AND status='running'",
                            (owner, prompt_hash)).fetchone()
        if active:
            db.execute("INSERT INTO job_aliases (owner,id,target) VALUES (?,?,?)", (owner, task_id, active["id"]))
            return active["id"], False
        db.execute("INSERT INTO jobs (owner,id,prompt_hash,created,status) VALUES (?,?,?,?, 'running')",
                   (owner, task_id, prompt_hash, time.time()))
        return task_id, True


def finish(owner: str, task_id: str, *, result: dict | None = None, error: str | None = None) -> None:
    with _database() as db:
        db.execute("UPDATE jobs SET status=?, result=?, error=? WHERE owner=? AND id=?",
                   ("done" if result is not None else "failed", json.dumps(result) if result is not None else None,
                    error, owner, task_id))


def status(owner: str, task_id: str) -> dict | None:
    with _database() as db:
        job = db.execute("SELECT id, status, result, error, created FROM jobs WHERE owner=? AND id IN "
                         "(?, (SELECT target FROM job_aliases WHERE owner=? AND id=?))",
                         (owner, task_id, owner, task_id)).fetchone()
    if not job:
        return None
    state = job["status"]
    error = job["error"]
    if state == "running" and time.time() - job["created"] > WORKER_LIMIT_SECONDS + 30:
        state = "unknown"
        error = "等待任务状态超时，请检查上游记录。"
    return {"task_id": job["id"], "status": state, "result": json.loads(job["result"]) if job["result"] else None,
            "error": error, "created_at": int(job["created"] * 1000)}
