"""Яндекс Диск: вход через Яндекс ID (OAuth 2.0 + PKCE) и загрузка экспорта.

Приложение просит только `cloud_api:disk.app_folder` (папка «Приложения/<название>»
на Диске пользователя) и `cloud_api:disk.info` (логин для подписи «Подключён
Диск …»). Токены хранятся в таблице yandex_disk зашифрованными.
Документация: .claude/docs/yandex-disk.md.
"""

import base64
import hashlib
import json
import os
import secrets
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from http import HTTPStatus
from typing import Any
from urllib.parse import quote, urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken

from . import bus
from .auth import SECRET_KEY

SCOPE = "cloud_api:disk.app_folder cloud_api:disk.info"
OAUTH_URL = "https://oauth.yandex.ru"
DISK_API = "https://cloud-api.yandex.net/v1/disk"
DISK_WEB = "https://disk.yandex.ru/client/disk"
DOCS_VIEW = "https://docs.yandex.ru/docs/view"
# Начало пути файла в ответах API Диска.
DISK_ROOT = "disk:/"
# Код подтверждения Яндекса живёт 10 минут.
STATE_TTL = 600
CALLBACK_PATH = "/api/integrations/yandex/callback"
# Сколько вариантов имени «Файл (2)», «Файл (3)»… пробовать при совпадении.
MAX_NAME_COPIES = 100

# Транспорт httpx; тесты подменяют его на httpx.MockTransport.
transport: httpx.AsyncBaseTransport | None = None


class DiskError(Exception):
    """Ошибка Диска; текст понятен пользователю."""


class DiskAuthError(DiskError):
    """Доступ к Диску отозван или истёк: нужно подключить Диск заново."""


def client_id() -> str:
    """Id приложения в oauth.yandex.ru."""
    return os.environ.get("YANDEX_CLIENT_ID", "")


def configured() -> bool:
    """Заданы ли id и секрет приложения."""
    return bool(client_id() and os.environ.get("YANDEX_CLIENT_SECRET"))


def redirect_uri(host: str, proto: str = "http") -> str:
    """Адрес возврата: YANDEX_REDIRECT_URI, иначе OAUTH_BASE_URL, иначе текущий хост.

    Должен совпадать с Redirect URI в oauth.yandex.ru.
    """
    if uri := os.environ.get("YANDEX_REDIRECT_URI", "").strip():
        return uri
    base = os.environ.get("OAUTH_BASE_URL", "").strip().rstrip("/")
    return f"{base or f'{proto}://{host}'}{CALLBACK_PATH}"


def _http() -> httpx.AsyncClient:
    """HTTP-клиент с таймаутами; загрузка файла может идти долго."""
    return httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(30, read=120))


# --- Шифрование токенов ---


def _fernet() -> Fernet:
    """Шифр токенов: ключ выводится из обязательного SECRET_KEY."""
    return Fernet(
        base64.urlsafe_b64encode(
            hashlib.sha256(f"yandex-disk:{SECRET_KEY}".encode()).digest()
        )
    )


def seal(token: str) -> str:
    """Зашифрованный токен для хранения в базе."""
    return _fernet().encrypt(token.encode()).decode()


def unseal(token: str) -> str:
    """Расшифрованный токен; чужой или битый — нужно подключить Диск заново."""
    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken:
        msg = "Подключите Яндекс Диск заново."
        raise DiskAuthError(msg) from None


# --- OAuth ---


@dataclass(slots=True)
class Tokens:
    """Токены доступа к Диску и срок действия access."""

    access: str
    refresh: str
    expires_at: datetime


def _state_key(state: str) -> str:
    """Ключ Redis для state входа."""
    return f"pg:oauth:yandex:{state}"


