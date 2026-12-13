"""Вход через VK ID и Яндекс ID по коду авторизации с PKCE."""

import base64
import hashlib
import json
import os
import re
import secrets
from typing import Annotated, Literal
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.dialects.postgresql import insert

from . import auth, bus
from .db import Session, User

router = APIRouter(prefix="/api/auth")
# Куда вернуть после входа, если страница не задана.
HOME = "/projects"
Provider = Literal["vk", "yandex"]
ISSUERS = {"vk": "https://id.vk.com", "yandex": "https://oauth.yandex.ru"}
TTL = 600


def client_id(provider: str) -> str:
    """Читает публичный ID приложения из окружения."""
    setting = "VK_CLIENT_ID" if provider == "vk" else "YANDEX_LOGIN_CLIENT_ID"
    return os.getenv(setting, "").strip()


@router.get("/providers")
def providers() -> list[str]:
    """Возвращает только настроенные способы входа."""
    return [p for p in ISSUERS if client_id(p)]


def redirect_uri(provider: Provider) -> str:
    """Использует настроенный адрес сайта независимо от заголовка Host."""
    base = os.getenv("OAUTH_BASE_URL", "http://localhost:8080").rstrip("/")
    return f"{base}/api/auth/{provider}/callback"


def failure(reason: str, target: str = HOME) -> RedirectResponse:
    """Возвращает на форму без кода и ответа провайдера."""
    query = urlencode({"oauth_error": reason, "next": target})
    return RedirectResponse(
        f"/login?{query}", 303, headers={"Cache-Control": "no-store"}
    )


def key(provider: Provider, state: str, nonce: str) -> str:
    """Привязывает одноразовый запрос к браузеру и провайдеру."""
    return (
        f"oauth:{provider}:" + hashlib.sha256(f"{state}.{nonce}".encode()).hexdigest()
    )


