"""Auth: register / login / logout / me + admin user management."""
from __future__ import annotations

import time
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel

from app.core.config import settings
from app.core import audit
from app.core.security import (
    ADMIN_ID,
    hash_password,
    issue_session,
    require_admin,
    require_user,
    require_user_info,
    verify_password,
)
from app.core import users as users_service

router = APIRouter()

# ── Login brute-force throttle (in-memory, per client IP) ────────────────────
# Single-worker app, so a process-local dict is enough. Caps repeated failed
# logins from one source; successful login clears the counter.
_LOGIN_FAILS: dict[str, List[float]] = {}
_LOGIN_WINDOW = 300.0   # seconds: failures older than this don't count
_LOGIN_MAX = 8          # failures allowed within the window before lockout


def _client_key(request: Request) -> str:
    # Behind nginx the socket peer is 127.0.0.1; honour the first X-Forwarded-For
    # hop (nginx sets it). Falls back to the socket peer.
    xff = request.headers.get("x-forwarded-for", "")
    ip = (xff.split(",")[0].strip() if xff else "") or (request.client.host if request.client else "unknown")
    return ip


def _login_guard(key: str) -> None:
    now = time.time()
    if len(_LOGIN_FAILS) > 5000:  # bound memory: drop fully-expired buckets
        for k in [k for k, ts in _LOGIN_FAILS.items() if all(now - t >= _LOGIN_WINDOW for t in ts)]:
            _LOGIN_FAILS.pop(k, None)
    fails = [t for t in _LOGIN_FAILS.get(key, []) if now - t < _LOGIN_WINDOW]
    _LOGIN_FAILS[key] = fails
    if len(fails) >= _LOGIN_MAX:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                            detail="登录尝试过于频繁，请稍后再试（约 5 分钟）。")


def _login_fail(key: str) -> None:
    _LOGIN_FAILS.setdefault(key, []).append(time.time())


def _login_ok(key: str) -> None:
    _LOGIN_FAILS.pop(key, None)


def _set_cookie(response: Response, token: str, remember: bool = True) -> None:
    response.set_cookie(
        key=settings.session_cookie_name,
        value=token,
        max_age=settings.session_max_age_seconds if remember else None,
        httponly=True,
        samesite="lax",
        secure=bool(settings.cookie_domain),
        path="/",
        domain=settings.cookie_domain or None,
    )


class LoginBody(BaseModel):
    username: str            # admin username OR a registered user's email
    password: str
    remember: bool = True


class LoginOk(BaseModel):
    username: str
    role: str
    permissions: List[str] = []
    position: str = ""


@router.post("/login", response_model=LoginOk)
def login(body: LoginBody, response: Response, request: Request) -> LoginOk:
    from app.core import hub_settings as _hs
    key = _client_key(request)
    account = body.username.strip()
    # Never log an unrecognised login string (it may be a pasted password).
    def login_event(outcome, uid=None, name=None):
        audit.record("auth", "login", outcome=outcome,
                     actor_id=str(uid) if uid is not None else None,
                     actor_name=name or "未验证账号",
                     target=request.client.host if request.client else "")
    try:
        _login_guard(key)
    except HTTPException:
        login_event("denied")
        raise

    # Admin path (env / hub_settings password).
    effective_hash = _hs.get("password_hash") or settings.admin_password_hash
    if account == settings.admin_user and verify_password(body.password, effective_hash):
        _login_ok(key)
        _set_cookie(response, issue_session(ADMIN_ID, "admin"), body.remember)
        login_event("ok", ADMIN_ID, settings.admin_user)
        return LoginOk(username=settings.admin_user, role="admin")

    # Registered-user path (email + password, must be active).
    try:
        u = users_service.verify_login(account, body.password)
    except ValueError as e:
        _login_fail(key)
        login_event("failed", name=settings.admin_user if account == settings.admin_user else None)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(e))
    _login_ok(key)
    _set_cookie(response, issue_session(u["id"], u.get("role", "user")), body.remember)
    login_event("ok", u["id"], u["email"])
    return LoginOk(
        username=u["email"],
        role=u.get("role", "user"),
        permissions=u.get("permissions", []) or [],
        position=u.get("position", ""),
    )


class RegisterBody(BaseModel):
    email: str
    password: str


