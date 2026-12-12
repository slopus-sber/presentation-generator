"""Сессии и аккаунты.

Каждый посетитель — владелец (Principal). Без входа это гость: его id лежит в подписанной cookie.
При входе или регистрации проекты гостя переходят к владельцу-пользователю.
"""

import os
import uuid

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Request, Response
from itsdangerous import BadSignature, URLSafeSerializer
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from . import access
from .db import Principal, Project, User, YandexDisk

COOKIE = "pg_sid"
COOKIE_MAX_AGE = 60 * 60 * 24 * 90
SECRET_KEY = os.environ.get("SECRET_KEY", "")
if not SECRET_KEY:
    # Ключом подписываются cookie сессий: известный ключ позволяет их подделать.
    msg = "SECRET_KEY не задан: сгенерируй ключ и добавь его в .env (см. .env.example)"
    raise RuntimeError(msg)
_signer = URLSafeSerializer(SECRET_KEY, salt="session")
_hasher = PasswordHasher()


def principal_from_cookie(raw: str | None) -> uuid.UUID | None:
    if not raw:
        return None
    try:
        return uuid.UUID(_signer.loads(raw))
    except (BadSignature, ValueError):
        return None


def set_cookie(response: Response, principal_id: uuid.UUID) -> None:
    response.set_cookie(
        COOKIE,
        _signer.dumps(str(principal_id)),
        max_age=COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=os.environ.get("COOKIE_SECURE", "0") == "1",
    )


async def current_principal(request: Request, response: Response, db: AsyncSession, create: bool = True) -> Principal | None:
    """Владелец из cookie; если cookie нет или она недействительна — новый гость."""
    pid = principal_from_cookie(request.cookies.get(COOKIE))
    if pid is not None:
        principal = await db.get(Principal, pid)
        if principal is not None:
            return principal
    if not create:
        return None
    principal = Principal()
    db.add(principal)
    await db.flush()
    set_cookie(response, principal.id)
    return principal


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def check_password(hash_: str, password: str) -> bool:
    try:
        return _hasher.verify(hash_, password)
    except VerifyMismatchError:
        return False


async def claim(db: AsyncSession, guest: Principal | None, owner: Principal) -> int:
    """Переносит проекты гостя (и его участие в чужих проектах) к пользователю. Возвращает число перенесённых проектов."""
    if guest is None or guest.user_id is not None or guest.id == owner.id:
        return 0
    result = await db.execute(update(Project).where(Project.owner_id == guest.id).values(owner_id=owner.id))
    await access.claim_memberships(db, guest.id, owner.id)
    # Подключённый гостем Яндекс Диск переходит к пользователю, если у того Диска ещё нет.
    if await db.get(YandexDisk, owner.id) is None:
        await db.execute(update(YandexDisk).where(YandexDisk.principal_id == guest.id).values(principal_id=owner.id))
    return result.rowcount or 0


async def principal_of(db: AsyncSession, user: User) -> Principal:
    principal = (await db.execute(select(Principal).where(Principal.user_id == user.id))).scalar_one_or_none()
    if principal is None:
        principal = Principal(user_id=user.id)
        db.add(principal)
        await db.flush()
    return principal
