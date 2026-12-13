"""Задания генератора.

generate: материалы → документ, edit: правка словами, export: документ → PPTX или PDF.
"""

import logging
import re
import tempfile
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

from pg_core.factcheck import build_index
from pg_core.models import (
    STAGES,
    TOPIC_MAX_CHARS,
    TOPIC_STAGES_THIRD,
    Deck,
    DeckMode,
    DraftDeck,
    EditJob,
    ExportJob,
    Fact,
    GenerateJob,
    Segment,
    Slide,
)
from pg_core.numbers import find_numbers
from pg_core.source_index import SourceIndex
from pg_core.storage import EXPORT_MIME, Storage, export_suffix

from . import composer, context, convert, facts, ingest, privacy, render_pptx
from .llm import LLMProvider
from .render_docx import render as render_speech

log = logging.getLogger(__name__)

# (stage, message, *, stages=None, draft=None)
Progress = Callable[..., Awaitable[None]]
# Черновик слайдов отправляется на экран не чаще раза в это число секунд,
# кроме появления нового слайда: тот показывается сразу.
DRAFT_INTERVAL = 0.4

# Содержательных слайдов: от 3 до 18 (плюс титульный и финальный).
MIN_CONTENT_SLIDES = 3
MAX_CONTENT_SLIDES = 18
SERVICE_SLIDES = 2
MAX_TITLE_CHARS = 80
# Меньше этого в файлах — не доклад, а заготовка: генерировать не из чего.
MIN_SOURCE_CHARS = 200
MIN_NUMBERS_FOR_DOCUMENT = 3


@dataclass(slots=True)
class Deps:
    """Внешние зависимости заданий: LLM, хранилище и шаблон PPTX."""

    llm: LLMProvider
    storage: Storage
    template: Path


_SPEAKER_RE = re.compile(
    r"^[ \t]*Доклад(?:чик|ывает)[ \t]*[:\u2014\u2013-][ \t]*(.{3,150}?)[ \t.]*$",
    re.MULTILINE,
)


def find_speaker(texts: list[str]) -> str:
    """Докладчик из строки «Докладчик: ФИО, должность» в начале материалов.

    Берётся из исходного текста на нашей стороне и в LLM не уходит:
    на титульном слайде нужны настоящие ФИО, а модель видит только метки.
    """
    for text in texts:
        m = _SPEAKER_RE.search(text[:3000])
        if m:
            return m.group(1).strip()
    return ""


def _used_facts(slides: list[Slide]) -> set[str]:
    """Факты, на которые ссылаются слайды."""
    return {
        seg.fact
        for s in slides
        for part in (
            s.title,
            s.subtitle,
            *(part for i in s.items for part in i.parts()),
        )
        for seg in part
        if seg.fact
    }


@dataclass(slots=True)
class Materials:
    """Прочитанные материалы: режим, блоки текста и просьба пользователя."""

    grounded: bool
    blocks: list[ingest.Block]
    request: str
    truncated: bool = False


def _fallback_title(job: GenerateJob) -> str:
    """Название на случай, если модель вернула его с ошибкой."""
    first = job.prompt.strip().splitlines()[0] if job.prompt.strip() else ""
    if not first and job.sources:
        first = Path(job.sources[0].name).stem
    return first[:MAX_TITLE_CHARS].strip() or "Презентация"


def _long_prompt(job: GenerateJob) -> bool:
    """Текст запроса — доклад, а не тема.

    Повтор генерации по теме (job.topic) остаётся темой, даже если с
    уточнением текст стал длиннее. Короткая справка с цифрами — тоже
    документ: её цифры надо проверять.
    """
    prompt = job.prompt.strip()
    if job.topic:
        return False
    return len(prompt) > TOPIC_MAX_CHARS or (
        len(prompt) >= MIN_SOURCE_CHARS
        and len(find_numbers(prompt)) >= MIN_NUMBERS_FOR_DOCUMENT
    )


