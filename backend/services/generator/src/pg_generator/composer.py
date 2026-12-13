"""Составление и правка слайдов через LLM с проверкой ответа.

Режим «по документу» (grounded): числа только ссылками {F-n} на факты,
извлечённые кодом из источника.
Режим «по теме» (topic): источника нет, содержание пишет модель;
её цифры остаются обычным текстом.
"""

import json
import logging
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, cast

from pg_core.models import (
    Deck,
    DeckMode,
    DraftDeck,
    Item,
    Segment,
    Slide,
    SlideKind,
    Target,
)
from pg_core.numbers import NUMBER_RE
from pg_core.targets import Resolved, resolve

from . import partial_json
from .compose_check import CELL_SEP, Checker, _items, _joined, _s, canon, norm
from .compose_rules import (
    _MISSING_CHARS,
    _TOKENS_BASE,
    _TOKENS_MAX,
    _TOKENS_PER_SLIDE,
    CONTENT_KINDS,
    MAX_TITLE,
    PII_RE,
    SPECS,
    SYSTEM_EDIT,
    SYSTEM_GENERATE,
    CaseFixer,
    Source,
    _cap,
    _schema,
    glued_key,
    glued_words,
)
from .facts import FACT_TOKEN_RE, normalize_refs
from .llm import DEFAULT_MAX_TOKENS, LLMProvider, OutputLimitError, TextSink
from .privacy import SLIDE_LABELS, PiiMap, anonymize

log = logging.getLogger(__name__)

# Интерфейс шага генерации: им пользуются pipeline и тесты.
__all__ = [
    "AUTO_CHARS_PER_SLIDE",
    "AUTO_MAX",
    "AUTO_MIN",
    "AUTO_SPREAD",
    "AUTO_TOPIC",
    "CONTENT_KINDS",
    "DRAFT_PARSE_INTERVAL",
    "TARGET_TEXT_CHARS",
    "CaseFixer",
    "Checker",
    "DraftSink",
    "Focus",
    "Source",
    "auto_slides",
    "canon",
    "deck_to_llm",
    "describe_changes",
    "draft_from",
    "drafting",
    "edit",
    "generate",
    "keep_item_ids",
    "manual_numbers",
    "targets_prompt",
]


def _slide_from(
    raw: dict[str, Any],
    n: int,
    ch: Checker,
    keep_ids: set[str],
    old: dict[str, Slide],
) -> Slide:
    """Слайд из ответа LLM; известный id сохраняется (один id — один слайд)."""
    where = f"слайд {n}"
    kind: SlideKind = raw["kind"] if raw.get("kind") in CONTENT_KINDS else "bullets"
    title = _cap(
        ch.segments(_s(raw.get("title")), f"{where}, заголовок") or [Segment(text="")]
    )
    sub: list[Segment] = []
    if kind == "section":
        sub = ch.segments(_s(raw.get("subtitle")), f"{where}, подзаголовок") or []
    kind, items = _items(raw, kind, where, ch)
    notes_segs = ch.segments(_s(raw.get("notes")), f"{where}, заметки")
    prev = old.get(raw.get("id") or "")
    # Заметки не прошли проверку — у существующего слайда оставляем прежние.
    notes = _joined(notes_segs) if notes_segs is not None else ""
    if notes_segs is None and prev is not None:
        notes = prev.notes
    slide = Slide(kind=kind, title=title, subtitle=sub, items=items, notes=notes)
    if raw.get("id") in keep_ids:
        slide.id = raw["id"]
        keep_ids.discard(raw["id"])
        if prev is not None:
            keep_item_ids(items, prev.items)
    return slide


def keep_item_ids(items: list[Item], prev: list[Item]) -> None:
    """Пункты прежнего слайда сохраняют свои id: модель присылает их без id.

    Сначала пункт с тем же текстом, затем оставшийся прежний на том же месте.
    Иначе после любой правки все пункты выглядят новыми: редактор показывает
    правку на нетронутых слайдах, а выделенные пункты теряются.
    """

    def text(i: Item) -> tuple[str, ...]:
        """Текст пункта по частям, для сравнения пунктов между собой."""
        return tuple(_joined(p) for p in i.parts())

    free = {p.id: text(p) for p in prev}
    rest: list[int] = []
    for place, item in enumerate(items):
        same = next((k for k, v in free.items() if v == text(item)), None)
        if same is None:
            rest.append(place)
            continue
        item.id = same
        del free[same]
    for place in rest:
        if place < len(prev) and prev[place].id in free:
            items[place].id = prev[place].id
            del free[prev[place].id]