async def start(principal_id: uuid.UUID, next_path: str, redirect: str) -> str:
    """Запоминает state и code_verifier в Redis.

    Возвращает адрес страницы входа Яндекса.
    """
    state = secrets.token_urlsafe(24)
    verifier = secrets.token_urlsafe(48)
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .rstrip(b"=")
        .decode()
    )
    payload = {
        "principal": str(principal_id),
        "verifier": verifier,
        "next": next_path,
        "redirect": redirect,
    }
    await bus.r.set(_state_key(state), json.dumps(payload), ex=STATE_TTL)
    query = {
        "response_type": "code",
        "client_id": client_id(),
        "redirect_uri": redirect,
        "scope": SCOPE,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    return f"{OAUTH_URL}/authorize?{urlencode(query)}"


async def take_state(state: str) -> dict[str, Any] | None:
    """Достаёт и удаляет state: каждый state годится один раз."""
    raw = await bus.r.getdel(_state_key(state))
    if not raw:
        return None
    data: dict[str, Any] = json.loads(raw)
    return data


def _tokens(data: dict[str, Any]) -> Tokens:
    """Токены из ответа oauth.yandex.ru."""
    return Tokens(
        access=data["access_token"],
        refresh=data.get("refresh_token", ""),
        expires_at=datetime.now(UTC)
        + timedelta(seconds=int(data.get("expires_in", 3600))),
    )


async def _token_request(form: dict[str, str]) -> Tokens:
    """Запрос токенов; отказ Яндекса — нужно подключить Диск заново."""
    form = {
        **form,
        "client_id": client_id(),
        "client_secret": os.environ.get("YANDEX_CLIENT_SECRET", ""),
    }
    async with _http() as http:
        resp = await http.post(f"{OAUTH_URL}/token", data=form)
    if resp.status_code == HTTPStatus.BAD_REQUEST:
        msg = "Яндекс не подтвердил доступ к Диску. Подключите Диск заново."
        raise DiskAuthError(msg)
    if resp.status_code != HTTPStatus.OK:
        msg = "Яндекс ID временно недоступен. Попробуйте позже."
        raise DiskError(msg)
    return _tokens(resp.json())


async def exchange(code: str, verifier: str) -> Tokens:
    """Токены по коду подтверждения (PKCE)."""
    return await _token_request(
        {"grant_type": "authorization_code", "code": code, "code_verifier": verifier}
    )


async def refresh(refresh_token: str) -> Tokens:
    """Новые токены по refresh-токену."""
    return await _token_request(
        {"grant_type": "refresh_token", "refresh_token": refresh_token}
    )


# --- REST API Диска ---


def _check(resp: httpx.Response) -> None:
    """Ошибка Диска в понятное пользователю исключение."""
    if resp.status_code < HTTPStatus.BAD_REQUEST:
        return
    if resp.status_code in {HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN}:
        msg = "Доступ к Яндекс Диску отозван. Подключите Диск заново."
        raise DiskAuthError(msg)
    if resp.status_code in {
        HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
        HTTPStatus.INSUFFICIENT_STORAGE,
    }:
        msg = "На Яндекс Диске не хватает места для файла."
        raise DiskError(msg)
    if resp.status_code == HTTPStatus.LOCKED:
        msg = "Яндекс Диск временно ограничил загрузку. Попробуйте позже."
        raise DiskError(msg)
    msg = "Яндекс Диск не принял файл. Попробуйте ещё раз."
    raise DiskError(msg)


def _auth(token: str) -> dict[str, str]:
    """Заголовок авторизации REST API Диска."""
    return {"Authorization": f"OAuth {token}"}


async def login(token: str) -> str:
    """Логин владельца Диска для подписи в интерфейсе.

    Пусто, если Яндекс его не отдал.
    """
    async with _http() as http:
        resp = await http.get(DISK_API, headers=_auth(token))
    _check(resp)
    user: dict[str, Any] = resp.json().get("user") or {}
    name: str = user.get("display_name") or user.get("login") or ""
    return name


def _candidates(stem: str, ext: str) -> Iterator[str]:
    """Имена файла: «Итоги.pptx», «Итоги (2).pptx», «Итоги (3).pptx» и далее."""
    yield f"{stem}.{ext}"
    for n in range(2, MAX_NAME_COPIES):
        yield f"{stem} ({n}).{ext}"


@dataclass(slots=True)
class Uploaded:
    """Загруженный на Диск файл и ссылки на него."""

    name: str
    # Путь на Диске пользователя, например disk:/Приложения/<название>/Итоги.pptx.
    path: str
    # Папка в веб-интерфейсе Диска.
    folder_url: str
    # Файл в Яндекс Документах (просмотр и редактирование PPTX).
    docs_url: str


def docs_url(disk_path: str) -> str:
    """Файл в Яндекс Документах.

    В API такой ссылки нет; формат взят из веб-интерфейса Диска
    (проверено 2026-12-12).
    """
    if not disk_path.startswith(DISK_ROOT):
        return ""
    path = "/disk/" + disk_path.removeprefix(DISK_ROOT)
    query = {"url": f"ya-disk://{path}", "name": path.rsplit("/", 1)[-1]}
    return f"{DOCS_VIEW}?{urlencode(query, quote_via=quote)}"


def folder_url(disk_path: str) -> str:
    """Папка файла в веб-интерфейсе Диска.

    disk:/Приложения/X/файл.pptx → …/client/disk/Приложения/X.
    """
    rel = disk_path.removeprefix(DISK_ROOT) if disk_path.startswith(DISK_ROOT) else ""
    folder = rel.rsplit("/", 1)[0] if "/" in rel else ""
    return f"{DISK_WEB}/{quote(folder)}" if folder else DISK_WEB


async def upload(token: str, stem: str, ext: str, data: bytes, mime: str) -> Uploaded:
    """Кладёт файл в папку приложения, не перезаписывая.

    При совпадении имени добавляет «(2)», «(3)» и так далее.
    """
    async with _http() as http:
        for name in _candidates(stem, ext):
            resp = await http.get(
                f"{DISK_API}/resources/upload",
                params={"path": f"app:/{name}", "overwrite": "false"},
                headers=_auth(token),
            )
            if resp.status_code == HTTPStatus.CONFLICT:
                continue
            _check(resp)
            href = resp.json()["href"]
            put = await http.put(href, content=data, headers={"Content-Type": mime})
            _check(put)
            meta = await http.get(
                f"{DISK_API}/resources",
                params={"path": f"app:/{name}", "fields": "path"},
                headers=_auth(token),
            )
            path = f"app:/{name}"
            if meta.status_code == HTTPStatus.OK:
                path = str(meta.json().get("path", path))
            return Uploaded(
                name=name,
                path=path,
                folder_url=folder_url(path),
                docs_url=docs_url(path),
            )
    msg = "В папке приложения на Диске слишком много файлов с таким именем."
    raise DiskError(msg)
