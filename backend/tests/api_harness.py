"""Сервис api в тестах: база SQLite в памяти, очередь, события и хранилище — в памяти.

PostgreSQL, Redis и S3 в тестах не нужны: HTTP-обработчики работают как в проде,
а побочные эффекты (задания generator, события WebSocket, файлы) складываются
в списки и словари, которые тест проверяет.
"""

import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest
import pytest_asyncio
from pg_api import app, bus, routes
from pg_api.db import Base
from pg_core.models import Job
from sqlalchemy import BigInteger
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.pool import StaticPool
from sqlalchemy.sql.compiler import TypeCompiler

# Пароль тестовых аккаунтов: случайный на каждый запуск.
PASSWORD = f"pw-{uuid.uuid4().hex}"


@compiles(JSONB, "sqlite")
def _jsonb_as_json(_type: JSONB, _compiler: TypeCompiler, **_kw: Any) -> str:
    """В SQLite нет JSONB: тот же документ хранится как JSON."""
    return "JSON"


@compiles(BigInteger, "sqlite")
def _bigint_as_integer(_type: BigInteger, _compiler: TypeCompiler, **_kw: Any) -> str:
    """Автоинкремент в SQLite есть только у INTEGER PRIMARY KEY (журнал правок)."""
    return "INTEGER"


class MemoryStorage:
    """Хранилище файлов в памяти вместо S3."""

    def __init__(self) -> None:
        """Пустое хранилище."""
        self.files: dict[str, bytes] = {}

    async def ensure_bucket(self) -> None:
        """Бакет в памяти всегда есть."""

    async def put(
        self, key: str, data: bytes, content_type: str = "application/octet-stream"
    ) -> None:
        """Записывает объект."""
        del content_type
        self.files[key] = data

    async def get(self, key: str) -> bytes:
        """Содержимое объекта."""
        return self.files[key]

    async def exists(self, key: str) -> bool:
        """Есть ли объект."""
        return key in self.files

    async def delete_prefix(self, prefix: str) -> None:
        """Удаляет объекты с префиксом."""
        for key in [k for k in self.files if k.startswith(prefix)]:
            del self.files[key]


class MemoryRedis:
    """Те команды Redis, что нужны HTTP-обработчикам, — в памяти."""

    def __init__(self) -> None:
        """Пустой Redis."""
        self.values: dict[str, Any] = {}
        self.hashes: dict[str, dict[str, Any]] = {}
        self.published: list[tuple[str, Any]] = []

    async def ping(self) -> bool:
        """Связь есть."""
        return True

    async def get(self, key: str) -> Any:
        """Значение ключа или None."""
        return self.values.get(key)

    async def set(self, key: str, value: Any, **_options: Any) -> bool:
        """Записывает значение; срок жизни в тестах не нужен."""
        self.values[key] = value
        return True

    async def getdel(self, key: str) -> Any:
        """Достаёт и удаляет значение."""
        return self.values.pop(key, None)

    async def hset(self, key: str, field_name: str, value: Any) -> int:
        """Поле хэша."""
        self.hashes.setdefault(key, {})[field_name] = value
        return 1

    async def hgetall(self, key: str) -> dict[str, Any]:
        """Все поля хэша."""
        return dict(self.hashes.get(key, {}))

    async def hdel(self, key: str, *fields: str) -> int:
        """Удаляет поля хэша."""
        table = self.hashes.get(key, {})
        return sum(table.pop(name, None) is not None for name in fields)

    async def expire(self, key: str, seconds: int) -> bool:
        """Срок жизни в тестах не нужен."""
        del key, seconds
        return True

    async def publish(self, channel: str, message: Any) -> int:
        """Сообщение в канал."""
        self.published.append((channel, message))
        return 0


@dataclass
class Api:
    """Клиент api и то, что обработчики отправили наружу."""

    client: httpx.AsyncClient
    session: async_sessionmaker[AsyncSession]
    storage: MemoryStorage
    jobs: list[Job] = field(default_factory=list)
    events: list[tuple[str, dict[str, Any]]] = field(default_factory=list)

    async def register(self, email: str = "", password: str = PASSWORD) -> None:
        """Регистрирует посетителя клиента под новой почтой."""
        email = email or f"user-{uuid.uuid4().hex[:8]}@example.ru"
        resp = await self.client.post(
            "/api/auth/register",
            json={"email": email, "password": password, "name": "Анна"},
        )
        assert resp.status_code == httpx.codes.OK, resp.text

    def events_of(self, kind: str) -> list[dict[str, Any]]:
        """События WebSocket нужного вида."""
        return [event for _, event in self.events if event.get("t") == kind]


@pytest_asyncio.fixture
async def api(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Api]:
    """Сервис api на SQLite с перехватом очереди, событий и файлов."""
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session = async_sessionmaker(engine, expire_on_commit=False)

    async def get_db() -> AsyncIterator[AsyncSession]:
        async with session() as db:
            yield db

    storage = MemoryStorage()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        state = Api(client, session, storage)

        async def enqueue(job: Job) -> None:
            state.jobs.append(job)

        async def publish(project_id: str, event: dict[str, Any]) -> None:
            state.events.append((project_id, event))

        monkeypatch.setattr(bus, "r", MemoryRedis())
        monkeypatch.setattr(bus, "enqueue", enqueue)
        monkeypatch.setattr(bus, "publish", publish)
        monkeypatch.setattr(routes, "storage", storage)
        app.dependency_overrides[routes.get_db] = get_db
        try:
            yield state
        finally:
            app.dependency_overrides.clear()
    await engine.dispose()
