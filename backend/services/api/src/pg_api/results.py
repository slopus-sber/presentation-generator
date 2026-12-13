"""Приём итогов заданий от generator.

Итог сохраняется в PostgreSQL, браузеры получают события.
"""

import asyncio
import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from pg_core.models import (
    CONTRACT_VERSION,
    Deck,
    JobResult,
    Op,
    OpEnvelope,
    ReplaceSlides,
    SetTitle,
)
from pg_core.ops import OpError, apply_op
from pg_core.queue import FOREIGN_RETRY_SECONDS, RESULTS_KEY, from_newer_contract
from pg_core.text import plural
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import bus, checks, disk, service
from .db import DeckOp, DeckRow, Export, Project, Run, Session

log = logging.getLogger("api.results")

Event = dict[str, Any]
# Этап «завершено» в событии прогресса: больше любого настоящего этапа.
FINAL_STAGE = 99
# Как часто искать потерянные запуски.
REAP_INTERVAL_SECONDS = 60
LOST_RUN = "Подготовка заняла слишком много времени."


def _sentence(text: str | None) -> str:
    """Текст ошибки законченным предложением."""
    text = (text or "").strip()
    return text if not text or text.endswith((".", "!", "?")) else f"{text}."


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
        row = await db.get(DeckRow, project.id)
        if row is None:
            row = DeckRow(
                project_id=project.id, revision=1, document=deck.model_dump(mode="json")
            )
            db.add(row)
        else:
            # Документ уже есть (повторная генерация успела раньше): заменяем.
            row.revision += 1
            row.document = deck.model_dump(mode="json")
        # Индекс доклада для автопроверки; у старого generator его нет.
        row.check_index = (
            res.check_index.model_dump(mode="json") if res.check_index else None
        )
        # По теме (без доклада) сверять не с чем: проверка выключена, пока
        # сотрудник не включит её сам.
        row.check_enabled = res.check_index is None or res.check_index.has_report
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
                "revision": row.revision,
                "deck": deck.model_dump(mode="json"),
                "project": service.project_brief(project),
                "check": checks.report(row, deck),
            }
        ]
    else:
        if await db.get(DeckRow, project.id) is None:
            project.status = "error"
        msg = await service.add_message(
            db,
            project.id,
            "assistant",
            f"Не получилось подготовить презентацию. {_sentence(res.error)} "
            "Напишите в чат «Попробуй ещё раз» или уточните задание.",
            {"run_id": res.run_id, "error": True},
        )
    events.append({"t": "message", "message": service.message_view(msg)})
    return events


async def _merge_user_ops(
    db: AsyncSession, project: Project, deck: Deck, since: int | None
) -> tuple[Deck, int, int]:
    """Накладывает на ответ ассистента правки людей, сделанные, пока он работал.

    Ассистент правил снимок документа с ревизией since. Всё, что люди изменили
    после, применяется поверх его результата: ручная правка слайда важнее.

    Returns:
        Документ, число наложенных правок и число правок, которые применить
        не удалось (слайд, который правил человек, ассистент удалил).
    """
    row = (
        await db.execute(
            select(DeckRow).where(DeckRow.project_id == project.id).with_for_update()
        )
    ).scalar_one()
    if since is None or row.revision == since:
        return deck, 0, 0
    later = (
        await db.execute(
            select(DeckOp)
            .where(DeckOp.project_id == project.id, DeckOp.revision > since)
            .order_by(DeckOp.revision)
        )
    ).scalars()
    merged = lost = 0
    for entry in later:
        merged += 1
        try:
            op = OpEnvelope.model_validate({"op": entry.op}).op
            deck = apply_op(deck, op, trusted=entry.author == "assistant")
        # ValueError ловит и OpError: он наследует ValueError.
        except ValueError:
            lost += 1
    return deck, merged, lost


