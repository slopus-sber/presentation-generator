"""WebSocket канала проекта: правки документа и события.

События: прогресс, сообщения чата, экспорт.

Клиент → сервер:
    {"t": "ops", "cid": "...", "base": 7, "ops": [...]}, {"t": "ping"},
    {"t": "cursor", "slide", "x", "y", "field", "sel"}
Сервер → клиент:
    {"t": "hello", "conn", "principal", "role"},
    {"t": "presence", "users": [...]},
    {"t": "ack", "cid", "revision"},
    {"t": "reject", "cid", "error", "revision", "deck"},
    {"t": "ops", "revision", "ops", "author", "cid", "by"},
    {"t": "cursor", "conn", "principal", "name", "slide", "x", "y", "field", "sel"},
    {"t": "access", "role", "access"},
    {"t": "run" | "message" | "deck" | "export", ...}

Подключиться может владелец или участник проекта (см. access.py). Зритель
получает события, но его правки отклоняются. По событию {"t": "access"}
соединение перепроверяет роль: нет доступа — закрывается с кодом 4403.

Сервер — арбитр ревизий: операции адресуются по id слайдов, поэтому
применяются к текущей ревизии, даже если клиент прислал их на основе
более ранней.
"""

import asyncio
import contextlib
import json
import logging
import time
import uuid
from typing import Any

import redis.asyncio as redis
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pg_core.models import Deck, Op, OpEnvelope
from pg_core.ops import OpError
from pg_core.queue import APPLIED_TTL, applied_key, project_channel
from pydantic import ValidationError
from sqlalchemy.exc import NoResultFound
from sqlalchemy.ext.asyncio import AsyncSession

from . import access, auth, bus, checks, service
from .db import DeckRow, Project, Session

log = logging.getLogger("api.ws")
router = APIRouter()
MAX_OPS_PER_MESSAGE = 50
MAX_MESSAGE_CHARS = 2_000_000
MAX_FIELDS = 500
MAX_OFFSET = 100_000
MAX_ID = 64
# Выделение: начало и конец в символах поля.
SPAN = 2


class Conn:
    """Соединение редактора: кто подключён и с какими правами.

    Роль меняется на лету при смене режима доступа.
    """

    def __init__(
        self,
        project_id: uuid.UUID,
        principal_id: uuid.UUID,
        role: access.Role,
        name: str,
    ) -> None:
        """Новое соединение с id для списка присутствующих."""
        self.id = uuid.uuid4().hex[:12]
        self.project_id = project_id
        self.principal_id = principal_id
        self.role: access.Role = role
        self.presence = {
            "conn": self.id,
            "principal": str(principal_id),
            "name": name,
            "role": role,
            "since": 0.0,
        }


async def _role(
    project_uuid: uuid.UUID, principal_id: uuid.UUID
) -> tuple[access.Role | None, str]:
    """Роль посетителя в проекте и режим доступа к нему; проекта нет — без роли."""
    async with Session() as db:
        project = await db.get(Project, project_uuid)
        if project is None:
            return None, "private"
        if await auth.is_blocked(db, principal_id):
            return None, project.access
        return await access.resolve(db, project, principal_id), project.access


def _project_uuid(project_id: str) -> uuid.UUID | None:
    """Id проекта из адреса сокета; не UUID — None."""
    try:
        return uuid.UUID(project_id)
    except ValueError:
        return None


async def _authorize(ws: WebSocket, project_id: str) -> Conn | None:
    """Пускает в сокет проекта только того, кому он открыт; иначе None."""
    pid = auth.principal_from_cookie(ws.cookies.get(auth.COOKIE))
    project_uuid = _project_uuid(project_id)
    if pid is None or project_uuid is None:
        return None
    role, _ = await _role(project_uuid, pid)
    if role is None:
        return None
    async with Session() as db:
        name = await access.display_name(db, pid)
    return Conn(project_uuid, pid, role, name)


async def _recheck(ws: WebSocket, conn: Conn, *, notify: bool = True) -> bool:
    """Обновляет роль соединения по БД. False — доступа больше нет.

    notify=False: клиенту сообщаем, только если роль изменилась.
    """
    role, mode = await _role(conn.project_id, conn.principal_id)
    if role is None:
        await ws.send_json({"t": "access", "role": None, "access": mode})
        await _close(ws, 4403)
        return False
    changed = role != conn.role
    if changed:
        conn.role = role
        conn.presence["role"] = role
        await access.presence_touch(str(conn.project_id), conn.presence)
        await access.presence_broadcast(str(conn.project_id))
    if notify or changed:
        await ws.send_json({"t": "access", "role": role, "access": mode})
    return True


