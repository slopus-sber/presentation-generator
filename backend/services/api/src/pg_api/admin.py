"""Админка: вход администратора из .env, список пользователей и их блокировка.

Учётная запись одна: ADMIN_LOGIN и ADMIN_PASSWORD_HASH (scrypt, формат —
hash_password). Без них админка выключена и отвечает 404. Сессия — отдельная
подписанная cookie с ограниченным сроком; соль подписи включает хеш пароля,
поэтому смена пароля завершает все сессии администратора.
"""

import asyncio
import hashlib
import hmac
import os
import secrets
import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from itsdangerous import BadSignature, URLSafeTimedSerializer
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import access, auth
from .db import Principal, Project, ProjectMember, User
from .routes import Db

COOKIE = "pg_admin"
COOKIE_PATH = "/api/admin"
SESSION_MAX_AGE = 60 * 60 * 8
# Параметры scrypt: 16 МиБ памяти на проверку.
SCRYPT_N, SCRYPT_R, SCRYPT_P = 2**14, 8, 1
DISABLED = "Админка выключена: в настройках сервиса не задан администратор"
WRONG = "Неверный логин или пароль"
# Проверки пароля идут по одной: подбор медленный, память под scrypt не растёт.
_verify_lock = asyncio.Lock()

router = APIRouter(prefix="/api/admin")


def hash_password(password: str, salt: bytes | None = None) -> str:
    """Хеш пароля: scrypt:N:r:p:соль-hex:хеш-hex.

    Без «$»: иначе .env и docker compose подставили бы в хеш переменные.
    """
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode(), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P
    )
    return f"scrypt:{SCRYPT_N}:{SCRYPT_R}:{SCRYPT_P}:{salt.hex()}:{digest.hex()}"


def check_password(stored: str, password: str) -> bool:
    """Совпадает ли пароль с хешем; испорченный хеш — не совпадает."""
    try:
        scheme, n, r, p, salt, digest = stored.split(":")
        if scheme != "scrypt":
            return False
        actual = hashlib.scrypt(
            password.encode(),
            salt=bytes.fromhex(salt),
            n=int(n),
            r=int(r),
            p=int(p),
            maxmem=64 * 1024 * 1024,
        )
        return hmac.compare_digest(actual, bytes.fromhex(digest))
    except ValueError:
        return False


def _account() -> tuple[str, str]:
    """Логин и хеш пароля администратора; не заданы — админка выключена (404)."""
    login = os.environ.get("ADMIN_LOGIN", "")
    hash_ = os.environ.get("ADMIN_PASSWORD_HASH", "")
    if not login or not hash_:
        raise HTTPException(404, DISABLED)
    return login, hash_


def _signer(hash_: str) -> URLSafeTimedSerializer:
    """Подпись cookie администратора."""
    return URLSafeTimedSerializer(auth.SECRET_KEY, salt=f"admin:{hash_}")


def require_admin(request: Request) -> None:
    """Пропускает только с действующей cookie администратора; иначе 401."""
    login, hash_ = _account()
    raw = request.cookies.get(COOKIE)
    try:
        ok = (
            raw is not None
            and _signer(hash_).loads(raw, max_age=SESSION_MAX_AGE) == login
        )
    except BadSignature:
        ok = False
    if not ok:
        raise HTTPException(401, "Войдите в админку")


Admin = Annotated[None, Depends(require_admin)]


class LoginIn(BaseModel):
    """Данные входа администратора."""

    login: str = Field(max_length=200)
    password: str = Field(max_length=200)


@router.post(
    "/login",
    responses={401: {"description": WRONG}, 404: {"description": "Админка выключена"}},
)
async def admin_login(body: LoginIn, response: Response) -> dict[str, bool]:
    """Вход администратора: ставит cookie сессии админки."""
    login, hash_ = _account()
    async with _verify_lock:
        # Пароль проверяем и при неверном логине: по времени ответа логин не узнать.
        password_ok = await asyncio.to_thread(check_password, hash_, body.password)
    if not (hmac.compare_digest(body.login.encode(), login.encode()) and password_ok):
        raise HTTPException(401, WRONG)
    response.set_cookie(
        COOKIE,
        _signer(hash_).dumps(login),
        max_age=SESSION_MAX_AGE,
        path=COOKIE_PATH,
        httponly=True,
        samesite="strict",
        secure=os.environ.get("COOKIE_SECURE", "0") == "1",
    )
    return {"ok": True}


@router.post("/logout")
async def admin_logout(response: Response) -> dict[str, bool]:
    """Выход из админки."""
    response.delete_cookie(COOKIE, path=COOKIE_PATH)
    return {"ok": True}


def _user_view(user: User) -> dict[str, Any]:
    """Пользователь для таблицы админки."""
    return {
        "id": str(user.id),
        "email": user.email,
        "name": user.name,
        "social": user.social_id is not None,
        "blocked": user.blocked,
        "created_at": user.created_at,
    }


@router.get("/users", responses={401: {"description": "Нет сессии администратора"}})
async def list_users(_: Admin, db: Db) -> list[dict[str, Any]]:
    """Все аккаунты, новые сверху."""
    users = await db.scalars(select(User).order_by(User.created_at.desc()))
    return [_user_view(u) for u in users]


async def _kick(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Открытые сокеты пользователя перепроверяют доступ и закрываются."""
    principal = select(Principal.id).where(Principal.user_id == user_id)
    owned = select(Project.id).where(Project.owner_id.in_(principal))
    joined = select(ProjectMember.project_id).where(
        ProjectMember.principal_id.in_(principal)
    )
    for project_id in await db.scalars(owned.union(joined)):
        await access.notify(project_id)


async def _set_blocked(
    db: AsyncSession, user_id: uuid.UUID, *, blocked: bool
) -> dict[str, Any]:
    """Меняет блокировку; нет пользователя — 404."""
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "Пользователь не найден")
    user.blocked = blocked
    await db.commit()
    if blocked:
        await _kick(db, user_id)
    return _user_view(user)


_USER_ERRORS: dict[int | str, dict[str, Any]] = {
    401: {"description": "Нет сессии администратора"},
    404: {"description": "Пользователь не найден"},
}


@router.post("/users/{user_id}/block", responses=_USER_ERRORS)
async def block(user_id: uuid.UUID, _: Admin, db: Db) -> dict[str, Any]:
    """Блокирует: вход закрыт, сессии и сокеты пользователя перестают действовать."""
    return await _set_blocked(db, user_id, blocked=True)


@router.post("/users/{user_id}/unblock", responses=_USER_ERRORS)
async def unblock(user_id: uuid.UUID, _: Admin, db: Db) -> dict[str, Any]:
    """Снимает блокировку."""
    return await _set_blocked(db, user_id, blocked=False)
