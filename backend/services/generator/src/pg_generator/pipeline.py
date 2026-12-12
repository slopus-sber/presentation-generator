"""Задания генератора.

generate: материалы → документ, edit: правка словами, export: документ → PPTX или PDF.
"""

import logging
import tempfile
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

from pg_core.models import (
    Deck,
    DeckMode,
    EditJob,
    ExportJob,
    GenerateJob,
    Segment,
    Slide,
)
from pg_core.storage import EXPORT_MIME, Storage
from pg_core.text import plural

from . import composer, context, convert, facts, ingest, privacy, render_pptx
from .llm import LLMProvider

log = logging.getLogger(__name__)

Progress = Callable[[int, str], Awaitable[None]]

# Короче этого (и без файлов) текст считается темой, а не докладом.
TOPIC_MAX_CHARS = 600
# Содержательных слайдов: от 3 до 18 (плюс титульный и финальный).
MIN_CONTENT_SLIDES = 3
MAX_CONTENT_SLIDES = 18
SERVICE_SLIDES = 2


@dataclass
class Deps:
    """Внешние зависимости заданий: LLM, хранилище и шаблон PPTX."""

    llm: LLMProvider
    storage: Storage
    template: Path


def _n(n: int, one: str, few: str, many: str) -> str:
    """Число со словом в нужной форме: 3 упоминания, 5 упоминаний."""
    return f"{n} {plural(n, one, few, many)}"


def _used_facts(slides: list[Slide]) -> set[str]:
    """Факты, на которые ссылаются слайды."""
    return {
        seg.fact
        for s in slides
        for part in (
            s.title,
            s.subtitle,
            *(i.text for i in s.items),
            *(i.value for i in s.items),
        )
        for seg in part
        if seg.fact
    }


async def _read_materials(
    job: GenerateJob, deps: Deps
) -> tuple[bool, list[ingest.Block], str]:
    """Режим «по документу», блоки текста материалов и просьба пользователя."""
    long_prompt = len(job.prompt.strip()) > TOPIC_MAX_CHARS
    if not (job.sources or long_prompt):
        if not job.prompt.strip():
            msg = "Напишите тему презентации или прикрепите доклад"
            raise ValueError(msg)
        return False, [], job.prompt
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        for i, src in enumerate(job.sources):
            path = Path(tmp) / f"{i}{Path(src.name).suffix.lower()}"
            path.write_bytes(await deps.storage.get(src.key))
            files.append((path, src.name))
        blocks = ingest.collect(job.prompt if long_prompt else "", files)
    if not blocks:
        msg = (
            "В файлах не нашлось текста. Проверьте, что это не скан, "
            "или вставьте текст в сообщение"
        )
        raise ValueError(msg)
    return True, blocks, "" if long_prompt else job.prompt


async def generate(job: GenerateJob, deps: Deps, progress: Progress) -> Deck:
    """Документ презентации из материалов или темы."""
    await progress(0, "Читаем материалы")
    grounded, blocks, request = await _read_materials(job, deps)

    pii = privacy.PiiMap()
    await progress(1, "Скрываем ФИО и контакты")
    anon_blocks = [(b, privacy.anonymize(b.text, pii)) for b in blocks]
    request_anon = privacy.anonymize(request, pii)

    hidden = _n(len(pii.by_label), "упоминание", "упоминания", "упоминаний")
    await progress(2, f"Скрыли {hidden} ФИО и контактов. Ищем цифры и даты")
    registry, text = facts.extract(anon_blocks, pii) if grounded else ({}, "")

    mode: DeckMode = "grounded" if grounded else "topic"
    where = (
        f"Нашли в материалах цифр и дат: {len(registry)}. Составляем слайды"
        if grounded
        else "Пишем слайды по теме"
    )
    await progress(3, where)
    n = max(MIN_CONTENT_SLIDES, min(job.slides - SERVICE_SLIDES, MAX_CONTENT_SLIDES))
    title, slides, warnings = await composer.generate(
        deps.llm, mode, request_anon, n, composer.Source(text, registry, pii)
    )

    await progress(4, "Проверяем слайды")
    # Цифры в названии тоже привязываем к фактам источника,
    # иначе они выглядят непроверенными.
    title_segs = composer.Checker(registry, pii, mode).segments(
        pii.hide_known(title), "название"
    ) or [Segment(text=title)]
    all_slides = [
        Slide(
            kind="title",
            title=title_segs,
            subtitle=[Segment(text=job.speaker)] if job.speaker else [],
        ),
        *slides,
        Slide(kind="closing", title=[Segment(text="Спасибо за внимание!")]),
    ]
    deck = Deck(
        title=title,
        mode=mode,
        slides=all_slides,
        facts={k: v for k, v in registry.items() if k in _used_facts(all_slides)},
        warnings=warnings,
        pii_hidden=len(pii.by_label),
    )
    await context.save(
        deps.storage,
        job.project_id,
        context.ProjectContext(
            mode=mode,
            request=request_anon,
            text=text,
            facts=registry,
            pii_encrypted=context.ProjectContext.encrypt(pii),
        ),
    )
    await progress(5, "Открываем редактор")
    return deck


async def edit(job: EditJob, deps: Deps, progress: Progress) -> tuple[Deck, str]:
    """Документ после правки словами и ответ пользователю."""
    await progress(3, "Выполняем просьбу")
    ctx = await context.load(deps.storage, job.project_id)
    pii = ctx.pii if ctx else privacy.PiiMap()
    registry = ctx.facts if ctx else dict(job.deck.facts)
    text = ctx.text if ctx else ""
    instruction = privacy.anonymize(job.instruction, pii)
    title, slides, reply, warnings = await composer.edit(
        deps.llm,
        job.deck,
        instruction,
        composer.Source(text, registry, pii),
        job.focus_slide,
    )

    # Титульный и финальный слайды остаются на месте, меняется содержательная часть.
    head = [s for s in job.deck.slides[:1] if s.kind == "title"]
    tail = [s for s in job.deck.slides[-1:] if s.kind == "closing"]
    if head and title != job.deck.title:
        head = [head[0].model_copy(update={"title": [Segment(text=title)]})]
    new_slides = [*head, *slides, *tail]
    transitions = {s.id: s.transition for s in job.deck.slides}
    for slide in slides:
        slide.transition = transitions.get(slide.id, "none")
    used = _used_facts(new_slides)
    deck = job.deck.model_copy(
        update={
            "title": title,
            "slides": new_slides,
            "facts": {
                **job.deck.facts,
                **{k: v for k, v in registry.items() if k in used},
            },
            "warnings": warnings,
        }
    )
    if warnings:
        reply += (
            " Часть изменений не прошла проверку цифр "
            f"и не применена ({len(warnings)})."
        )
    return deck, reply


async def export(job: ExportJob, deps: Deps, progress: Progress) -> str:
    """Ключ PPTX-файла, собранного по шаблону министерства."""
    await progress(0, "Собираем PPTX по шаблону министерства")
    data = render_pptx.render(job.deck, deps.template)
    if job.format == "pdf":
        await progress(1, "Сохраняем в PDF")
        data = await convert.pptx_to_pdf(data)
    key = f"projects/{job.project_id}/exports/{job.run_id}.{job.format}"
    await deps.storage.put(key, data, EXPORT_MIME[job.format])
    return key