async def _edited(db: AsyncSession, res: JobResult, project: Project) -> list[Event]:
    """Применяет правку из чата как операции над документом."""
    if not res.ok or not res.deck:
        msg = await service.add_message(
            db,
            project.id,
            "assistant",
            "Не получилось выполнить просьбу — презентация не изменилась. "
            + _sentence(res.error),
            {"run_id": res.run_id, "error": True},
        )
        return [{"t": "message", "message": service.message_view(msg)}]
    deck, merged, lost = await _merge_user_ops(db, project, res.deck, res.revision)
    ops: list[Op] = [
        ReplaceSlides(slides=deck.slides, facts=deck.facts),
        SetTitle(title=deck.title),
    ]
    reply = res.reply
    if merged > lost:
        reply += " Ваши правки, сделанные за это время, сохранены."
    try:
        revision, edited = await service.apply_ops(db, project.id, ops, "assistant")
    except OpError:
        msg = await service.add_message(
            db,
            project.id,
            "assistant",
            "Не получилось применить правку. Попробуйте ещё раз.",
            {"run_id": res.run_id, "error": True},
        )
        return [{"t": "message", "message": service.message_view(msg)}]
    if lost:
        reply += (
            f" {lost} "
            + plural(
                lost,
                "ручная правка не применилась",
                "ручные правки не применились",
                "ручных правок не применились",
            )
            + ": ассистент убрал слайды, к которым они относились."
        )
    msg = await service.add_message(
        db,
        project.id,
        "assistant",
        reply,
        {"run_id": res.run_id, "revision": revision},
    )
    check = checks.event(await db.get(DeckRow, project.id), edited)
    return [
        {
            "t": "ops",
            "revision": revision,
            "ops": [o.model_dump(mode="json") for o in ops],
            "author": "assistant",
        },
        *([check] if check else []),
        {"t": "message", "message": service.message_view(msg)},
    ]


async def _export_failed(res: JobResult) -> list[Event]:
    """Файл не собрался: ошибка для кнопки скачивания или для Яндекс Диска."""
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


async def _exported(db: AsyncSession, res: JobResult, project: Project) -> list[Event]:
    """Запоминает собранный PPTX."""
    if not res.ok or not res.export_key:
        return await _export_failed(res)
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
        # Проект удалили, пока шла генерация: generator мог дописать контекст
        # (с зашифрованной картой ПДн) и файлы уже после удаления — убираем их.
        if project is None:
            await disk.storage.delete_prefix(f"projects/{res.project_id}/")
            return
        closed = await db.get(Run, uuid.UUID(res.run_id))
        if closed is not None and closed.status not in {"queued", "running"}:
            # Запуск уже закрыт как потерянный (reap), пользователь мог начать
            # новый — итог устарел.
            log.warning(
                "Итог %s %s пришёл после закрытия запуска — пропускаем",
                res.kind,
                res.run_id,
            )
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
            if from_newer_contract(popped[1]):
                log.warning("Итог новой версии контракта: возвращаю в очередь")
                await bus.r.lpush(RESULTS_KEY, popped[1])
                await asyncio.sleep(FOREIGN_RETRY_SECONDS)
                continue
            res = JobResult.model_validate_json(popped[1])
            if res.contract_version != CONTRACT_VERSION:
                log.error(
                    "Итог %s с версией контракта %s", res.run_id, res.contract_version
                )
                continue
            await handle(res)
        # Отмена задачи (CancelledError) сюда не попадает: это не Exception.
        # Сбой одного итога не должен останавливать приём остальных.
        # pylint: disable-next=broad-exception-caught
        except Exception:
            log.exception("Не удалось обработать итог задания")
            await asyncio.sleep(1)


async def _reap_once() -> None:
    """Потерянные запуски (generator упал, итог не дошёл) переводит в ошибку."""
    events: list[tuple[str, Event]] = []
    async with Session() as db:
        stale = (
            await db.execute(
                select(Run)
                .where(
                    Run.status.in_(("queued", "running")),
                    Run.created_at < datetime.now(UTC) - service.STALE_AFTER,
                )
                .with_for_update(skip_locked=True)
            )
        ).scalars()
        for run in stale.all():
            project = await db.get(Project, run.project_id)
            if project is None:
                continue
            res = JobResult.model_validate(
                {
                    "kind": run.kind,
                    "run_id": str(run.id),
                    "project_id": str(project.id),
                    "ok": False,
                    "error": LOST_RUN,
                }
            )
            run.status, run.error = "error", LOST_RUN
            run.finished_at = datetime.now(UTC)
            handler = {"generate": _generated, "edit": _edited, "export": _exported}
            pid = str(project.id)
            events += [(pid, e) for e in await handler[run.kind](db, res, project)]
            events.append(
                (
                    pid,
                    {
                        "t": "run",
                        "run_id": str(run.id),
                        "kind": run.kind,
                        "status": "error",
                        "stage": FINAL_STAGE,
                        "message": "",
                    },
                )
            )
        await db.commit()
    for pid, event in events:
        await bus.publish(pid, event)


async def reap() -> None:
    """Фоновая задача api: раз в минуту закрывает потерянные запуски."""
    while True:
        try:
            await _reap_once()
        # Отмена задачи (CancelledError) сюда не попадает: это не Exception.
        # Сбой проверки не должен останавливать api.
        # pylint: disable-next=broad-exception-caught
        except Exception:
            log.exception("Не удалось проверить потерянные запуски")
        await asyncio.sleep(REAP_INTERVAL_SECONDS)