@router.get("/{provider}/start")
async def start(
    provider: Provider,
    request: Request,
    destination: Annotated[str, Query(alias="next")] = HOME,
) -> RedirectResponse:
    """Начинает вход и сохраняет секрет PKCE на десять минут."""
    target = (
        destination
        if re.fullmatch(r"/(?:projects|p/[0-9a-fA-F-]{36})?", destination)
        else HOME
    )
    if not client_id(provider):
        return failure("disabled", target)
    state, nonce, verifier = (
        secrets.token_urlsafe(32),
        secrets.token_urlsafe(32),
        secrets.token_urlsafe(64),
    )
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .decode()
        .rstrip("=")
    )
    session = str(auth.principal_from_cookie(request.cookies.get(auth.COOKIE)))
    data = json.dumps([verifier, target, session])
    await bus.r.set(key(provider, state, nonce), data, ex=TTL)
    uri = redirect_uri(provider)
    params = urlencode(
        {
            "client_id": client_id(provider),
            "response_type": "code",
            "redirect_uri": uri,
            "scope": "vkid.personal_info" if provider == "vk" else "login:info",
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    response = RedirectResponse(
        f"{ISSUERS[provider]}/authorize?{params}",
        303,
        headers={"Cache-Control": "no-store"},
    )
    response.set_cookie(
        "oauth_nonce",
        nonce,
        max_age=TTL,
        httponly=True,
        secure=uri.startswith("https://"),
        samesite="lax",
        path=f"/api/auth/{provider}/callback",
    )
    return response


async def _vk_profile(
    client: httpx.AsyncClient, app_id: str, token: str
) -> tuple[object, str]:
    """ID и имя пользователя VK ID."""
    result = await client.post(
        "https://id.vk.com/oauth2/user_info",
        data={"client_id": app_id, "access_token": token},
    )
    profile = result.raise_for_status().json()["user"]
    first = profile.get("first_name") or ""
    last = profile.get("last_name") or ""
    return profile["user_id"], f"{first} {last}".strip() or "Пользователь ВК"


async def _yandex_profile(client: httpx.AsyncClient, token: str) -> tuple[object, str]:
    """ID и имя пользователя Яндекс ID."""
    result = await client.get(
        "https://login.yandex.ru/info?format=json",
        headers={"Authorization": f"OAuth {token}"},
    )
    profile = result.raise_for_status().json()
    name = (
        profile.get("real_name")
        or profile.get("display_name")
        or profile.get("login")
        or "Пользователь Яндекса"
    )
    return profile["id"], str(name)


async def identity(
    provider: Provider, code: str, verifier: str, state: str, device_id: str
) -> tuple[str, str]:
    """Обменивает код на токен и получает ID и имя из профиля."""
    data = {
        "client_id": client_id(provider),
        "grant_type": "authorization_code",
        "code": code,
        "code_verifier": verifier,
        "redirect_uri": redirect_uri(provider),
    }
    if provider == "vk":
        if not device_id:
            raise ValueError
        data.update(device_id=device_id, state=state)
    endpoint = "/oauth2/auth" if provider == "vk" else "/token"
    async with httpx.AsyncClient(timeout=10) as client:
        result = await client.post(ISSUERS[provider] + endpoint, data=data)
        token = result.raise_for_status().json()["access_token"]
        if not isinstance(token, str) or not token:
            raise ValueError
        if provider == "vk":
            uid, name = await _vk_profile(client, data["client_id"], token)
        else:
            uid, name = await _yandex_profile(client, token)
    if not re.fullmatch(r"\d{1,64}", str(uid), flags=re.ASCII):
        raise ValueError
    return f"{provider}:{uid}", str(name)[:200]


async def _pending(
    provider: Provider, request: Request
) -> tuple[str, str, str] | RedirectResponse:
    """Начатый этим браузером вход: verifier, куда вернуться и state; иначе — отказ."""
    nonce = request.cookies.get("oauth_nonce")
    state = request.query_params.get("state")
    raw = None
    if nonce and state and client_id(provider):
        raw = await bus.r.getdel(key(provider, state, nonce))
    if not raw or not state:
        return failure("expired")
    verifier, target, session = json.loads(raw)
    if session != str(auth.principal_from_cookie(request.cookies.get(auth.COOKIE))):
        return failure("expired", target)
    return verifier, target, state


async def _social(
    provider: Provider, request: Request, pending: tuple[str, str, str]
) -> tuple[str, str] | RedirectResponse:
    """Id и имя пользователя у провайдера; отказ или сбой — переход с причиной."""
    verifier, target, state = pending
    params = request.query_params
    if params.get("error") or not params.get("code"):
        reason = "cancelled" if params.get("error") == "access_denied" else "failed"
        return failure(reason, target)
    try:
        return await identity(
            provider, params["code"], verifier, state, params.get("device_id", "")
        )
    except (httpx.HTTPError, KeyError, TypeError, ValueError):
        return failure("failed", target)


@router.get("/{provider}/callback")
async def callback(provider: Provider, request: Request) -> RedirectResponse:
    """Проверяет ответ провайдера и переносит проекты гостя в аккаунт."""
    pending = await _pending(provider, request)
    if isinstance(pending, RedirectResponse):
        return pending
    target = pending[1]
    found = await _social(provider, request, pending)
    if isinstance(found, RedirectResponse):
        return found
    return await _sign_in(provider, request, target, found)


async def _sign_in(
    provider: Provider, request: Request, target: str, found: tuple[str, str]
) -> RedirectResponse:
    """Вход пользователя провайдера; заблокированного возвращает на форму."""
    social_id, name = found
    response = RedirectResponse(
        target,
        303,
        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    )
    response.delete_cookie("oauth_nonce", path=f"/api/auth/{provider}/callback")
    async with Session() as db:
        guest = await auth.known_principal(request, db)
        stmt = insert(User).values(social_id=social_id, name=name)
        stmt = stmt.on_conflict_do_update(
            index_elements=[User.social_id], set_={"name": name}
        )
        user = (await db.execute(stmt.returning(User))).scalar_one()
        if user.blocked:
            return failure("blocked", target)
        owner = await auth.principal_of(db, user)
        moved = await auth.claim(db, guest, owner)
        await db.commit()
        auth.set_cookie(response, owner.id)
    if target == HOME and moved:
        response.headers["location"] = f"/projects?moved={moved}"
    return response
