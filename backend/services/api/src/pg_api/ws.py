"""WebSocket канала проекта: правки документа и события (прогресс, сообщения чата, экспорт).

Клиент → сервер:  {"t": "ops", "cid": "...", "base": 7, "ops": [...]}, {"t": "ping"}
Сервер → клиент:  {"t": "ack", "cid", "revision"}, {"t": "reject", "cid", "error", "revision", "deck"},
                  {"t": "ops", "revision", "ops", "author", "cid"}, {"t": "run" | "message" | "deck" | "export", ...}

Сервер — арбитр ревизий: операции адресуются по id слайдов, поэтому применяются к текущей ревизии,
даже если клиент прислал их на основе более ранней.
"""

import asyncio
import json
import logging
import uuid

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pg_core.models import Deck, OpEnvelope
from pg_core.ops import OpError
from pg_core.queue import project_channel
from pydantic import ValidationError

from . import auth, bus, service
from .db import DeckRow, Project, Session

log = logging.getLogger("api.ws")
router = APIRouter()
MAX_OPS_PER_MESSAGE = 50


async def _authorize(ws: WebSocket, project_id: str) -> uuid.UUID | None:
    pid = auth.principal_from_cookie(ws.cookies.get(auth.COOKIE))
    try:
        project_uuid = uuid.UUID(project_id)
    except ValueError:
        return None
    async with Session() as db:
        project = await db.get(Project, project_uuid)
    if pid is None or project is None or project.owner_id != pid:
        return None
    return project_uuid


async def _forward(ws: WebSocket, project_id: str) -> None:
    pubsub = bus.r.pubsub()
    await pubsub.subscribe(project_channel(project_id))
    try:
        while True:
            msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=20)
            if msg is not None:
                await ws.send_text(msg["data"].decode() if isinstance(msg["data"], bytes) else msg["data"])
    finally:
        await pubsub.unsubscribe()
        await pubsub.aclose()


async def _apply(ws: WebSocket, project_id: uuid.UUID, data: dict) -> None:
    cid = str(data.get("cid", ""))
    try:
        ops = [OpEnvelope(op=o).op for o in data.get("ops", [])[:MAX_OPS_PER_MESSAGE]]
    except ValidationError:
        await ws.send_json({"t": "reject", "cid": cid, "error": "Неверный формат правки"})
        return
    async with Session() as db:
        try:
            revision, _ = await service.apply_ops(db, project_id, ops, "user")
            await db.commit()
        except OpError as e:
            await db.rollback()
            row = await db.get(DeckRow, project_id)
            await ws.send_json(
                {"t": "reject", "cid": cid, "error": str(e), "revision": row.revision if row else 0, "deck": Deck.model_validate(row.document).model_dump(mode="json") if row else None}
            )
            return
    await ws.send_json({"t": "ack", "cid": cid, "revision": revision})
    await bus.publish(str(project_id), {"t": "ops", "revision": revision, "ops": [o.model_dump(mode="json") for o in ops], "author": "user", "cid": cid})


@router.websocket("/api/ws/projects/{project_id}")
async def project_socket(ws: WebSocket, project_id: str) -> None:
    project_uuid = await _authorize(ws, project_id)
    if project_uuid is None:
        await ws.close(code=4404)
        return
    await ws.accept()
    forward = asyncio.create_task(_forward(ws, project_id))
    try:
        while True:
            raw = await ws.receive_text()
            if len(raw) > 2_000_000:
                await ws.send_json({"t": "reject", "error": "Слишком большая правка"})
                continue
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if data.get("t") == "ops":
                await _apply(ws, project_uuid, data)
            elif data.get("t") == "ping":
                await ws.send_json({"t": "pong"})
    except WebSocketDisconnect:
        pass
    finally:
        forward.cancel()