async def _read_materials(job: GenerateJob, deps: Deps) -> Materials:
    """Режим «по документу», блоки текста материалов и просьба пользователя."""
    long_prompt = _long_prompt(job)
    if not (job.sources or long_prompt):
        if not job.prompt.strip():
            msg = "Напишите тему презентации или прикрепите доклад"
            raise ValueError(msg)
        return Materials(grounded=False, blocks=[], request=job.prompt)
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        for i, src in enumerate(job.sources):
            path = Path(tmp) / f"{i}{Path(src.name).suffix.lower()}"
            path.write_bytes(await deps.storage.get(src.key))
            files.append((path, src.name))
        blocks, truncated = ingest.collect(job.prompt if long_prompt else "", files)
    if not blocks:
        msg = (
            "В файлах не нашлось текста. Проверьте, что это не скан, "
            "или вставьте текст в сообщение"
        )
        raise ValueError(msg)
    size = sum(len(b.text) for b in blocks)
    if size < MIN_SOURCE_CHARS:
        # Из пары слов модель сделает только пустые слайды-заглушки.
        msg = (
            f"В материалах слишком мало текста ({size} символов). "
            "Прикрепите полный доклад или опишите тему подробнее"
        )
        raise ValueError(msg)
    request = "" if long_prompt else job.prompt
    return Materials(grounded=True, blocks=blocks, request=request, truncated=truncated)


class _DraftFeed:
    """Черновик слайдов в событиях прогресса, пока модель пишет ответ.

    Последний черновик уходит и со следующими этапами: открывший страницу
    позже увидит уже написанные слайды.
    """

    def __init__(self, progress: Progress, stages: list[str]) -> None:
        """Запоминает, куда слать ход запуска и какие у него этапы."""
        self.progress = progress
        self.stages = stages
        self.draft: DraftDeck | None = None
        self.stage = 0
        self.message = ""
        self.sent_at = 0.0
        self.sent_count = -1

    async def step(self, stage: int, message: str) -> None:
        """Переходит к этапу stage и сообщает о нём."""
        self.stage, self.message = stage, message
        await self.progress(stage, message, stages=self.stages, draft=self.draft)

    async def update(self, draft: DraftDeck) -> None:
        """Отдаёт новый черновик, но не чаще интервала и только при изменениях."""
        self.draft = draft
        count = len(draft.slides) + int(draft.writing)
        now = time.monotonic()
        if (
            not draft.complete
            and count == self.sent_count
            and now - self.sent_at < DRAFT_INTERVAL
        ):
            return
        self.sent_at, self.sent_count = now, count
        await self.step(self.stage, self.message)


def _content_slides(slides: int) -> int | None:
    """Число содержательных слайдов; 0 («Авто») — число выбирает модель."""
    if not slides:
        return None
    return max(MIN_CONTENT_SLIDES, min(slides - SERVICE_SLIDES, MAX_CONTENT_SLIDES))


def _draft_sink(
    feed: _DraftFeed, speaker: str, n: int | None, expected: int
) -> composer.DraftSink:
    """Черновик для экрана: лишние слайды обрезаны, число заготовок — по ориентиру."""
    limit = n or MAX_CONTENT_SLIDES

    async def on_draft(draft: DraftDeck) -> None:
        """Черновик для показа: не больше слайдов, чем просили."""
        # Лишние слайды модели будут обрезаны: в черновике их тоже нет.
        slides = draft.slides[:limit]
        # «Авто»: пока ответ пишется, заготовок — по ориентиру, в конце — сколько
        # слайдов получилось.
        total = (
            len(slides) if draft.complete and n is None else max(expected, len(slides))
        )
        await feed.update(
            draft.model_copy(
                update={
                    "speaker": speaker,
                    "total": total,
                    "slides": slides,
                    "writing": draft.writing and len(draft.slides) < limit,
                }
            )
        )

    return on_draft


def _shortage_warnings(n: int | None, made: int, *, truncated: bool) -> list[str]:
    """Предупреждения о том, что вошло не всё: текст обрезан, слайдов меньше."""
    out: list[str] = []
    if truncated:
        out.append(
            f"Материалы длиннее {ingest.MAX_CHARS:,} символов: ".replace(",", " ")
            + "конец текста не учтён. Разделите доклад или сократите его."
        )
    if n is not None and made < n:
        out.append(
            f"Получилось {made} содержательных слайдов из {n}: "
            "в материалах не хватило содержания на остальные."
        )
    return out


