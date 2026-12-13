"""Проверка входа без доступа к кабинетам провайдеров."""

import base64
import hashlib
import uuid
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import Response
from pg_api import app, auth, bus, oauth

real_client = httpx.AsyncClient


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["vk", "yandex"])
async def test_state(monkeypatch: pytest.MonkeyPatch, provider: oauth.Provider) -> None:
    setting = "VK_CLIENT_ID" if provider == "vk" else "YANDEX_LOGIN_CLIENT_ID"
    monkeypatch.setenv(setting, "123")
    redis = AsyncMock()
    states: dict[str, str] = {}
    redis.set.side_effect = lambda k, v, **_kwargs: states.update({k: v})
    redis.getdel.side_effect = lambda k: states.pop(k, None)
    monkeypatch.setattr(bus, "r", redis)
    exchange = AsyncMock(side_effect=ValueError)
    monkeypatch.setattr(oauth, "identity", exchange)
    base = f"/api/auth/{provider}"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://slides.localhost"
    ) as client:
        start = await client.get(f"{base}/start?next=//external.example")
        query = parse_qs(urlsplit(start.headers["location"]).query)
        state = query["state"][0]
        callback = f"{base}/callback?code=test&state="
        wrong = await client.get(callback + "invalid")
        assert "expired" in wrong.headers["location"]
        exchange.assert_not_called()
        failed = await client.get(callback + state)
        assert "failed" in failed.headers["location"]
        assert "external" not in failed.headers["location"]
        assert exchange.await_args is not None
        verifier = exchange.await_args.args[2]
        digest = hashlib.sha256(verifier.encode()).digest()
        assert query["code_challenge"] == [
            base64.urlsafe_b64encode(digest).decode().rstrip("=")
        ]
        replay = await client.get(callback + state)
        assert "expired" in replay.headers["location"]
        exchange.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["vk", "yandex"])
async def test_identity(
    monkeypatch: pytest.MonkeyPatch, provider: oauth.Provider
) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path in {"/token", "/oauth2/auth"}:
            form = parse_qs(request.content.decode())
            assert form["code_verifier"] == ["verifier"]
            if provider == "vk":
                assert form["device_id"] == ["device"]
            return httpx.Response(200, json={"access_token": "test"})
        if provider == "vk":
            return httpx.Response(
                200, json={"user": {"user_id": 45, "first_name": "Ира"}}
            )
        assert request.headers["Authorization"] == "OAuth test"
        return httpx.Response(200, json={"id": "45", "display_name": "Ира"})

    client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **_kwargs: client)
    result = await oauth.identity(provider, "code", "verifier", "state", "device")
    assert result == (f"{provider}:45", "Ира")


@pytest.mark.asyncio
async def test_identity_rejects_bad_answers(monkeypatch: pytest.MonkeyPatch) -> None:
    answers: list[dict[str, object]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return httpx.Response(200, json=answers.pop(0))
        return httpx.Response(200, json=answers.pop(0))

    transport = httpx.MockTransport(respond)
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **_kwargs: real_client(transport=transport)
    )
    # VK без device_id: обмен кода не начинаем.
    with pytest.raises(ValueError, match=r"^$"):
        await oauth.identity("vk", "code", "verifier", "state", "")
    # Пустой токен и ID не из цифр — вход не засчитывается.
    answers.append({"access_token": ""})
    with pytest.raises(ValueError, match=r"^$"):
        await oauth.identity("yandex", "code", "verifier", "state", "")
    answers += [{"access_token": "t"}, {"id": "../admin", "login": "ira"}]
    with pytest.raises(ValueError, match=r"^$"):
        await oauth.identity("yandex", "code", "verifier", "state", "")
    # Без имени в профиле — понятная подпись вместо пустоты.
    answers += [{"access_token": "t"}, {"id": "7"}]
    assert await oauth.identity("yandex", "c", "v", "s", "") == (
        "yandex:7",
        "Пользователь Яндекса",
    )


@pytest.mark.asyncio
async def test_callback_cancel_and_foreign_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("YANDEX_LOGIN_CLIENT_ID", "123")
    redis = AsyncMock()
    states: dict[str, str] = {}
    redis.set.side_effect = lambda k, v, **_kwargs: states.update({k: v})
    redis.getdel.side_effect = lambda k: states.pop(k, None)
    monkeypatch.setattr(bus, "r", redis)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://slides.localhost"
    ) as client:
        base = "/api/auth/yandex"
        start = await client.get(f"{base}/start")
        state = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
        # Пользователь отказался на странице Яндекса.
        denied = await client.get(f"{base}/callback?error=access_denied&state={state}")
        assert "cancelled" in denied.headers["location"]

        start = await client.get(f"{base}/start")
        state = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
        # Ответ пришёл в другой сессии браузера: вход не продолжаем.
        response = Response()
        auth.set_cookie(response, uuid.uuid4())
        signed = response.headers["set-cookie"].split(";")[0].split("=", 1)[1]
        client.cookies.set(auth.COOKIE, signed)
        monkeypatch.setattr(oauth, "identity", AsyncMock(side_effect=AssertionError))
        foreign = await client.get(f"{base}/callback?code=c&state={state}")
        assert "expired" in foreign.headers["location"]
