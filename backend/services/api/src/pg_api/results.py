"""Приём итогов заданий от generator.

Итог сохраняется в PostgreSQL, браузеры получают события.
"""

import asyncio
import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from pg_core.models import CONTRACT_VERSION, JobResult, Op, ReplaceSlides, SetTitle
from pg_core.ops import OpError
from pg_core.queue import RESULTS_KEY
from pg_core.text import plural
from sqlalchemy.ext.asyncio import AsyncSession

from . import bus, disk, service
from .db import DeckRow, Export, Project, Run, Session

log = logging.getLogger("api.results")

Event = dict[str, Any]
# Этап «завершено» в событии прогресса: больше любого настоящего этапа.
FINAL_STAGE = 99


async def _finish(db: AsyncSession, res: JobResult) -> Run | None:
    """Отмечает запуск завершённым."""
    run = await db.get(Run, uuid.UUID(res.run_id))
    if run is not None:
        run.status = "done" if res.ok else "error"
        run.error = res.error
        run.finished_at = datetime.now(UTC)
    return run


async def _generated(db: AsyncSession, res: JobResult, project: Project) -> list[Event]:
    """Новый документ или сообщение об ошибке генерации."""
    events: list[Event] = []
    if res.ok and res.deck:
        deck = res.deck
        db.add(
            DeckRow(
                project_id=project.id, revision=1, document=deck.model_dump(mode="json")
            )
        )
        project.status, project.title, project.slide_count = (
            "ready",
            deck.title,
            len(deck.slides),
        )
        n = len(deck.slides)
        text = (
            f"Готово: {n} {plural(n, 'слайд', 'слайда', 'слайдов')}. "
            "Правьте текст прямо на слайдах или напишите мне, что изменить — "
            "например, «сократи третий слайд» или «добавь слайд с выводами»."
        )
        msg = await service.add_message(
            db, project.id, "assistant", text, {"run_id": res.run_id}
        )
        events += [
            {
                "t": "deck",
                "revision": 1,
                "deck": deck.model_dump(mode="json"),
                "project": service.project_brief(project),
            }
        ]
    else:
        if await db.get(DeckRow, project.id) is None:
            project.status = "error"
        msg = await service.add_message(
            db,
            project.id,
            "assistant",
            f"Не получилось подготовить презентацию. {res.error} "
            "Опишите задание иначе, и я попробую снова.",
            {"run_id": res.run_id, "error": True},
        )
    events.append({"t": "message", "message": service.message_view(msg)})
    return events


async def _edited(db: AsyncSession, res: JobResult, project: Project) -> list[Event]:
    """Применяет правку из чата как операции над документом."""
    if not res.ok or not res.deck:
        msg = await service.add_message(
            db,
            project.id,
            "assistant",
            f"Не получилось выполнить просьбу — презентация не изменилась. {res.error}",
            {"run_id": res.run_id, "error": True},
        )
        return [{"t": "message", "message": service.message_view(msg)}]
    ops: list[Op] = [
        ReplaceSlides(slides=res.deck.slides, facts=res.deck.facts),
        SetTitle(title=res.deck.title),
    ]
    try:
        revision, _ = await service.apply_ops(db, project.id, ops, "assistant")
    except OpError as e:
        msg = await service.add_message(
            db,
            project.id,
            "assistant",
            f"Не получилось применить правку: {e}",
            {"run_id": res.run_id, "error": True},
        )
        return [{"t": "message", "message": service.message_view(msg)}]
    msg = await service.add_message(
        db,
        project.id,
        "assistant",
        res.reply,
        {"run_id": res.run_id, "revision": revision},
    )
    return [
        {
            "t": "ops",
            "revision": revision,
            "ops": [o.model_dump(mode="json") for o in ops],
            "author": "assistant",
        },
        {"t": "message", "message": service.message_view(msg)},
    ]


async def _exported(db: AsyncSession, res: JobResult, project: Project) -> list[Event]:
    """Запоминает собранный PPTX."""
    if not res.ok or not res.export_key:
        if await disk.recall(res.run_id) is not None:
            return [{"t": "disk", "ok": False, "error": res.error}]
        return [
            {
                "t": "export",
                "ok": False,
                "error": res.error,
                "format": res.export_format,
            }
        ]
    fmt = res.export_format or "pptx"
    export = Export(
        project_id=project.id,
        revision=res.revision or 0,
        format=fmt,
        s3_key=res.export_key,
    )
    db.add(export)
    await db.flush()
    to_disk = await disk.recall(res.run_id)
    # Экспорт заказан на Яндекс Диск: загрузим после сохранения строки exports.
    if to_disk is not None:
        db.info.setdefault("after_commit", []).append(
            lambda: disk.spawn(project.id, export.id, to_disk)
        )
        return []
    return [
        {
            "t": "export",
            "ok": True,
            "export_id": str(export.id),
            "revision": export.revision,
            "format": fmt,
        }
    ]


async def handle(res: JobResult) -> None:
    """Сохраняет итог задания и рассылает события проекта."""
    async with Session() as db:
        project = await db.get(Project, uuid.UUID(res.project_id))
        # Проект удалили, пока шла генерация.
        if project is None:
            return
        run = await _finish(db, res)
        project.updated_at = datetime.now(UTC)
        handler = {"generate": _generated, "edit": _edited, "export": _exported}[
            res.kind
        ]
        events = await handler(db, res, project)
        await db.commit()
        for callback in db.info.pop("after_commit", []):
            callback()
    if run is not None:
        events.append(
            {
                "t": "run",
                "run_id": res.run_id,
                "kind": res.kind,
                "status": run.status,
                "stage": FINAL_STAGE,
                "message": "",
            }
        )
    for event in events:
        await bus.publish(res.project_id, event)


async def consume() -> None:
    """Фоновая задача api: читает очередь итогов.

    При нескольких экземплярах api каждый итог забирает один из них.
    """
    while True:
        try:
            popped = await bus.r.blpop([RESULTS_KEY], timeout=5)
            if popped is None:
                continue
            res = JobResult.model_validate_json(popped[1])
            if res.contract_version != CONTRACT_VERSION:
                log.error(
                    "Итог %s с версией контракта %s", res.run_id, res.contract_version
                )
                continue
            await handle(res)
        except asyncio.CancelledError:
            raise
        # Сбой одного итога не должен останавливать приём остальных.
        # pylint: disable-next=broad-exception-caught
        except Exception:
            log.exception("Не удалось обработать итог задания")
            await asyncio.sleep(1)
