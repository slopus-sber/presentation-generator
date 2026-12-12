"""Приём итогов заданий от generator: сохранение в PostgreSQL и уведомление браузеров."""

import asyncio
import logging
import uuid
from datetime import UTC, datetime

from pg_core.models import CONTRACT_VERSION, Deck, JobResult, ReplaceSlides, SetTitle
from pg_core.ops import OpError, replay
from pg_core.queue import RESULTS_KEY
from pg_core.storage import Storage
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import bus, service
from .db import DeckOp, DeckRow, Export, Project, Run, Session

storage = Storage.from_env()

log = logging.getLogger("api.results")


def _plural(n: int, one: str, few: str, many: str) -> str:
    m10, m100 = n % 10, n % 100
    return one if m10 == 1 and m100 != 11 else few if 2 <= m10 <= 4 and not 12 <= m100 <= 14 else many


async def _finish(db: AsyncSession, res: JobResult) -> Run | None:
    run = await db.get(Run, uuid.UUID(res.run_id))
    if run is not None:
        run.status = "done" if res.ok else "error"
        run.error = res.error
        run.finished_at = datetime.now(UTC)
    return run


async def _generated(db: AsyncSession, res: JobResult, project: Project) -> list[dict]:
    events: list[dict] = []
    if res.ok and res.deck:
        deck = res.deck
        revision = 1
        row = await db.get(DeckRow, project.id)
        if row is None:
            db.add(DeckRow(project_id=project.id, revision=1, document=deck.model_dump(mode="json")))
        else:  # документ уже есть (второй итог после повтора): новая генерация заменяет его новой ревизией
            revision = row.revision + 1
            row.revision, row.document, row.updated_at = revision, deck.model_dump(mode="json"), datetime.now(UTC)
        project.status, project.title, project.slide_count = "ready", deck.title[:300], len(deck.slides)
        n = len(deck.slides)
        text = f"Готово: {n} {_plural(n, 'слайд', 'слайда', 'слайдов')}. Правьте текст прямо на слайдах или напишите мне, что изменить — например, «сократи третий слайд» или «добавь слайд с выводами»."
        msg = await service.add_message(db, project.id, "assistant", text, {"run_id": res.run_id})
        events += [{"t": "deck", "revision": revision, "deck": deck.model_dump(mode="json"), "project": service.project_brief(project)}]
    else:
        if await db.get(DeckRow, project.id) is None:
            project.status = "error"
        msg = await service.add_message(
            db, project.id, "assistant", f"Не получилось подготовить презентацию. {res.error} Опишите задание иначе, и я попробую снова.", {"run_id": res.run_id, "error": True}
        )
    events.append({"t": "message", "message": service.message_view(msg)})
    return events


async def _rebase(db: AsyncSession, project: Project, deck: Deck, base: int | None) -> tuple[Deck, int]:
    """Ручные правки, сделанные пока ассистент работал, накладываются поверх его результата.

    Ассистент правил снимок документа на ревизии base. Без этого шага ReplaceSlides затёр бы
    всё, что пользователь успел поменять в редакторе. Правка, которую уже некуда применить
    (например, слайд удалён ассистентом), пропускается; возвращается число таких правок.
    """
    if base is None:
        return deck, 0
    rows = (
        await db.execute(
            select(DeckOp).where(DeckOp.project_id == project.id, DeckOp.revision > base, DeckOp.author == "user").order_by(DeckOp.revision)
        )
    ).scalars()
    return replay(deck, [row.op for row in rows])


async def _edited(db: AsyncSession, res: JobResult, project: Project) -> list[dict]:
    if not res.ok or not res.deck:
        msg = await service.add_message(
            db, project.id, "assistant", f"Не получилось выполнить просьбу — презентация не изменилась. {res.error}", {"run_id": res.run_id, "error": True}
        )
        return [{"t": "message", "message": service.message_view(msg)}]
    deck, lost = await _rebase(db, project, res.deck, res.revision)
    ops = [ReplaceSlides(slides=deck.slides, facts=res.deck.facts), SetTitle(title=deck.title)]
    try:
        revision, _ = await service.apply_ops(db, project.id, ops, "assistant")
    except OpError as e:
        msg = await service.add_message(db, project.id, "assistant", f"Не получилось применить правку: {e}", {"run_id": res.run_id, "error": True})
        return [{"t": "message", "message": service.message_view(msg)}]
    reply = res.reply
    if lost:
        reply += f" {lost} {_plural(lost, 'ручная правка не применилась', 'ручные правки не применились', 'ручных правок не применились')}: ассистент убрал слайды, к которым они относились."
    msg = await service.add_message(db, project.id, "assistant", reply, {"run_id": res.run_id, "revision": revision})
    return [
        {"t": "ops", "revision": revision, "ops": [o.model_dump(mode="json") for o in ops], "author": "assistant"},
        {"t": "message", "message": service.message_view(msg)},
    ]


async def _exported(db: AsyncSession, res: JobResult, project: Project) -> list[dict]:
    if not res.ok or not res.export_key:
        return [{"t": "export", "ok": False, "error": res.error}]
    export = Export(project_id=project.id, revision=res.revision or 0, s3_key=res.export_key)
    db.add(export)
    await db.flush()
    return [{"t": "export", "ok": True, "export_id": str(export.id), "revision": export.revision}]


async def handle(res: JobResult) -> None:
    async with Session() as db:
        project = await db.get(Project, uuid.UUID(res.project_id))
        if project is None:  # проект удалили, пока шла генерация: generator мог успеть записать контекст и экспорт
            await storage.delete_prefix(f"projects/{res.project_id}/")
            return
        stale = await db.get(Run, uuid.UUID(res.run_id))
        if stale is not None and stale.status not in ("queued", "running"):
            # Запуск уже закрыт как потерянный (service.STALE_RUN), пользователь мог начать новый — итог устарел.
            log.warning("Итог %s %s пришёл после закрытия запуска — пропускаем", res.kind, res.run_id)
            return
        run = await _finish(db, res)
        project.updated_at = datetime.now(UTC)
        handler = {"generate": _generated, "edit": _edited, "export": _exported}[res.kind]
        events = await handler(db, res, project)
        await db.commit()
    if run is not None:
        events.append({"t": "run", "run_id": res.run_id, "kind": res.kind, "status": run.status, "stage": 99, "message": ""})
    for event in events:
        await bus.publish(res.project_id, event)


async def consume() -> None:
    """Фоновая задача api: читает очередь итогов. При нескольких экземплярах api каждый итог забирает один из них."""
    while True:
        try:
            popped = await bus.r.blpop([RESULTS_KEY], timeout=5)
            if popped is None:
                continue
            res = JobResult.model_validate_json(popped[1])
            if res.contract_version != CONTRACT_VERSION:
                log.error("Итог %s с версией контракта %s", res.run_id, res.contract_version)
                continue
            await handle(res)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Не удалось обработать итог задания")
            await asyncio.sleep(1)