def _slides_from(
    data: dict[str, Any],
    ch: Checker,
    keep_ids: set[str],
    fallback_title: str = "Презентация",
    old: dict[str, Slide] | None = None,
) -> tuple[str, list[Slide]]:
    """Название и слайды из ответа LLM.

    Название с ошибкой не заменяет прежнее: остаётся fallback_title.
    """
    title_segs = ch.segments(_s(data.get("title")), "название") or []
    if ch.errors:
        ch.bad.add(0)
    title = _joined(title_segs).strip()[:MAX_TITLE] or fallback_title
    slides: list[Slide] = []
    shown: dict[str, int] = {}
    old = old or {}
    raw_slides = data.get("slides") or []
    for n, raw in enumerate(raw_slides if isinstance(raw_slides, list) else [], 1):
        errors = len(ch.errors) + len(ch.soft)
        if isinstance(raw, dict):
            slide = _slide_from(raw, n, ch, keep_ids, old)
            kept = _kept_slide(slide, n, ch, old, shown)
            if kept is not None:
                slides.append(kept)
        else:
            # Слайд не по схеме: пропускаем, при повторе модель увидит ошибку.
            ch.errors.append(f"слайд {n}: ожидался объект слайда, а не текст")
        if len(ch.errors) + len(ch.soft) > errors:
            ch.bad.add(n)
    return title, slides


def _kept_slide(
    slide: Slide, n: int, ch: Checker, old: dict[str, Slide], shown: dict[str, int]
) -> Slide | None:
    """Слайд для итогового списка: без пунктов остаётся прежний, если он был."""
    if SPECS[slide.kind].min_items and not slide.items:
        # После проверки фактов даже непустой ответ может потерять все
        # пункты. Номер для повтора относится к исходному массиву slides.
        ch.errors.append(
            f"слайд {n}: остался только заголовок. Заполни items "
            "содержательными пунктами по теме слайда"
        )
        return old.get(slide.id)
    _check_repeats(slide, n, shown, ch)
    return slide


def _check_repeats(slide: Slide, n: int, shown: dict[str, int], ch: Checker) -> None:
    """Цифра крупно (в value) на двух слайдах — повтор, а не новая информация.

    На реальных докладах модель показывала одни и те же числа карточками,
    шкалой и диаграммой подряд. Выводы не проверяются: там повтор уместен.
    """
    for item in slide.items:
        for seg in item.value:
            if not seg.fact:
                continue
            first = shown.setdefault(seg.fact, n)
            if first != n:
                ch.soft.append(
                    f"слайд {n}: цифра «{seg.text}» уже показана на слайде {first} — "
                    "покажи на этом слайде другие сведения"
                )


def _merge_answers(
    first: dict[str, Any], second: dict[str, Any], bad: set[int]
) -> dict[str, Any]:
    """Ответ повтора, где исправные слайды первого ответа остались как были.

    На повторе модель переписывает всю презентацию и, исправляя одну ошибку,
    портит остальное: на реальных докладах после замечания к одному слайду
    она убирала верные ссылки на цифры со всех слайдов. Поэтому из повтора
    берём только слайды с ошибками. Если число слайдов изменилось, по
    номерам их не сопоставить — берём повтор целиком.
    """
    old, new = first.get("slides"), second.get("slides")
    if not isinstance(old, list) or not isinstance(new, list) or len(old) != len(new):
        return second
    merged = dict(second)
    for key in ("reply", "missing"):
        # Ответ пользователю повтор может не заполнить — берём из первого.
        if not merged.get(key):
            merged[key] = first.get(key)
    merged["slides"] = [new[i] if i + 1 in bad else old[i] for i in range(len(old))]
    if 0 not in bad:
        merged["title"] = first.get("title")
    return merged


# Черновик разбирается не чаще раза в это число секунд.
DRAFT_PARSE_INTERVAL = 0.25
# Получает черновик для экрана: название, готовые слайды, «пишется ещё один».
DraftSink = Callable[[DraftDeck], Awaitable[None]]
# Недописанная ссылка на факт или метка ПДн в конце черновика.
_TAIL_TOKEN_RE = re.compile(r"(?:\{[^}]*|⟦[^⟧]*|\[[A-ZА-ЯЁ_\d-]*)$")