async def generate(
    job: GenerateJob, deps: Deps, progress_raw: Progress
) -> tuple[Deck, SourceIndex]:
    """Документ презентации из материалов или темы и индекс доклада для проверки.

    Индекс строится из исходного текста (с настоящими ФИО) и в LLM не уходит:
    его хранит api и сверяет с ним слайды после каждой правки.
    """
    feed = _DraftFeed(progress_raw, _stages(job))
    prep = await _prepare(job, deps, feed.step)
    source, mode, speaker = prep.source, prep.mode, prep.speaker
    await feed.step(3, "Пишем слайды")
    n = _content_slides(job.slides)
    on_draft = _draft_sink(
        feed, speaker, n, n or composer.auto_slides(mode, len(source.text))
    )
    title, slides, warnings = await composer.generate(
        composer.drafting(deps.llm, source, on_draft),
        mode,
        prep.request_anon,
        n,
        source,
    )
    title = title or _fallback_title(job)
    warnings = [
        *_shortage_warnings(n, len(slides), truncated=prep.materials.truncated),
        *warnings,
    ]

    await feed.step(4, "Проверяем слайды")
    all_slides = _framed(slides, _title_segments(title, source, mode), speaker)
    deck = Deck(
        title=title,
        mode=mode,
        slides=all_slides,
        facts={k: v for k, v in source.facts.items() if k in _used_facts(all_slides)},
        warnings=warnings,
        pii_hidden=len(source.pii.by_label),
    )
    await context.save(
        deps.storage,
        job.project_id,
        context.ProjectContext(
            mode=mode,
            request=prep.request_anon,
            text=source.text,
            facts=source.facts,
            pii_encrypted=context.ProjectContext.encrypt(source.pii),
        ),
    )
    await feed.step(5, "Открываем редактор")
    return deck, _report_index(prep)


def _stages(job: GenerateJob) -> list[str]:
    """Этапы запуска; по теме третий — не поиск цифр, а продумывание структуры."""
    if job.sources or _long_prompt(job):
        return STAGES
    return [*STAGES[:2], TOPIC_STAGES_THIRD, *STAGES[3:]]


@dataclass(frozen=True, slots=True)
class _Prepared:
    """Материалы, готовые к генерации: обезличенные, с фактами и докладчиком."""

    materials: Materials
    speaker: str
    request_anon: str
    source: composer.Source
    mode: DeckMode


async def _prepare(job: GenerateJob, deps: Deps, progress: Progress) -> _Prepared:
    """Читает материалы, скрывает ПДн и размечает числа доклада фактами."""
    await progress(0, "Читаем материалы")
    materials = await _read_materials(job, deps)
    blocks = materials.blocks
    # Докладчик — из формы или строки «Докладчик: …» в материалах; в LLM не уходит.
    speaker = job.speaker or find_speaker([b.text for b in blocks])

    pii = privacy.PiiMap()
    # Тексты этапов — только о том, что происходит, без устройства сервиса:
    # пользователь не технический (решение 2026-12-12).
    await progress(1, "Разбираем содержание")
    # Докладчик из формы в LLM не уходит, но его ФИО и фамилию скрываем и в тексте.
    *anon_texts, request_anon = privacy.anonymize_all(
        [b.text for b in blocks] + [materials.request],
        pii,
        [speaker] if speaker else [],
    )
    anon_blocks = list(zip(blocks, anon_texts, strict=True))

    await progress(2, "Продумываем структуру презентации")
    registry, text = facts.extract(anon_blocks) if materials.grounded else ({}, "")
    mode: DeckMode = "grounded" if materials.grounded else "topic"
    source = composer.Source(text, registry, pii)
    return _Prepared(materials, speaker, request_anon, source, mode)


def _title_segments(
    title: str, source: composer.Source, mode: DeckMode
) -> list[Segment]:
    """Название с цифрами, привязанными к фактам: иначе они выглядят непроверенными."""
    checker = composer.Checker(source.facts, source.pii, mode, source=source.text)
    segs = checker.segments(source.pii.hide_known(title), "название")
    return segs or [Segment(text=title)]


def _framed(slides: list[Slide], title: list[Segment], speaker: str) -> list[Slide]:
    """Слайды между титульным (название и докладчик) и финальным."""
    return [
        Slide(
            kind="title",
            title=title,
            subtitle=[Segment(text=speaker)] if speaker else [],
        ),
        *slides,
        Slide(kind="closing", title=[Segment(text="Спасибо за внимание!")]),
    ]


def _report_index(prep: _Prepared) -> SourceIndex:
    """Источник подтверждения — доклад, просьба пользователя и докладчик из формы."""
    speaker = prep.speaker
    return build_index(
        [
            *(b.text for b in prep.materials.blocks),
            prep.materials.request,
            f"Докладчик: {speaker}" if speaker else "",
        ],
        has_report=prep.materials.grounded,
    )


