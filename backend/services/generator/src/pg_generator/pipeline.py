"""Задания генератора: generate (материалы → документ), edit (правка словами), export (документ → PPTX)."""

import logging
import re
import tempfile
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

from pg_core.models import STAGES, TOPIC_MAX_CHARS, TOPIC_STAGES_THIRD, Deck, EditJob, ExportJob, GenerateJob, Segment, Slide
from pg_core.storage import PPTX_MIME, Storage

from . import composer, context, facts, ingest, privacy, render_pptx
from .llm import LLMProvider

log = logging.getLogger(__name__)

Progress = Callable[..., Awaitable[None]]  # (stage, message, *, stages=None)


@dataclass
class Deps:
    llm: LLMProvider
    storage: Storage
    template: Path


def _n(n: int, one: str, few: str, many: str) -> str:
    """Число со словом в нужной форме: 3 упоминания, 5 упоминаний."""
    m10, m100 = n % 10, n % 100
    word = one if m10 == 1 and m100 != 11 else few if 2 <= m10 <= 4 and not 12 <= m100 <= 14 else many
    return f"{n} {word}"


_SPEAKER_RE = re.compile(r"^[ \t]*Доклад(?:чик|ывает)[ \t]*[:—–-][ \t]*(.{3,150}?)[ \t.]*$", re.M)


def find_speaker(texts: list[str]) -> str:
    """Докладчик из строки «Докладчик: ФИО, должность» в начале материалов.

    Берётся из исходного текста на нашей стороне и в LLM не уходит: на титульном слайде нужны
    настоящие ФИО, а модель видит только метки.
    """
    for text in texts:
        m = _SPEAKER_RE.search(text[:3000])
        if m:
            return m.group(1).strip()
    return ""


def _merge_fixed(old: list[Slide], content: list[Slide]) -> list[Slide]:
    """Слайды не для LLM (титульный, финальный) остаются на своих местах вокруг новых содержательных.

    В LLM уходят только содержательные слайды. Ведущие и замыкающие служебные слайды остаются в начале и
    в конце; служебный слайд из середины встаёт после того же содержательного слайда, что и раньше.
    """
    fixed = [i for i, s in enumerate(old) if s.kind not in composer.CONTENT_KINDS]
    if not fixed:
        return content
    lead = 0
    while lead < len(old) and old[lead].kind not in composer.CONTENT_KINDS:
        lead += 1
    trail = len(old)
    while trail > lead and old[trail - 1].kind not in composer.CONTENT_KINDS:
        trail -= 1
    after: dict[str, list[Slide]] = {}  # id содержательного слайда → служебные слайды сразу за ним
    orphans: list[Slide] = []
    prev: str | None = None
    for s in old[lead:trail]:
        if s.kind in composer.CONTENT_KINDS:
            prev = s.id
        elif prev is not None:
            after.setdefault(prev, []).append(s)
    ids = {s.id for s in content}
    for anchor, slides in after.items():
        if anchor not in ids:
            orphans += slides  # слайд, за которым он стоял, убран: служебный остаётся перед финальными
    middle: list[Slide] = []
    for s in content:
        middle += [s, *after.get(s.id, [])]
    return [*old[:lead], *middle, *orphans, *old[trail:]]


def _used_facts(slides: list[Slide]) -> set[str]:
    return {
        seg.fact
        for s in slides
        for part in (s.title, s.subtitle, *(i.text for i in s.items), *(i.value for i in s.items))
        for seg in part
        if seg.fact
    }


