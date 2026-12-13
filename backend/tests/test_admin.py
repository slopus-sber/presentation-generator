"""Админка: вход администратора, блокировка и разблокировка пользователей."""

import uuid
from collections.abc import AsyncIterator

import httpx
import pytest
import pytest_asyncio
from api_harness import PASSWORD, Api, api
from pg_api import admin, app, auth, ws
from pg_api.db import Principal, Project, User
from sqlalchemy import select

__all__ = ["api"]

ADMIN_PASSWORD = f"admin-{uuid.uuid4().hex}"


def test_password_hash() -> None:
    stored = admin.hash_password(ADMIN_PASSWORD)
    assert stored.startswith("scrypt:")
    assert "$" not in stored
    assert ADMIN_PASSWORD not in stored
    assert admin.check_password(stored, ADMIN_PASSWORD)
    assert not admin.check_password(stored, ADMIN_PASSWORD + "x")
    assert not admin.check_password("мусор", ADMIN_PASSWORD)
    assert not admin.check_password("scrypt:1:2:3:zz:zz", ADMIN_PASSWORD)


@pytest_asyncio.fixture
async def admin_client(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    """Отдельный браузер администратора; учётная запись — из окружения."""
    del api  # фикстура подменяет базу приложения
    monkeypatch.setenv("ADMIN_LOGIN", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD_HASH", admin.hash_password(ADMIN_PASSWORD))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _admin_login(client: httpx.AsyncClient) -> None:
    resp = await client.post(
        "/api/admin/login", json={"login": "admin", "password": ADMIN_PASSWORD}
    )
    assert resp.status_code == httpx.codes.OK, resp.text


@pytest.mark.asyncio
async def test_disabled_without_env(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ADMIN_LOGIN", raising=False)
    monkeypatch.delenv("ADMIN_PASSWORD_HASH", raising=False)
    resp = await api.client.post("/api/admin/login", json={"login": "", "password": ""})
    assert resp.status_code == httpx.codes.NOT_FOUND
    assert (await api.client.get("/api/admin/users")).status_code == 404


@pytest.mark.asyncio
async def test_login_required(
    admin_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    for login, password in (("admin", "wrong"), ("other", ADMIN_PASSWORD)):
        resp = await admin_client.post(
            "/api/admin/login", json={"login": login, "password": password}
        )
        assert resp.status_code == httpx.codes.UNAUTHORIZED
    assert (await admin_client.get("/api/admin/users")).status_code == 401
    # Cookie сессии пользователя или подделка не дают доступа.
    admin_client.cookies.set(admin.COOKIE, "forged", path=admin.COOKIE_PATH)
    assert (await admin_client.get("/api/admin/users")).status_code == 401
    unknown = f"/api/admin/users/{uuid.uuid4()}/block"
    assert (await admin_client.post(unknown)).status_code == 401
    admin_client.cookies.clear()

    await _admin_login(admin_client)
    assert (await admin_client.get("/api/admin/users")).status_code == 200
    assert (await admin_client.post(unknown)).status_code == 404
    # Новый пароль в .env завершает старые сессии администратора.
    monkeypatch.setenv("ADMIN_PASSWORD_HASH", admin.hash_password("new-password"))
    assert (await admin_client.get("/api/admin/users")).status_code == 401
    resp = await admin_client.post("/api/admin/logout")
    assert 'pg_admin=""' in resp.headers["set-cookie"]
    assert "Max-Age=0" in resp.headers["set-cookie"]


@pytest.mark.asyncio
async def test_block_and_unblock(
    api: Api, admin_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    email = f"user-{uuid.uuid4().hex[:8]}@example.ru"
    await api.register(email)
    async with api.session() as db:
        user = (await db.execute(select(User).where(User.email == email))).scalar_one()
        principal = (
            await db.execute(select(Principal).where(Principal.user_id == user.id))
        ).scalar_one()
        project = Project(owner_id=principal.id, title="Итоги года", status="ready")
        db.add(project)
        await db.commit()
    monkeypatch.setattr(ws, "Session", api.session)
    assert (await ws._role(project.id, principal.id))[0] == "owner"

    await _admin_login(admin_client)
    users = (await admin_client.get("/api/admin/users")).json()
    assert [u["blocked"] for u in users if u["email"] == email] == [False]
    assert "password_hash" not in users[0]

    resp = await admin_client.post(f"/api/admin/users/{user.id}/block")
    assert resp.json()["blocked"] is True
    # Сессия пользователя больше не действует: он снова гость.
    assert (await api.client.get("/api/me")).json() == {"user": None}
    login = {"email": email, "password": PASSWORD}
    resp = await api.client.post("/api/auth/login", json=login)
    assert resp.status_code == httpx.codes.FORBIDDEN
    assert resp.json()["detail"] == auth.BLOCKED
    # Открытые сокеты перепроверяют доступ и закрываются.
    assert (str(project.id), {"t": "access"}) in api.events
    assert (await ws._role(project.id, principal.id))[0] is None

    resp = await admin_client.post(f"/api/admin/users/{user.id}/unblock")
    assert resp.json()["blocked"] is False
    resp = await api.client.post("/api/auth/login", json=login)
    assert resp.status_code == httpx.codes.OK
    assert (await ws._role(project.id, principal.id))[0] == "owner"