def _draft_text(value: object, source: Source) -> list[Segment]:
    """Текст черновика: цифры из источника вместо ссылок, ПДн вместо меток.

    Только для показа, без проверки: итоговые слайды проходит Checker.
    """
    text = normalize_refs(_TAIL_TOKEN_RE.sub("", _s(value)))

    def fact(m: re.Match[str]) -> str:
        """Число из доклада вместо метки факта; неизвестная метка — пусто."""
        found = source.facts.get(m.group(1))
        return found.raw if found else ""

    def person(m: re.Match[str]) -> str:
        """Имя или учреждение вместо метки; контакты на слайд не попадают."""
        # Как в Checker: на слайд — ФИО и названия учреждений, контакты — никогда.
        label = m.group()
        return source.pii.restore(label) if label.startswith(SLIDE_LABELS) else ""

    text = PII_RE.sub(person, FACT_TOKEN_RE.sub(fact, text))
    # Одиночные суррогаты (\ud83d без пары) не сериализуются в JSON события.
    text = text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return [Segment(text=text)] if text else []


def _draft_item(item_id: str, kind: str, it: dict[str, Any], source: Source) -> Item:
    """Пункт черновика; у таблицы text — ячейки через «|»."""
    value = _draft_text(it.get("value"), source)
    if kind == "table":
        cells = [_draft_text(c.strip(), source) for c in _s(it.get("text")).split("|")]
        return Item(id=item_id, value=value, cells=cells)
    return Item(id=item_id, value=value, text=_draft_text(it.get("text"), source))


def draft_from(data: object, source: Source) -> DraftDeck:
    """Название, слайды и признак «пишется ещё слайд» из недописанного ответа.

    Слайд попадает в черновик, когда известен его вид: без вида его не
    нарисовать. Идентификаторы постоянны (draft-N), чтобы экран не мигал.
    """
    if not isinstance(data, dict):
        return DraftDeck()
    title = "".join(seg.text for seg in _draft_text(data.get("title"), source))
    slides: list[Slide] = []
    raw_slides = data.get("slides")
    for n, raw in enumerate(raw_slides if isinstance(raw_slides, list) else []):
        if not isinstance(raw, dict):
            continue
        kind = raw.get("kind")
        if kind not in SPECS:
            return DraftDeck(title=title[:MAX_TITLE], slides=slides, writing=True)
        raw_items = raw.get("items")
        items = [
            _draft_item(f"draft-{n}-{j}", kind, it, source)
            for j, it in enumerate(raw_items if isinstance(raw_items, list) else [])
            if isinstance(it, dict)
        ]
        slides.append(
            Slide(
                id=f"draft-{n}",
                kind=cast("SlideKind", kind),
                title=_draft_text(raw.get("title"), source),
                subtitle=_draft_text(raw.get("subtitle"), source),
                items=items,
                notes="".join(
                    seg.text for seg in _draft_text(raw.get("notes"), source)
                ),
            )
        )
    return DraftDeck(title=title[:MAX_TITLE], slides=slides)


class _Drafting:
    """LLM, первый ответ которой идёт потоком и показывается черновиком.

    Повтор с исправлениями не показывается: на экране остаётся первый
    вариант, пока не придёт проверенный документ.
    """

    def __init__(self, llm: LLMProvider, source: Source, on_draft: DraftSink) -> None:
        """Запоминает модель, источник и получателя черновика."""
        self.llm = llm
        self.source = source
        self.on_draft = on_draft
        self.first = True
        self.parsed_at = 0.0

    async def _sink(self, text: str) -> None:
        """Разбирает недописанный ответ и отдаёт черновик не чаще интервала."""
        # Разбор идёт с начала текста: на каждый кусок потока он был бы
        # квадратичным. Последний вариант всё равно приходит с complete.
        now = time.monotonic()
        if now - self.parsed_at < DRAFT_PARSE_INTERVAL:
            return
        self.parsed_at = now
        await self.on_draft(draft_from(partial_json.parse(text), self.source))

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int = DEFAULT_MAX_TOKENS,
        on_text: TextSink | None = None,
    ) -> dict[str, Any]:
        """Ответ модели по схеме; по ходу ответа отдаёт черновик слайдов."""
        if not self.first or on_text is not None:
            return await self.llm.complete_json(
                messages, schema, name, max_tokens, on_text=on_text
            )
        # Поток — до первого дописанного ответа: если ответ оборвался по длине,
        # сжатый повтор тоже рисуется на экране.
        data = await self.llm.complete_json(
            messages, schema, name, max_tokens, on_text=self._sink
        )
        self.first = False
        # Ответ дописан: черновик окончателен, даже если поток был выключен.
        # Сбой показа не должен превращать готовый ответ в ошибку генерации.
        try:
            final = draft_from(data, self.source)
            await self.on_draft(final.model_copy(update={"complete": True}))
        # pylint: disable-next=broad-exception-caught
        except Exception:
            log.warning("Не удалось показать итоговый черновик", exc_info=True)
        return data