async def generate(job: GenerateJob, deps: Deps, progress_raw: Progress) -> Deck:
    long_prompt = not job.topic and len(job.prompt.strip()) > TOPIC_MAX_CHARS
    grounded = bool(job.sources) or long_prompt
    stages = STAGES if grounded else [*STAGES[:2], TOPIC_STAGES_THIRD, *STAGES[3:]]

    async def progress(stage: int, message: str) -> None:
        await progress_raw(stage, message, stages=stages)

    await progress(0, "Читаем материалы")
    blocks: list[ingest.Block] = []
    truncated = False
    if grounded:
        with tempfile.TemporaryDirectory() as tmp:
            files = []
            for i, src in enumerate(job.sources):
                path = Path(tmp) / f"{i}{Path(src.name).suffix.lower()}"
                path.write_bytes(await deps.storage.get(src.key))
                files.append((path, src.name))
            blocks, truncated = ingest.collect(job.prompt if long_prompt else "", files)
        request = "" if long_prompt else job.prompt
        speaker = job.speaker or find_speaker([b.text for b in blocks])
        if not blocks:
            raise ValueError("В файлах не нашлось текста. Проверьте, что это не скан, или вставьте текст в сообщение")
    else:
        request = job.prompt
        speaker = job.speaker
        if not request.strip():
            raise ValueError("Напишите тему презентации или прикрепите доклад")

    pii = privacy.PiiMap()
    await progress(1, "Скрываем ФИО и контакты")
    anon_blocks = [(b, privacy.anonymize(b.text, pii)) for b in blocks]
    request_anon = privacy.anonymize(request, pii)

    hidden = f"Скрыли {_n(len(pii.by_label), 'упоминание', 'упоминания', 'упоминаний')} ФИО и контактов"
    await progress(2, f"{hidden}. Ищем цифры и даты" if grounded else f"{hidden}. Продумываем структуру")
    registry, text = facts.extract(anon_blocks, pii) if grounded else ({}, "")

    mode = "grounded" if grounded else "topic"
    where = f"Нашли в материалах цифр и дат: {len(registry)}. Составляем слайды" if grounded else "Пишем слайды по теме"
    await progress(3, where)
    n = max(3, min(job.slides - 2, 18))
    title, slides, warnings = await composer.generate(deps.llm, mode, text, request_anon, n, registry, pii)

    await progress(4, "Проверяем слайды")
    # Цифры в названии тоже привязываем к фактам источника, иначе они выглядят непроверенными.
    title_segs = composer.Checker(registry, pii, mode, source=text).segments(pii.hide_known(title), "название") or [Segment(text=title)]
    all_slides = [
        Slide(kind="title", title=title_segs, subtitle=[Segment(text=speaker)] if speaker else []),
        *slides,
        Slide(kind="closing", title=[Segment(text="Спасибо за внимание!")]),
    ]
    deck = Deck(
        title=title,
        mode=mode,
        slides=all_slides,
        facts={k: v for k, v in registry.items() if k in _used_facts(all_slides)},
        warnings=[
            *([f"Материалы длиннее {ingest.MAX_CHARS // 1000} тыс. знаков: в слайды вошло только начало"] if truncated else []),
            *warnings,
        ],
        pii_hidden=len(pii.by_label),
    )
    await context.save(
        deps.storage,
        job.project_id,
        context.ProjectContext(mode=mode, request=request_anon, text=text, facts=registry, pii_encrypted=context.ProjectContext.encrypt(pii)),
    )
    await progress(5, "Открываем редактор")
    return deck


async def edit(job: EditJob, deps: Deps, progress: Progress) -> tuple[Deck, str]:
    await progress(3, "Выполняем просьбу")
    ctx = await context.load(deps.storage, job.project_id)
    pii = ctx.pii if ctx else privacy.PiiMap()
    known = len(pii.by_label)
    registry = ctx.facts if ctx else dict(job.deck.facts)
    text = ctx.text if ctx else ""
    instruction = privacy.anonymize(job.instruction, pii)
    title, slides, reply, warnings = await composer.edit(deps.llm, job.deck, instruction, text, registry, pii, job.focus_slide)
    if ctx and len(pii.by_label) > known:  # в правке встретились новые ФИО — их метки нужны и следующим правкам
        await context.save(deps.storage, job.project_id, ctx.model_copy(update={"pii_encrypted": context.ProjectContext.encrypt(pii)}))

    # Титульный и финальный слайды остаются на своих местах, меняется содержательная часть.
    new_slides = _merge_fixed(job.deck.slides, slides)
    if not title:  # название не прошло проверку — остаётся прежним
        title = job.deck.title
    elif title != job.deck.title and new_slides[0].kind == "title":
        segs = composer.Checker(registry, pii, job.deck.mode, composer.manual_numbers(job.deck), source=text).segments(pii.hide_known(title), "название")
        new_slides[0] = new_slides[0].model_copy(update={"title": segs or [Segment(text=title)]})
    used = _used_facts(new_slides)
    deck = job.deck.model_copy(
        update={
            "title": title,
            "slides": new_slides,
            "facts": {**job.deck.facts, **{k: v for k, v in registry.items() if k in used}},
            "warnings": warnings,
        }
    )
    if warnings:
        reply += f" Часть изменений не прошла проверку цифр и не применена ({len(warnings)})."
    return deck, reply


async def export(job: ExportJob, deps: Deps, progress: Progress) -> str:
    await progress(0, "Собираем PPTX по шаблону министерства")
    data = render_pptx.render(job.deck, deps.template)
    key = f"projects/{job.project_id}/exports/{job.run_id}.pptx"
    await deps.storage.put(key, data, PPTX_MIME)
    return key
