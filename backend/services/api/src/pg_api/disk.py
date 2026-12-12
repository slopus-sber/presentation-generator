"""Доставка готового экспорта на Яндекс Диск владельца.

Если файл для ревизии уже собран, загрузка начинается сразу; иначе api запоминает
run_id задания экспорта в Redis, и results.py запускает загрузку, когда generator
вернёт файл.
Итог приходит в канал проекта событием {"t": "disk", ok, name, url | error}.
"""

import asyncio
import logging
import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, NoReturn

from pg_core.storage import EXPORT_MIME, Storage
from sqlalchemy.ext.asyncio import AsyncSession

from . import bus, yandex
from .db import Export, Project, Session, YandexDisk

log = logging.getLogger("api.disk")

PENDING_TTL = 3600
storage = Storage.from_env()
_tasks: set[asyncio.Task[None]] = set()


def _pending_key(run_id: str) -> str:
    """Ключ Redis: экспорт заказан на Диск."""
    return f"pg:disk:pending:{run_id}"


async def remember(run_id: str, principal_id: uuid.UUID) -> None:
    """Запоминает, что результат экспорта run_id надо загрузить на Диск."""
    await bus.r.set(_pending_key(run_id), str(principal_id), ex=PENDING_TTL)


async def recall(run_id: str) -> uuid.UUID | None:
    """Владелец Диска для экспорта run_id; запись удаляется."""
    raw = await bus.r.getdel(_pending_key(run_id))
    if not raw:
        return None
    return uuid.UUID(raw.decode() if isinstance(raw, bytes) else raw)


def spawn(project_id: uuid.UUID, export_id: uuid.UUID, principal_id: uuid.UUID) -> None:
    """Запускает загрузку на Диск в фоне."""
    task = asyncio.create_task(deliver(project_id, export_id, principal_id))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def access_token(db: AsyncSession, link: YandexDisk) -> str:
    """Действующий access-токен.

    За минуту до истечения обновляет его по refresh-токену.
    """
    if link.expires_at > datetime.now(UTC) + timedelta(minutes=1):
        return yandex.unseal(link.access_token)
    tokens = await yandex.refresh(yandex.unseal(link.refresh_token))
    link.access_token = yandex.seal(tokens.access)
    if tokens.refresh:
        link.refresh_token = yandex.seal(tokens.refresh)
    link.expires_at = tokens.expires_at
    await db.commit()
    return tokens.access


def _stem(title: str) -> str:
    """Имя файла из названия презентации без запрещённых на Диске символов."""
    clean = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", title)
    return re.sub(r"\s+", " ", clean).strip()[:120] or "Презентация"


def _link_required() -> NoReturn:
    """Диск не подключён."""
    msg = "Подключите Яндекс Диск."
    raise yandex.DiskAuthError(msg)


async def deliver(
    project_id: uuid.UUID, export_id: uuid.UUID, principal_id: uuid.UUID
) -> None:
    """Загружает экспорт на Диск и сообщает итог в канал проекта."""
    event: dict[str, Any]
    try:
        async with Session() as db:
            export = await db.get(Export, export_id)
            project = await db.get(Project, project_id)
            link = await db.get(YandexDisk, principal_id)
            if export is None or project is None:
                return
            if link is None:
                _link_required()
            try:
                token = await access_token(db, link)
                data = await storage.get(export.s3_key)
                done = await yandex.upload(
                    token,
                    _stem(project.title),
                    export.format,
                    data,
                    EXPORT_MIME[export.format],
                )
            except yandex.DiskAuthError:
                # Доступ отозван — при следующей попытке попросим войти заново.
                await db.delete(link)
                await db.commit()
                raise
        event = {
            "t": "disk",
            "ok": True,
            "name": done.name,
            "path": done.path,
            "url": done.docs_url or done.folder_url,
            "folder_url": done.folder_url,
            "format": export.format,
        }
    except yandex.DiskAuthError as e:
        event = {"t": "disk", "ok": False, "error": str(e), "reconnect": True}
    except yandex.DiskError as e:
        event = {"t": "disk", "ok": False, "error": str(e)}
    # Фоновая задача: любой сбой превращается в сообщение пользователю.
    # pylint: disable-next=broad-exception-caught
    except Exception:
        log.exception("Не удалось загрузить экспорт %s на Яндекс Диск", export_id)
        event = {
            "t": "disk",
            "ok": False,
            "error": "Не получилось сохранить на Яндекс Диск. Попробуйте ещё раз.",
        }
    await bus.publish(str(project_id), event)