def drafting(llm: LLMProvider, source: Source, on_draft: DraftSink) -> LLMProvider:
    """LLM для generate, показывающая черновик слайдов, пока пишется ответ."""
    return _Drafting(llm, source, on_draft)


async def _ask[T](
    llm: LLMProvider,
    messages: list[dict[str, str]],
    schema: dict[str, Any],
    build: Callable[[dict[str, Any]], tuple[T, Checker]],
    slides: int,
) -> tuple[dict[str, Any], T, list[str]]:
    """Вызов, проверка и один повтор с перечнем ошибок.

    slides — сколько слайдов в ответе: от этого зависит предел его длины.

    Если повтор не помог, проблемные пункты убираются с предупреждением.
    """
    budget = min(_TOKENS_BASE + _TOKENS_PER_SLIDE * slides, _TOKENS_MAX)
    try:
        data = await llm.complete_json(messages, schema, "presentation", budget)
    except OutputLimitError:
        # Не отправляем оборванный JSON обратно и не сокращаем источник.
        # Даже на верхнем пределе запрос меняется, повторяем только один раз.
        budget = _TOKENS_MAX
        compact = (
            "Сохрани запрошенное число слайдов и факты. Излагай кратко, "
            "без повторов и длинных цитат. В notes пиши одно короткое "
            "предложение. Верни только готовый JSON."
        )
        system, *rest = messages
        messages = [{**system, "content": system["content"] + "\n" + compact}, *rest]
        data = await llm.complete_json(messages, schema, "presentation", budget)
    result, ch = build(data)
    if ch.errors or ch.soft:
        fix = (
            "В ответе есть нарушения правил:\n- "
            + "\n- ".join([*ch.errors, *ch.soft][:30])
            + "\nИсправь их и верни ответ целиком в том же формате; "
            "слайды без ошибок верни без изменений. "
            "Число, которое есть в источнике, пиши ссылкой {F-n} на него, а не "
            "удаляй и не заменяй словами вроде «в текущем году»."
        )
        messages = [
            *messages,
            {"role": "assistant", "content": json.dumps(data, ensure_ascii=False)},
            {"role": "user", "content": fix},
        ]
        try:
            retry = await llm.complete_json(messages, schema, "presentation", budget)
        except OutputLimitError:
            # Первый ответ уже прошёл проверку с удалением недостоверных пунктов.
            # Не теряем эти слайды, если оборвалась только корректировка.
            pass
        else:
            data = _merge_answers(data, retry, ch.bad)
            result, ch = build(data)
    return data, result, [f"Не вошло в слайды: {e}" for e in ch.errors]


# «Авто»: модель сама выбирает число содержательных слайдов в этих пределах
# (вместе с титульным и финальным — не больше 20).
AUTO_MIN = 3
AUTO_MAX = 18
# Ориентир для «Авто»: по теме — обычная презентация, по документу — слайд
# примерно на каждые AUTO_CHARS_PER_SLIDE символов источника.
AUTO_TOPIC = 8
AUTO_CHARS_PER_SLIDE = 700
AUTO_SPREAD = 2


def auto_slides(mode: DeckMode, source_chars: int) -> int:
    """Ожидаемое число содержательных слайдов в режиме «Авто».

    Это ориентир для модели и для заготовок на экране, а не требование.
    """
    if mode == "topic":
        return AUTO_TOPIC
    guess = round(source_chars / AUTO_CHARS_PER_SLIDE) + 1
    return max(AUTO_MIN + 1, min(guess, AUTO_MAX - AUTO_SPREAD))


