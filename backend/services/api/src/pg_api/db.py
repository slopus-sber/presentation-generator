"""PostgreSQL: таблицы и сессии.

Схемой управляют миграции Alembic (pg_api/migrations).
"""

import os
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

DATABASE_URL = os.environ.get("DATABASE_URL", "")
if not DATABASE_URL:
    msg = "DATABASE_URL не задан: добавь его в .env по шаблону .env.example"
    raise RuntimeError(msg)

engine = create_async_engine(DATABASE_URL, pool_pre_ping=True)
Session = async_sessionmaker(engine, expire_on_commit=False)


# Цели внешних ключей: на них ссылаются несколько таблиц.
PRINCIPAL_ID = "principals.id"
PROJECT_ID = "projects.id"


class Base(DeclarativeBase):
    """Базовый класс таблиц."""


def _uuid() -> Mapped[uuid.UUID]:
    """Первичный ключ UUID."""
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _created() -> Mapped[datetime]:
    """Время создания строки (ставит база)."""
    return mapped_column(DateTime(timezone=True), server_default=func.now())


class User(Base):
    """Аккаунт пользователя."""

    __tablename__ = "users"
    id: Mapped[uuid.UUID] = _uuid()
    email: Mapped[str | None] = mapped_column(String(320), unique=True)
    social_id: Mapped[str | None] = mapped_column(String(200), unique=True)
    name: Mapped[str] = mapped_column(String(200), default="")
    password_hash: Mapped[str | None] = mapped_column(Text)
    # Заблокированный администратором не входит, его сессии и сокеты не действуют.
    blocked: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
    created_at: Mapped[datetime] = _created()


class Principal(Base):
    """Владелец проектов: гость (user_id пуст) или пользователь."""

    __tablename__ = "principals"
    id: Mapped[uuid.UUID] = _uuid()
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), unique=True
    )
    created_at: Mapped[datetime] = _created()


class Project(Base):
    """Проект презентации."""

    __tablename__ = "projects"
    id: Mapped[uuid.UUID] = _uuid()
    owner_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PRINCIPAL_ID, ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String(300), default="Новая презентация")
    # Статус: generating | ready | error.
    status: Mapped[str] = mapped_column(
        String(20),
        default="generating",
    )
    slide_count: Mapped[int] = mapped_column(Integer, default=0)
    # Доступ по ссылке: private | view | edit.
    access: Mapped[str] = mapped_column(
        String(10),
        default="private",
    )
    # Секрет ссылки; новый токен отзывает старую.
    share_token: Mapped[str | None] = mapped_column(
        String(64),
        unique=True,
    )
    created_at: Mapped[datetime] = _created()
    # Ставится в коде.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )


class ProjectMember(Base):
    """Кто открыл проект по ссылке.

    Права берутся из текущего Project.access, а не хранятся здесь.
    """

    __tablename__ = "project_members"
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PROJECT_ID, ondelete="CASCADE"), primary_key=True
    )
    principal_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PRINCIPAL_ID, ondelete="CASCADE"), primary_key=True, index=True
    )
    joined_at: Mapped[datetime] = _created()


class Source(Base):
    """Исходный файл проекта."""

    __tablename__ = "sources"
    id: Mapped[uuid.UUID] = _uuid()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PROJECT_ID, ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(300))
    s3_key: Mapped[str] = mapped_column(Text)
    size: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = _created()


class Message(Base):
    """Сообщение чата проекта."""

    __tablename__ = "messages"
    id: Mapped[uuid.UUID] = _uuid()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PROJECT_ID, ondelete="CASCADE"), index=True
    )
    # Значения: user | assistant.
    role: Mapped[str] = mapped_column(String(20))
    text: Mapped[str] = mapped_column(Text)
    # Вложения, ссылка на запуск, признак ошибки.
    meta: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        default=dict,
    )
    created_at: Mapped[datetime] = _created()


class Run(Base):
    """Запуск задания generator: генерация, правка или экспорт."""

    __tablename__ = "runs"
    id: Mapped[uuid.UUID] = _uuid()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PROJECT_ID, ondelete="CASCADE"), index=True
    )
    # Значения: generate | edit | export.
    kind: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(20), default="queued")
    error: Mapped[str | None] = mapped_column(Text)
    revision: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = _created()
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class DeckRow(Base):
    """Текущий документ проекта и его ревизия."""

    __tablename__ = "decks"
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PROJECT_ID, ondelete="CASCADE"), primary_key=True
    )
    revision: Mapped[int] = mapped_column(Integer, default=1)
    document: Mapped[dict[str, Any]] = mapped_column(JSONB)
    # Что есть в докладе (pg_core.source_index.SourceIndex): по нему api сверяет
    # цифры, даты и фамилии на слайдах. Клиенту не отдаётся; у проектов,
    # созданных до автопроверки, пусто.
    check_index: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # Включена ли проверка по докладу. У презентации по теме (без доклада)
    # сверять не с чем — после генерации выключена; сотрудник может включить.
    check_enabled: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=true()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class DeckOp(Base):
    """Журнал правок документа: кто (человек или ассистент) и что изменил."""

    __tablename__ = "deck_ops"
    __table_args__ = (UniqueConstraint("project_id", "revision"),)
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PROJECT_ID, ondelete="CASCADE"), index=True
    )
    revision: Mapped[int] = mapped_column(Integer)
    op: Mapped[dict[str, Any]] = mapped_column(JSONB)
    # Значения: user | assistant.
    author: Mapped[str] = mapped_column(String(20))
    created_at: Mapped[datetime] = _created()


class Export(Base):
    """Собранный PPTX для ревизии документа."""

    __tablename__ = "exports"
    id: Mapped[uuid.UUID] = _uuid()
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PROJECT_ID, ondelete="CASCADE"), index=True
    )
    revision: Mapped[int] = mapped_column(Integer)
    # Pptx | pdf.
    format: Mapped[str] = mapped_column(String(10), default="pptx")
    s3_key: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()


class YandexDisk(Base):
    """Подключённый Яндекс Диск владельца.

    OAuth-токены (зашифрованы) с доступом только к папке приложения.
    """

    __tablename__ = "yandex_disk"
    principal_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(PRINCIPAL_ID, ondelete="CASCADE"), primary_key=True
    )
    login: Mapped[str] = mapped_column(String(200), default="")
    access_token: Mapped[str] = mapped_column(Text)
    refresh_token: Mapped[str] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _created()