async def _forward(ws: WebSocket, conn: Conn) -> None:
    """Пересылает в сокет события канала проекта, пока соединение открыто."""
    pubsub = bus.r.pubsub()
    await pubsub.subscribe(project_channel(str(conn.project_id)))
    try:
        while True:
            msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=20)
            if msg is None:
                continue
            text = (
                msg["data"].decode() if isinstance(msg["data"], bytes) else msg["data"]
            )
            if (
                text.startswith('{"t": "access"')
                and json.loads(text).get("t") == "access"
            ):
                if not await _recheck(ws, conn):
                    return
                continue
            await ws.send_text(text)
    except (WebSocketDisconnect, RuntimeError):
        # Клиент ушёл или сокет закрыт после отзыва доступа.
        pass
    except redis.RedisError:
        # Без канала событий редактор молча отстанет: закрываем соединение,
        # клиент переподключится и перечитает проект.
        log.warning("Канал проекта %s недоступен", conn.project_id)
        await _close(ws, 1011)
    finally:
        await pubsub.unsubscribe()
        await pubsub.aclose()


async def _close(ws: WebSocket, code: int) -> None:
    """Закрывает сокет с кодом; уже закрытый — не ошибка."""
    # RuntimeError — сокет уже закрыт.
    with contextlib.suppress(RuntimeError):
        await ws.close(code=code)


async def _reject(ws: WebSocket, cid: str, error: str) -> None:
    """Сообщает клиенту, что правка cid не принята, и почему."""
    await ws.send_json({"t": "reject", "cid": cid, "error": error})


async def _parse_ops(
    ws: WebSocket, conn: Conn, data: dict[str, Any], cid: str
) -> list[Op] | None:
    """Операции из сообщения клиента; None — отказ уже отправлен."""
    # Роль перепроверяем по БД: событие о смене доступа могло не дойти.
    if not await _recheck(ws, conn, notify=False):
        return None
    raw_ops = data.get("ops", [])
    error = _ops_error(conn, raw_ops)
    ops = None if error else _envelopes(raw_ops)
    if ops is None:
        await _reject(ws, cid, error or "Неверный формат правки")
    return ops


def _ops_error(conn: Conn, raw_ops: object) -> str:
    """Почему правки нельзя принять, ещё не разбирая их; можно — пусто."""
    if conn.role == "viewer":
        return "У вас доступ только на просмотр"
    if not isinstance(raw_ops, list) or len(raw_ops) > MAX_OPS_PER_MESSAGE:
        return "Слишком много изменений за раз"
    return ""


def _envelopes(raw_ops: list[Any]) -> list[Op] | None:
    """Операции из сообщения; неверный формат — None."""
    try:
        return [OpEnvelope(op=o).op for o in raw_ops]
    except ValidationError:
        return None


async def _already_applied(ws: WebSocket, project_id: uuid.UUID, cid: str) -> bool:
    """Повторная отправка после обрыва связи: правка уже применена, шлём ack."""
    done = await bus.r.get(applied_key(str(project_id), cid)) if cid else None
    if done is not None:
        await ws.send_json({"t": "ack", "cid": cid, "revision": int(done)})
    return done is not None


async def _save(
    ws: WebSocket, project_id: uuid.UUID, ops: list[Op], cid: str
) -> tuple[int, dict[str, Any] | None] | None:
    """Сохраняет правки: новая версия и событие проверки; отказ — None."""
    saved = None
    async with Session() as db:
        if await db.get(DeckRow, project_id) is None:
            await _reject(ws, cid, "Презентация ещё не готова")
        else:
            saved = await _commit_ops(ws, db, project_id, ops, cid)
    return saved


async def _commit_ops(
    ws: WebSocket, db: AsyncSession, project_id: uuid.UUID, ops: list[Op], cid: str
) -> tuple[int, dict[str, Any] | None] | None:
    """Применяет правки в транзакции; ошибку сообщает клиенту и возвращает None."""
    try:
        revision, deck = await service.apply_ops(db, project_id, ops, "user")
        check = checks.event(await db.get(DeckRow, project_id), deck)
        await db.commit()
    except NoResultFound:
        # Проект удалили, пока его правили.
        await ws.send_json({"t": "access", "role": None, "access": "private"})
        await _close(ws, 4404)
        return None
    except OpError as e:
        await db.rollback()
        row = await db.get(DeckRow, project_id)
        await ws.send_json(
            {
                "t": "reject",
                "cid": cid,
                "error": str(e),
                "revision": row.revision if row else 0,
                "deck": Deck.model_validate(row.document).model_dump(mode="json")
                if row
                else None,
            }
        )
        return None
    return revision, check