def _count_rule(mode: DeckMode, n_slides: int | None, source: Source) -> str:
    """Сколько слайдов писать: заданное пользователем число или выбор модели."""
    if n_slides is not None:
        return (
            f"Нужно содержательных слайдов: {n_slides} (без титульного и финального)."
        )
    guess = auto_slides(mode, len(source.text))
    return (
        "Число содержательных слайдов (без титульного и финального) выбери сам "
        f"по объёму и содержанию материала: от {AUTO_MIN} до {AUTO_MAX}. "
        "Каждой самостоятельной теме или группе цифр — свой слайд; не дроби мысль "
        "на несколько слайдов и не добавляй слайды ради объёма. "
        f"Для такого объёма обычно подходит от {guess - AUTO_SPREAD} "
        f"до {guess + AUTO_SPREAD} слайдов."
    )


def _generate_prompt(
    mode: DeckMode, request: str, n_slides: int | None, source: Source
) -> str:
    """Просьба к модели: задача, число слайдов и (по докладу) сам источник."""
    count = _count_rule(mode, n_slides, source)
    if mode != "grounded":
        return (
            f"Тема и пожелания пользователя: {request.strip()}\n{count}\n"
            "Поле missing — пустая строка."
        )
    task = request.strip() or "подготовить презентацию по докладу"
    return (
        f"Задача пользователя: {task}\n{count}\n"
        "Тему просьбы раскрывай подробнее остального. "
        "Если пользователь просит то, чего в источнике нет, не придумывай, "
        "а перечисли эти темы в поле missing через запятую, каждую не длиннее "
        "пяти слов, с маленькой буквы; иначе missing — пустая строка.\n\n"
        f"Источник (обезличен, числа размечены):\n{source.text}"
    )


def _missing_warning(data: dict[str, Any], source: Source) -> list[str]:
    """Предупреждение о темах просьбы, которых нет в докладе; их нет — пусто."""
    missing = FACT_TOKEN_RE.sub("", _s(data.get("missing"))).strip(" .")
    if not missing:
        return []
    missing = source.pii.restore(missing)[:_MISSING_CHARS]
    missing = missing[:1].lower() + missing[1:]
    return [f"В материалах нет сведений: {missing}. Эти темы в слайды не вошли."]


async def generate(
    llm: LLMProvider,
    mode: DeckMode,
    request: str,
    n_slides: int | None,
    source: Source,
) -> tuple[str, list[Slide], list[str]]:
    """Название, содержательные слайды и предупреждения для новой презентации.

    n_slides — сколько слайдов просил пользователь; None — «Авто»: модель
    выбирает сама. Пустое название — модель вернула его с ошибкой; запасное
    выбирает вызывающий.
    """
    messages = [
        {"role": "system", "content": SYSTEM_GENERATE[mode]},
        {"role": "user", "content": _generate_prompt(mode, request, n_slides, source)},
    ]

    def build(data: dict[str, Any]) -> tuple[tuple[str, list[Slide]], Checker]:
        """Слайды из ответа модели и проверка их чисел по докладу."""
        ch = Checker(source.facts, source.pii, mode, source=source.text)
        return _slides_from(data, ch, set(), ""), ch

    limit = AUTO_MAX if n_slides is None else n_slides
    data, (title, slides), warnings = await _ask(
        llm, messages, _schema(with_reply=False), build, limit
    )
    if mode == "grounded" and request.strip():
        warnings = [*_missing_warning(data, source), *warnings]
    if not slides:
        msg = (
            "Не получилось составить слайды. "
            "Попробуйте ещё раз или опишите задание подробнее"
        )
        raise ValueError(msg)
    # Объём задаёт пользователь (или предел «Авто»): лишнее убираем,
    # последний слайд с выводами сохраняем.
    if len(slides) > limit:
        slides = [*slides[: limit - 1], slides[-1]]
    return title, slides, warnings


def _segments_to_llm(segs: list[Segment], pii: PiiMap) -> str:
    """Сегменты для LLM: ссылки на факты и метки вместо ПДн.

    Текст обезличивается заново: пользователь мог вписать в редакторе новые ФИО
    и контакты, которых нет в карте.
    """
    return "".join(f"{{{s.fact}}}" if s.fact else anonymize(s.text, pii) for s in segs)