@router.post("/register")
def register(body: RegisterBody) -> dict:
    try:
        registered = users_service.create_user(body.email, body.password)
        audit.record("auth", "register", actor_id=str(registered["id"]), actor_name=registered["email"])
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    return {"ok": True, "message": "注册成功，待管理员审批后即可登录"}


@router.post("/logout")
def logout(response: Response) -> dict:
    from app.core.security import current_user
    if current_user.get():
        audit.record("auth", "logout")
    response.delete_cookie(
        key=settings.session_cookie_name,
        path="/",
        domain=settings.cookie_domain or None,
    )
    return {"ok": True}


@router.get("/me", response_model=LoginOk)
def me(cu: dict = Depends(require_user_info)) -> LoginOk:
    return LoginOk(
        username=cu["email"],
        role=cu.get("role", "user"),
        permissions=cu.get("permissions", []) or [],
        position=cu.get("position", ""),
    )


class ChangePasswordBody(BaseModel):
    old_password: str
    new_password: str


@router.post("/change-password")
def change_password(body: ChangePasswordBody, _user: str = Depends(require_admin)) -> dict:
    if not verify_password(body.old_password, settings.admin_password_hash):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="旧密码错误")
    if len(body.new_password) < 8:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="新密码至少8位")
    new_hash = hash_password(body.new_password)
    from app.core import hub_settings as _hs
    _hs.save({"password_hash": new_hash})
    settings.admin_password_hash = new_hash
    audit.record("auth", "change_password")
    return {"ok": True}


@router.get("/verify", status_code=204)
def verify(_user: str = Depends(require_user)) -> None:
    return None


# ── Admin: user management ────────────────────────────────────────────────────

@router.get("/admin/users")
def admin_list_users(_user: str = Depends(require_admin)) -> List[dict]:
    return users_service.list_users()


def _target_account(uid: int) -> dict:
    # Resolve server-side before modification, including before deleting the user.
    row = users_service.get_by_id(uid)
    if not row:
        raise HTTPException(404, "用户不存在")
    return {"account": row["email"]}


class StatusBody(BaseModel):
    status: str


@router.post("/admin/users/{uid}/status")
def admin_set_status(uid: int, body: StatusBody, _user: str = Depends(require_admin)) -> dict:
    try:
        target = _target_account(uid)
        users_service.set_status(uid, body.status)
        audit.record("users", "status_" + body.status, target=str(uid), detail=target)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    return {"ok": True}


class ResetPwBody(BaseModel):
    new_password: str


@router.post("/admin/users/{uid}/reset-password")
def admin_reset_password(uid: int, body: ResetPwBody, _user: str = Depends(require_admin)) -> dict:
    try:
        target = _target_account(uid)
        users_service.reset_password(uid, body.new_password)
        audit.record("users", "reset_password", target=str(uid), detail=target)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    return {"ok": True}


@router.delete("/admin/users/{uid}")
def admin_delete_user(uid: int, _user: str = Depends(require_admin)) -> dict:
    target = _target_account(uid)
    users_service.delete_user(uid)
    audit.record("users", "delete", target=str(uid), detail=target)
    return {"ok": True}


# ── Admin: module authorization ───────────────────────────────────────────────

@router.get("/admin/permissions-catalog")
def admin_permissions_catalog(_user: str = Depends(require_admin)) -> dict:
    """Grantable modules + position presets — the source of truth for the UI."""
    from app.core import permissions as perm
    return {"modules": perm.MODULE_CATALOG, "positions": perm.POSITION_PRESETS}


class PermissionsBody(BaseModel):
    position: str = ""
    permissions: List[str] = []


@router.post("/admin/users/{uid}/permissions")
def admin_set_permissions(uid: int, body: PermissionsBody, _user: str = Depends(require_admin)) -> dict:
    from app.core import permissions as perm
    clean = perm.sanitize_permissions(body.permissions)
    before = set((users_service.get_by_id(uid) or {}).get("permissions") or [])
    try:
        u = users_service.set_permissions(uid, body.position, clean)
        audit.record("users", "permissions", target=str(uid),
                     detail={"account": u["email"], "added": sorted(set(clean) - before),
                             "removed": sorted(before - set(clean))})
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    return {"ok": True, "position": u.get("position", ""), "permissions": u.get("permissions", [])}