async def _apply(ws: WebSocket, conn: Conn, data: dict[str, Any]) -> None:
    """Применяет операции клиента и рассылает их остальным."""
    project_id = conn.project_id
    cid = str(data.get("cid", ""))[:64]
    ops = await _parse_ops(ws, conn, data, cid)
    if ops is None or await _already_applied(ws, project_id, cid):
        return
    saved = await _save(ws, project_id, ops, cid)
    if saved is None:
        return
    revision, check = saved
    if cid:
        await bus.r.set(applied_key(str(project_id), cid), revision, ex=APPLIED_TTL)
    await ws.send_json({"t": "ack", "cid": cid, "revision": revision})
    await bus.publish(
        str(project_id),
        {
            "t": "ops",
            "revision": revision,
            "ops": [o.model_dump(mode="json") for o in ops],
            "author": "user",
            "cid": cid,
            "by": conn.presence["name"],
        },
    )
    if check is not None:
        await bus.publish(str(project_id), check)


def _unit(v: object) -> float | None:
    """Координата указателя в долях слайда (0..1) или None."""
    if isinstance(v, bool) or not isinstance(v, int | float):
        return None
    return float(v) if 0 <= v <= 1 else None


def _index(v: object, limit: int) -> int | None:
    """Номер в пределах 0…limit; не целое или вне пределов — None."""
    if isinstance(v, bool) or not isinstance(v, int):
        return None
    return v if 0 <= v <= limit else None


def cursor_event(presence: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    """Где сейчас участник: слайд, указатель, поле и выделение в нём.

    Ничего не хранится: событие сразу рассылается остальным. Неверные
    значения превращаются в None, а не отклоняются.
    """
    slide = data.get("slide")
    field = _index(data.get("field"), MAX_FIELDS)
    sel = data.get("sel")
    span: list[int] | None = None
    if field is not None and isinstance(sel, list) and len(sel) == SPAN:
        a, b = (_index(x, MAX_OFFSET) for x in sel)
        if a is not None and b is not None:
            span = [a, b]
    return {
        "t": "cursor",
        "conn": presence["conn"],
        "principal": presence["principal"],
        "name": presence["name"],
        "slide": slide if isinstance(slide, str) and len(slide) <= MAX_ID else None,
        "x": _unit(data.get("x")),
        "y": _unit(data.get("y")),
        "field": field,
        "sel": span,
    }


async def _handle(
    ws: WebSocket, conn: Conn, project_id: str, data: dict[str, Any]
) -> None:
    """Одно сообщение клиента: правка или ping."""
    if data.get("t") == "ops":
        try:
            await _apply(ws, conn, data)
        except WebSocketDisconnect:
            raise
        # Сбой одной правки не должен рвать соединение: клиент получит отказ.
        # pylint: disable-next=broad-exception-caught
        except Exception:
            log.exception("Не удалось применить правку")
            cid = str(data.get("cid", ""))[:64]
            await _reject(ws, cid, "Не удалось сохранить правку")
    elif data.get("t") == "cursor":
        await bus.publish(project_id, cursor_event(conn.presence, data))
    elif data.get("t") == "ping":
        await access.presence_touch(project_id, conn.presence)
        await ws.send_json({"t": "pong"})


@router.websocket("/api/ws/projects/{project_id}")
async def project_socket(ws: WebSocket, project_id: str) -> None:
    """Соединение редактора с проектом: правки, присутствие, события."""
    conn = await _authorize(ws, project_id)
    if conn is None:
        # Закрытие до accept браузер видит как обрыв (1006) и переподключается
        # без конца; после accept он получает код 4404 и прекращает попытки.
        await ws.accept()
        await ws.close(code=4404)
        return
    await ws.accept()
    forward = asyncio.create_task(_forward(ws, conn))
    conn.presence["since"] = time.time()
    try:
        await ws.send_json(
            {
                "t": "hello",
                "conn": conn.id,
                "principal": str(conn.principal_id),
                "role": conn.role,
            }
        )
        await access.presence_touch(project_id, conn.presence)
        # Рассылка может опередить подписку _forward на канал:
        # текущий список отдаём напрямую.
        await ws.send_json(
            {"t": "presence", "users": await access.presence_list(project_id)}
        )
        await access.presence_broadcast(project_id)
        while True:
            raw = await ws.receive_text()
            if len(raw) > MAX_MESSAGE_CHARS:
                await ws.send_json({"t": "reject", "error": "Слишком большая правка"})
                continue
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if isinstance(data, dict):
                await _handle(ws, conn, project_id, data)
    except (WebSocketDisconnect, RuntimeError):
        # RuntimeError — соединение уже закрыл сервер (доступ отозван).
        pass
    finally:
        forward.cancel()
        await access.presence_leave(project_id, conn.id)
        await access.presence_broadcast(project_id)