def _item_to_llm(kind: str, item: Item, pii: PiiMap) -> dict[str, str]:
    """Пункт в формате ответа LLM; ячейки таблицы — в text через «|»."""
    text = (
        f" {CELL_SEP} ".join(_segments_to_llm(c, pii) for c in item.cells)
        if kind == "table"
        else _segments_to_llm(item.text, pii)
    )
    return {"value": _segments_to_llm(item.value, pii), "text": text}


def deck_to_llm(deck: Deck, pii: PiiMap) -> dict[str, Any]:
    """Слайды документа в формате ответа LLM: ссылки на факты, метки вместо ПДн."""
    return {
        "title": anonymize(deck.title, pii),
        "slides": [
            {
                # Номер, который видит пользователь (титульный — 1).
                "number": n,
                "id": s.id,
                "kind": s.kind,
                "title": _segments_to_llm(s.title, pii),
                "subtitle": _segments_to_llm(s.subtitle, pii),
                "items": [_item_to_llm(s.kind, i, pii) for i in s.items],
                "notes": anonymize(s.notes, pii),
            }
            for n, s in enumerate(deck.slides, 1)
            if s.kind in CONTENT_KINDS
        ],
    }


@dataclass(frozen=True, slots=True)
class Focus:
    """На что указывает пользователь: открытый слайд и выделенные элементы."""

    # Номер открытого слайда (с 1).
    slide: int | None = None
    targets: list[Target] = field(default_factory=list)


# Длиннее этого текст выделенного элемента в просьбе обрезается.
TARGET_TEXT_CHARS = 300


def _target_text(r: Resolved, pii: PiiMap) -> str:
    """Текст выделенного элемента для LLM: обезличен, цифры — ссылками на факты."""
    if r.part == "title":
        text = _segments_to_llm(r.slide.title, pii)
    elif r.part == "subtitle":
        text = _segments_to_llm(r.slide.subtitle, pii)
    elif r.item is not None:
        parts = _item_to_llm(r.slide.kind, r.item, pii)
        text = " — ".join(p for p in (parts["value"], parts["text"]) if p.strip())
    else:
        text = _segments_to_llm(r.slide.title, pii)
    text = " ".join(text.split())
    if len(text) > TARGET_TEXT_CHARS:
        text = text[:TARGET_TEXT_CHARS].rstrip() + "…"
    return text


def targets_prompt(deck: Deck, targets: list[Target], pii: PiiMap) -> str:
    """Часть просьбы о выделенных элементах; пусто, если ничего не выделено."""
    picked = resolve(deck, targets)
    if not picked:
        return ""
    lines = []
    for r in picked:
        text = _target_text(r, pii)
        what = r.what()
        if r.part == "slide":
            what = f"весь слайд «{text}»" if text else what
            lines.append(f"- слайд {r.number}, {what}")
        else:
            lines.append(f"- слайд {r.number}, {what}: «{text}»")
    return (
        "Пользователь выделил на слайдах элементы — просьба относится к ним, "
        "«это», «этот», «эти» в просьбе означают выделенное. "
        "Остальное не меняй, если просьба этого не требует:\n" + "\n".join(lines) + "\n"
    )


def manual_numbers(deck: Deck) -> set[str]:
    """Цифры, вписанные пользователем вручную.

    При правке через чат они допустимы и в режиме «по документу».
    """
    texts = [deck.title]
    for s in deck.slides:
        texts.append(s.notes)
        for part in (
            s.title,
            s.subtitle,
            *(part for i in s.items for part in i.parts()),
        ):
            texts.extend(seg.text for seg in part if seg.fact is None)
    out = {norm(m.group()) for t in texts for m in NUMBER_RE.finditer(t)}
    out |= {glued_key(w) for t in texts for w in glued_words(t)}
    return out


