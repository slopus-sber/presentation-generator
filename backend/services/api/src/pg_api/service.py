"""Операции над проектами, общие для HTTP, WebSocket и приёма итогов от generator."""

import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from pg_core.models import Deck, Op
from pg_core.ops import apply_op
from pg_core.queue import run_key
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import bus
from .db import DeckOp, DeckRow, Message, Project, Run


def message_view(m: Message) -> dict[str, Any]:
    return {"id": str(m.id), "role": m.role, "text": m.text, "meta": m.meta or {}, "created_at": m.created_at}


def project_brief(p: Project) -> dict[str, Any]:
    return {
        "id": str(p.id),
        "title": p.title,
        "status": p.status,
        "slide_count": p.slide_count,
        "created_at": p.created_at,
        "updated_at": p.updated_at,
    }


# Запуск дольше этого считается потерянным: generator упал посреди задания или отбросил его.
# Сам generator укладывает задание в 25 минут (pg_generator.JOB_DEADLINE).
STALE_RUN = timedelta(minutes=30)


async def active_run(db: AsyncSession, project_id: uuid.UUID) -> dict[str, Any] | None:
    """Незавершённый запуск генерации или правки и его последнее событие прогресса.

    Потерянный запуск закрывается с ошибкой, иначе проект навсегда остался бы «в работе».
    Изменения сбрасываются в сессию (flush); коммит — на вызывающем.
    """
    run = (
        await db.execute(
            select(Run)
            .where(Run.project_id == project_id, Run.status.in_(("queued", "running")), Run.kind != "export")
            .order_by(Run.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if run is None:
        return None
    if datetime.now(UTC) - run.created_at > STALE_RUN:
        run.status, run.error, run.finished_at = "error", "Запрос не завершился", datetime.now(UTC)
        project = await db.get(Project, project_id)
        if project is not None and project.status == "generating":
            project.status = "ready" if await db.get(DeckRow, project_id) else "error"
        await add_message(
            db, project_id, "assistant", "Предыдущий запрос не завершился. Повторите его — я начну заново.", {"run_id": str(run.id), "error": True}
        )
        return None
    raw = await bus.r.get(run_key(str(run.id)))
    view: dict[str, Any] = {"run_id": str(run.id), "kind": run.kind, "status": run.status, "stage": 0, "message": ""}
    if raw:
        view.update(json.loads(raw))
    return view


async def add_message(db: AsyncSession, project_id: uuid.UUID, role: str, text: str, meta: dict | None = None) -> Message:
    m = Message(project_id=project_id, role=role, text=text, meta=meta or {})
    db.add(m)
    await db.flush()
    await db.refresh(m)
    return m


async def apply_ops(db: AsyncSession, project_id: uuid.UUID, ops: list[Op], author: str) -> tuple[int, Deck]:
    """Применяет операции к документу под блокировкой строки, пишет журнал. Коммит — на вызывающем."""
    row = (await db.execute(select(DeckRow).where(DeckRow.project_id == project_id).with_for_update())).scalar_one()
    deck = Deck.model_validate(row.document)
    for op in ops:
        deck = apply_op(deck, op)
        row.revision += 1
        db.add(DeckOp(project_id=project_id, revision=row.revision, op=op.model_dump(mode="json"), author=author))
    row.document = deck.model_dump(mode="json")
    row.updated_at = datetime.now(UTC)
    project = await db.get(Project, project_id)
    if project is not None:
        project.title = deck.title
        project.slide_count = len(deck.slides)
        project.updated_at = datetime.now(UTC)
    return row.revision, deck