def _keep_service_slides(old: list[Slide], content: list[Slide]) -> list[Slide]:
    """Слайды не для LLM (титульный, финальный) на прежних местах.

    LLM видит только содержательные слайды. Служебные в начале и в конце
    остаются в начале и в конце, остальные — на своих позициях.
    """
    is_service = [s.kind not in composer.CONTENT_KINDS for s in old]
    service = [i for i, flag in enumerate(is_service) if flag]
    lead = 0
    while lead < len(old) and is_service[lead]:
        lead += 1
    trail = 0
    while trail < len(old) - lead and is_service[-1 - trail]:
        trail += 1
    out = [*old[:lead], *content]
    for i in service:
        if lead <= i < len(old) - trail:
            out.insert(min(i, len(out)), old[i])
    return [*out, *old[len(old) - trail :]]


def _set_title(slides: list[Slide], title: list[Segment]) -> None:
    """Название — на первый титульный слайд, где бы он ни стоял."""
    for i, s in enumerate(slides):
        if s.kind == "title":
            slides[i] = s.model_copy(update={"title": title})
            return


async def edit(job: EditJob, deps: Deps, progress: Progress) -> tuple[Deck, str]:
    """Документ после правки словами и ответ пользователю."""
    await progress(3, "Выполняем просьбу")
    ctx = await context.load(deps.storage, job.project_id)
    source = composer.Source(
        ctx.text if ctx else "",
        ctx.facts if ctx else dict(job.deck.facts),
        ctx.pii if ctx else privacy.PiiMap(),
    )
    known = len(source.pii.by_label)
    title, slides, reply, warnings = await composer.edit(
        deps.llm,
        job.deck,
        privacy.anonymize(job.instruction, source.pii),
        source,
        composer.Focus(job.focus_slide, job.targets),
    )
    # Карта ПДн пополнилась: пользователь вписал новые ФИО или контакты —
    # их метки нужны и следующим правкам.
    if ctx is None or len(source.pii.by_label) > known:
        await _save_edit_context(deps, job, source, ctx.request if ctx else "")

    new_slides = _keep_service_slides(job.deck.slides, slides)
    if title != job.deck.title:
        # Новое название — на титульный слайд, где бы он ни стоял.
        _set_title(new_slides, _edited_title(job.deck, title, source))
    _keep_transitions(job.deck.slides, slides)
    deck = _edited_deck(job.deck, title, new_slides, source.facts, warnings)
    if warnings:
        reply += (
            " Часть изменений не применена: в материалах не нашлось нужных сведений."
        )
    return deck, reply


async def _save_edit_context(
    deps: Deps, job: EditJob, source: composer.Source, request: str
) -> None:
    """Сохраняет контекст проекта с пополненной картой ПДн."""
    await context.save(
        deps.storage,
        job.project_id,
        context.ProjectContext(
            mode=job.deck.mode,
            request=request,
            text=source.text,
            facts=source.facts,
            pii_encrypted=context.ProjectContext.encrypt(source.pii),
        ),
    )


def _edited_title(deck: Deck, title: str, source: composer.Source) -> list[Segment]:
    """Новое название; его цифры тоже привязываются к фактам источника."""
    checker = composer.Checker(
        source.facts,
        source.pii,
        deck.mode,
        composer.manual_numbers(deck),
        source=source.text,
    )
    return checker.segments(source.pii.hide_known(title), "название") or [
        Segment(text=title)
    ]


def _keep_transitions(old: list[Slide], slides: list[Slide]) -> None:
    """Переходы между слайдами остаются такими, какими их выбрал человек."""
    transitions = {s.id: s.transition for s in old}
    for slide in slides:
        slide.transition = transitions.get(slide.id, "none")


def _edited_deck(
    deck: Deck,
    title: str,
    slides: list[Slide],
    registry: dict[str, Fact],
    warnings: list[str],
) -> Deck:
    """Документ с новыми слайдами и фактами, на которые они ссылаются."""
    used = _used_facts(slides)
    return deck.model_copy(
        update={
            "title": title,
            "slides": slides,
            "facts": {
                **deck.facts,
                **{k: v for k, v in registry.items() if k in used},
            },
            "warnings": warnings,
        }
    )


async def export(job: ExportJob, deps: Deps, progress: Progress) -> str:
    """Сборка файла текущей ревизии и возврат ключа в хранилище."""
    if job.format == "docx":
        await progress(0, "Готовим речь докладчика")
        data = render_speech(job.deck)
    else:
        await progress(0, "Готовим файл презентации")
        data = render_pptx.render(job.deck, deps.template)
    if job.format == "pdf":
        await progress(1, "Сохраняем в PDF")
        data = await convert.pptx_to_pdf(data)
    key = f"projects/{job.project_id}/exports/{job.run_id}{export_suffix(job.format)}"
    await deps.storage.put(key, data, EXPORT_MIME[job.format])
    return key