async def edit(
    llm: LLMProvider,
    deck: Deck,
    instruction: str,
    source: Source,
    focus: Focus | None = None,
) -> tuple[str, list[Slide], str, list[str]]:
    """Название, слайды, ответ пользователю и предупреждения после правки."""
    mode = deck.mode
    messages = [
        {"role": "system", "content": SYSTEM_EDIT[mode]},
        {"role": "user", "content": _edit_prompt(deck, instruction, source, focus)},
    ]
    old = {s.id: s for s in deck.slides}
    allowed = manual_numbers(deck)

    def build(data: dict[str, Any]) -> tuple[tuple[str, list[Slide]], Checker]:
        """Правленые слайды из ответа модели и проверка их чисел по докладу."""
        ch = Checker(source.facts, source.pii, mode, allowed, source=source.text)
        return _slides_from(data, ch, set(old), deck.title, old), ch

    data, (title, slides), warnings = await _ask(
        llm, messages, _schema(with_reply=True), build, len(old) + 1
    )
    if not slides and any(s.kind in CONTENT_KINDS for s in deck.slides):
        msg = "Не получилось выполнить просьбу. Попробуйте сформулировать просьбу иначе"
        raise ValueError(msg)
    reply = _reply_text(data, source) or describe_changes(deck, title, slides)
    return title, slides, reply, warnings


def _edit_prompt(
    deck: Deck, instruction: str, source: Source, focus: Focus | None
) -> str:
    """Просьба к модели: документ, на что смотрит пользователь, сама просьба."""
    current = deck_to_llm(deck, pii=source.pii)
    focus = focus or Focus()
    # Выделенное точнее открытого слайда: «этот слайд» тогда — выделенный.
    where = targets_prompt(deck, focus.targets, source.pii) or (
        f"Пользователь сейчас смотрит на слайд {focus.slide}: "
        "«этот слайд» в просьбе означает его.\n"
        if focus.slide
        else ""
    )
    user = (
        "Текущая презентация (JSON). Поле number — номер слайда так, "
        "как его видит пользователь: слайд 1 — титульный, "
        "последний — финальный; их в JSON нет, они не меняются. "
        "Поле number в ответе не нужно.\n"
        f"{json.dumps(current, ensure_ascii=False)}\n\n{where}"
        f"Просьба пользователя: {instruction.strip()}"
    )
    if deck.mode == "grounded" and source.text:
        user = f"Источник (обезличен, числа размечены):\n{source.text}\n\n{user}"
    return user


def _reply_text(data: dict[str, Any], source: Source) -> str:
    """Ответ чата: факты — числами источника, неизвестные убраны, ПДн на месте."""
    reply = FACT_TOKEN_RE.sub(
        lambda m: source.facts[m.group(1)].raw if m.group(1) in source.facts else "",
        normalize_refs(_s(data.get("reply"))),
    )
    return source.pii.restore(reply).strip()


def _slide_key(s: Slide) -> tuple[object, ...]:
    """Содержание слайда для сравнения: вид, текст и пункты."""
    return (
        s.kind,
        _joined(s.title),
        _joined(s.subtitle),
        tuple(tuple(_joined(p) for p in i.parts()) for i in s.items),
    )


def _numbers(nums: list[int]) -> str:
    """«слайд 3», «слайды 3 и 5», «слайды 2, 4 и 6»."""
    words = [str(n) for n in nums]
    if len(words) == 1:
        return f"слайд {words[0]}"
    return f"слайды {', '.join(words[:-1])} и {words[-1]}"


def describe_changes(deck: Deck, title: str, slides: list[Slide]) -> str:
    """Ответ пользователю по разнице слайдов, если модель его не написала.

    GigaChat иногда оставляет поле reply пустым, и пользователь получал
    одно «Готово.» без объяснения, что поменялось.
    """
    old = {s.id: s for s in deck.slides if s.kind in CONTENT_KINDS}
    # Номера — как видит пользователь: перед содержательными слайдами служебные.
    lead = next(
        (i for i, s in enumerate(deck.slides) if s.kind in CONTENT_KINDS),
        len(deck.slides),
    )
    changed: list[int] = []
    added: list[str] = []
    for n, s in enumerate(slides, lead + 1):
        prev = old.pop(s.id, None)
        if prev is None:
            added.append(f"«{_joined(s.title).strip() or 'без заголовка'}» ({n})")
        elif _slide_key(prev) != _slide_key(s):
            changed.append(n)
    parts: list[str] = []
    if changed:
        parts.append(f"изменил {_numbers(changed)}")
    if added:
        word = "слайд" if len(added) == 1 else "слайды"
        parts.append(f"добавил {word} {', '.join(added)}")
    if old:
        parts.append(f"убрал слайдов: {len(old)}")
    if title != deck.title:
        parts.append(f"переименовал презентацию в «{title}»")
    if not parts:
        return "Изменений не потребовалось: слайды остались прежними."
    text = "; ".join(parts)
    return f"Готово: {text}."
