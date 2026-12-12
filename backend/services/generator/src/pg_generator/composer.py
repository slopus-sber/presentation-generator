"""Составление и правка слайдов через LLM с проверкой ответа.

Режим «по документу» (grounded): числа только ссылками {F-n} на факты,
извлечённые кодом из источника.
Режим «по теме» (topic): источника нет, содержание пишет модель;
её цифры остаются обычным текстом.
"""

import json
import re
from collections.abc import Callable
from dataclasses import dataclass
from importlib import resources
from typing import Any

from pg_core.models import Deck, DeckMode, Fact, Item, Segment, Slide, SlideKind
from pg_core.numbers import DIGIT_RE, NUMBER_RE, parse_value, unit_key

from .facts import FACT_TOKEN_RE
from .llm import LLMProvider
from .privacy import PiiMap, anonymize


@dataclass(frozen=True)
class KindSpec:
    """Сколько пунктов на слайде и что лежит в items[].value.

    value: "none" — пусто, "number" — число (в «по документу» — ссылка на факт),
    "required" — непустое, "label" — по желанию, "focus" — число у первого
    пункта, пусто у остальных. numbers_in_text — можно ли ссылаться на факты
    в подписи (года на оси диаграммы).
    """

    min_items: int
    max_items: int
    value: str
    numbers_in_text: bool = False


# Брендбук: не больше 5 пунктов на слайде.
SPECS: dict[str, KindSpec] = {
    "bullets": KindSpec(1, 5, "none"),
    "kpi": KindSpec(2, 4, "number"),
    "chart": KindSpec(2, 8, "number", numbers_in_text=True),
    "progress": KindSpec(2, 5, "number"),
    "compare": KindSpec(2, 2, "number", numbers_in_text=True),
    "timeline": KindSpec(3, 5, "required"),
    "process": KindSpec(3, 4, "label"),
    "cards": KindSpec(3, 5, "label"),
    "focus": KindSpec(2, 5, "focus"),
    "columns": KindSpec(2, 3, "label"),
    "section": KindSpec(0, 0, "none"),
    "statement": KindSpec(0, 0, "none"),
}
CONTENT_KINDS = list(SPECS)
PII_RE = re.compile(r"\[[A-ZА-ЯЁ]+_\d+\]")
# Обозначения, где цифры приклеены к буквам: «3D», «5G», «10а», «COVID-19».
# Это не величины, и фактами они не размечаются; на слайде допустимы,
# если такие же есть в источнике или в документе.
# Слова через дефис ищем простой регуляркой, а «есть цифра и буква» проверяем
# отдельно: опережающие проверки в одной регулярке перебирали с возвратом.
WORD_RE = re.compile(r"\w+(?:-\w+)*")
LETTER_RE = re.compile(r"[^\W\d_]")


def is_glued(word: str) -> bool:
    """Слово с цифрами и буквами вместе: «3D», «COVID-19»."""
    return bool(DIGIT_RE.search(word) and LETTER_RE.search(word))


def glued_words(text: str) -> list[str]:
    """Все обозначения с приклеенными цифрами в тексте."""
    return [w for w in WORD_RE.findall(text) if is_glued(w)]


def glued_key(token: str) -> str:
    """Ключ обозначения без хвоста-слова.

    «3D-принтеры» и «3D-принтеров» → «3d», «COVID-19» → «covid-19».
    """
    parts = token.split("-")
    last = max(i for i, p in enumerate(parts) if DIGIT_RE.search(p))
    return "-".join(parts[: last + 1]).lower()


def _schema(*, with_reply: bool) -> dict[str, Any]:
    """JSON-схема ответа LLM; для правки в ответе есть поле reply."""
    slide = {
        "type": "object",
        "additionalProperties": False,
        "required": ["id", "kind", "title", "subtitle", "items", "notes"],
        "properties": {
            "id": {"type": "string"},
            "kind": {"type": "string", "enum": CONTENT_KINDS},
            "title": {"type": "string"},
            "subtitle": {"type": "string"},
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["value", "text"],
                    "properties": {
                        "value": {"type": "string"},
                        "text": {"type": "string"},
                    },
                },
            },
            "notes": {"type": "string"},
        },
    }
    props: dict[str, Any] = {
        "title": {"type": "string"},
        "slides": {"type": "array", "items": slide},
    }
    required = ["title", "slides"]
    if with_reply:
        props = {"reply": {"type": "string"}, **props}
        required = ["reply", *required]
    return {
        "type": "object",
        "additionalProperties": False,
        "required": required,
        "properties": props,
    }


_PROMPTS = resources.files(__package__) / "prompts"


def _prompt(name: str) -> str:
    """Текст промпта из prompts/<name>.txt без завершающего перевода строки."""
    text = (_PROMPTS / f"{name}.txt").read_text(encoding="utf-8")
    return text.replace("\r\n", "\n").removesuffix("\n")


KINDS_RULES = _prompt("kinds_rules")
GROUNDED_RULES = _prompt("grounded_rules")
TOPIC_RULES = _prompt("topic_rules")

_MINISTRY = "Министерства образования Свердловской области"
_EDIT_INTRO = (
    "Ты редактируешь готовую презентацию по просьбе пользователя. "
    "Меняй только то, о чём просят, остальное верни без изменений."
)

SYSTEM_GENERATE = {
    "grounded": (
        f"Ты готовишь презентацию для {_MINISTRY} по материалам доклада."
        f"\n\n{GROUNDED_RULES}\n\n{KINDS_RULES}"
    ),
    "topic": (
        f"Ты готовишь презентацию для {_MINISTRY} по заданной теме."
        f"\n\n{TOPIC_RULES}\n\n{KINDS_RULES}"
    ),
}

SYSTEM_EDIT = {
    "grounded": (
        f"{_EDIT_INTRO}\n\n{GROUNDED_RULES}\n\n{KINDS_RULES}\n\n"
        + _prompt("edit_grounded_reply")
    ),
    "topic": (
        f"{_EDIT_INTRO}\n\n{TOPIC_RULES}\n\n{KINDS_RULES}\n\n"
        + _prompt("edit_topic_reply")
    ),
}


# Ограничения на число пунктов: kpi с одной цифрой превращается в обычный список.
_KPI_MIN = 2
_KPI_MAX = 4
# Брендбук: не больше 5 пунктов на слайде.
_BULLETS_MAX = 5
# Число без единицы короче этого (например, «15») слишком часто встречается
# в другом смысле: ссылку подставляем, только если рядом те же слова, что в
# предложении источника («стобалльников 214»), иначе просим модель исправить.
_AUTOFIX_MIN_DIGITS = 4
_STEM = 5
_WORD_RE = re.compile(r"[а-яёa-z]{4,}")


def _stems(text: str) -> set[str]:
    return {w[:_STEM] for w in _WORD_RE.findall(text.lower())}


_DASH = Segment(text=" — ")
# Название презентации длиннее не сохраняется (так же режет редактор).
MAX_TITLE = 200


@dataclass(frozen=True)
class Source:
    """Материал, на который опирается LLM: текст источника, факты и карта ПДн."""

    text: str
    facts: dict[str, Fact]
    pii: PiiMap


class Checker:
    """Разбор строк из ответа LLM в сегменты с проверкой цифр и меток ПДн."""

    def __init__(
        self,
        facts: dict[str, Fact],
        pii: PiiMap,
        mode: DeckMode,
        allowed_numbers: set[str] | None = None,
        source: str = "",
    ) -> None:
        """Готовит проверку.

        allowed_numbers — цифры, вписанные пользователем; source — текст
        источника, из него берутся допустимые обозначения вроде «3D».
        """
        self.facts = facts
        self.pii = pii
        self.mode = mode
        self.allowed = allowed_numbers or set()
        self.glued = {glued_key(w) for w in glued_words(source)}
        self.glued |= self.allowed
        self.errors: list[str] = []
        self._by_raw: dict[str, list[str]] = {}
        for f in facts.values():
            self._by_raw.setdefault(norm(f.raw), []).append(f.id)

    def _dedupe(self, text: str) -> str:
        """Убирает число, которое модель написала рядом со ссылкой на него же.

        «в 9 {F-26}» и «{F-26} {F-26}» дали бы на слайде «в 9 9».
        """

        def keep_ref(m: re.Match[str]) -> str:
            fid = m.group("fid")
            fact = self.facts.get(fid)
            if fact is not None and norm(m.group("num")) == norm(fact.raw):
                return f"{{{fid}}}"
            return m.group()

        number = NUMBER_RE.pattern
        before = rf"(?P<num>{number})[\s\u00a0]*\{{(?P<fid>F-\d+)\}}"
        after = rf"\{{(?P<fid>F-\d+)\}}[\s\u00a0]*(?P<num>{number})"
        text = re.sub(before, keep_ref, text)
        text = re.sub(after, keep_ref, text)
        return re.sub(r"\{(F-\d+)\}(?:[\s\u00a0]*\{\1\})+", r"{\1}", text)

    def _autofix(self, text: str) -> str:
        """Число, написанное моделью вручную, заменяем ссылкой на однозначный факт."""
        text = self._dedupe(text)
        words = _stems(FACT_TOKEN_RE.sub(" ", text))

        def repl(m: re.Match[str]) -> str:
            raw = norm(m.group())
            ids = self._by_raw.get(raw)
            if not ids or len({self.facts[i].raw for i in ids}) != 1:
                return m.group()
            if raw.isdigit() and len(raw) < _AUTOFIX_MIN_DIGITS:
                ids = [i for i in ids if words & _stems(self.facts[i].context)]
            if ids:
                return f"{{{ids[0]}}}"
            return m.group()

        parts = FACT_TOKEN_RE.split(text)
        # Чётные части — текст вне ссылок.
        for i in range(0, len(parts), 2):
            parts[i] = NUMBER_RE.sub(repl, parts[i])
        return "".join(p if i % 2 == 0 else f"{{{p}}}" for i, p in enumerate(parts))

    def _split_facts(self, text: str, where: str) -> tuple[list[Segment], bool]:
        """Делит строку на текст и ссылки {F-n}.

        False во втором значении: есть ссылка на несуществующий факт.
        """
        segs: list[Segment] = []
        pos = 0
        ok = True
        for m in FACT_TOKEN_RE.finditer(text):
            if text[pos : m.start()]:
                segs.append(Segment(text=text[pos : m.start()]))
            fid = m.group(1)
            if fid in self.facts:
                segs.append(Segment(text=self.facts[fid].raw, fact=fid))
            else:
                self.errors.append(f"{where}: ссылка {{{fid}}} не существует")
                ok = False
            pos = m.end()
        if text[pos:]:
            segs.append(Segment(text=text[pos:]))
        return segs, ok

    def _check_numbers(self, plain: str, where: str) -> bool:
        """В режиме «по документу» цифры допустимы только ссылками на факты."""
        ok = True
        plain = WORD_RE.sub(self._drop_known_glued, plain)
        for m in NUMBER_RE.finditer(plain):
            if norm(m.group()) not in self.allowed:
                self.errors.append(
                    f"{where}: число «{m.group()}» без ссылки на факт "
                    "или его нет в источнике"
                )
                ok = False
        if DIGIT_RE.search(NUMBER_RE.sub("", plain)):
            self.errors.append(f"{where}: цифры без ссылки на факт")
            ok = False
        return ok

    def _drop_known_glued(self, m: re.Match[str]) -> str:
        """Известное обозначение («3D» из источника) не проверяется как число."""
        word = m.group()
        return " " if is_glued(word) and glued_key(word) in self.glued else word

    def _check_labels(self, text: str, where: str) -> bool:
        """Метки ПДн должны существовать; на слайд выносятся только ФИО."""
        ok = True
        for label in PII_RE.findall(text):
            if label not in self.pii.by_label:
                self.errors.append(f"{where}: метка {label} не существует")
                ok = False
            elif not label.startswith("[ФИО_"):
                self.errors.append(f"{where}: контакты ({label}) на слайд не выносятся")
                ok = False
        return ok

    def segments(self, text: str, where: str) -> list[Segment] | None:
        """Сегменты строки.

        None означает ошибку: неизвестный факт, чужое число или метка ПДн.
        """
        segs, ok = self._split_facts(self._autofix(text.strip()), where)
        for s in segs:
            if s.fact is not None:
                continue
            if self.mode == "grounded":
                ok = self._check_numbers(PII_RE.sub("", s.text), where) and ok
            ok = self._check_labels(s.text, where) and ok
            s.text = self.pii.restore(s.text)
        return segs if ok else None


def norm(raw: str) -> str:
    """Число без пробелов (в том числе неразрывных) в нижнем регистре."""
    return re.sub(r"[\s\u00a0\u202f]", "", raw).lower()


def _joined(segs: list[Segment]) -> str:
    """Текст сегментов одной строкой."""
    return "".join(s.text for s in segs)


def _s(v: object) -> str:
    """Строка из поля ответа модели: провайдер может вернуть null или число."""
    if isinstance(v, str):
        return v
    return "" if v is None else str(v)


def _merge(item: Item) -> Item:
    """Пункт для текстового слайда: значение переносится в начало текста."""
    if not _joined(item.value).strip():
        return Item(id=item.id, text=item.text)
    if not _joined(item.text).strip():
        return Item(id=item.id, text=item.value)
    return Item(id=item.id, text=[*item.value, _DASH, *item.text])


def _as_item(it: object) -> dict[str, Any]:
    """Пункт из ответа LLM; модель иногда присылает строку вместо объекта."""
    if isinstance(it, dict):
        return it
    return {"text": _s(it), "value": ""}


def _number_ok(kind: str, spec: KindSpec, item: Item, where: str, ch: Checker) -> bool:
    """Пункт с цифрой: ссылка на факт в value и подпись без чисел."""
    if not spec.numbers_in_text and any(s.fact for s in item.text):
        ch.errors.append(
            f"{where}: в подписи к цифре не должно быть чисел — число уже в value"
        )
        return False
    if ch.mode == "grounded" and not any(s.fact for s in item.value):
        ch.errors.append(f"{where}: в value нужна ровно одна ссылка вида {{F-n}}")
        return False
    if (
        kind in {"chart", "progress"}
        and parse_value(_joined(item.value).strip()) is None
    ):
        ch.errors.append(f"{where}: для диаграммы нужно число, а не дата")
        return False
    return True


def _item(
    kind: str, k: int, it: dict[str, Any], where: str, ch: Checker
) -> Item | None:
    """Пункт слайда по правилам вида; None — пункт с ошибкой (она в ch.errors)."""
    spec = SPECS[kind]
    text = ch.segments(_s(it.get("text")), f"{where}, пункт {k}")
    value = ch.segments(_s(it.get("value")), f"{where}, значение {k}")
    if text is None or value is None:
        return None
    item = Item(value=value, text=text)
    rule = spec.value
    if rule == "focus":
        rule = "number" if k == 1 else "none"
    if rule == "none":
        item = _merge(item)
        return item if _joined(item.text).strip() else None
    if rule == "label":
        return item if _joined(text).strip() or _joined(value).strip() else None
    if not _joined(value).strip():
        ch.errors.append(f"{where}, пункт {k}: нужно значение в value")
        return None
    if rule == "number" and not _number_ok(kind, spec, item, f"{where}, цифра {k}", ch):
        return None
    return item


def _items(
    raw: dict[str, Any], kind: SlideKind, where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Пункты слайда и итоговый вид.

    Если данных на визуальный вид не хватило, то, что есть, показывается
    обычным списком.
    """
    spec = SPECS[kind]
    if not spec.max_items:
        return kind, []
    raw_items = raw.get("items") or []
    items = [
        item
        for k, it in enumerate(raw_items if isinstance(raw_items, list) else [], 1)
        if (item := _item(kind, k, _as_item(it), where, ch)) is not None
    ][: spec.max_items]
    if len(items) < spec.min_items or (
        kind == "focus" and not _joined(items[0].value).strip()
    ):
        return "bullets", [_merge(i) for i in items][: SPECS["bullets"].max_items]
    if kind == "chart" and len({unit_key(_joined(i.value)) for i in items}) > 1:
        # «1,4 млрд» и «900 млн» на одной оси дали бы столбцы 1,4 и 900.
        ch.errors.append(
            f"{where}: в диаграмме разные единицы измерения — "
            "нужна одна единица у всех столбцов"
        )
        return "bullets", [_merge(i) for i in items][: SPECS["bullets"].max_items]
    return kind, items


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
    title = ch.segments(_s(raw.get("title")), f"{where}, заголовок") or [
        Segment(text="")
    ]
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
    return slide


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
    title = _joined(title_segs).strip()[:MAX_TITLE] or fallback_title
    slides: list[Slide] = []
    raw_slides = data.get("slides") or []
    for n, raw in enumerate(raw_slides if isinstance(raw_slides, list) else [], 1):
        if isinstance(raw, dict):
            slides.append(_slide_from(raw, n, ch, keep_ids, old or {}))
        else:
            # Слайд не по схеме: пропускаем, при повторе модель увидит ошибку.
            ch.errors.append(f"слайд {n}: ожидался объект слайда, а не текст")
    return title, slides


async def _ask[T](
    llm: LLMProvider,
    messages: list[dict[str, str]],
    schema: dict[str, Any],
    build: Callable[[dict[str, Any]], tuple[T, Checker]],
) -> tuple[dict[str, Any], T, list[str]]:
    """Вызов, проверка и один повтор с перечнем ошибок.

    Если повтор не помог, проблемные пункты убираются с предупреждением.
    """
    data = await llm.complete_json(messages, schema, "presentation")
    result, ch = build(data)
    if ch.errors:
        fix = (
            "В ответе есть нарушения правил:\n- "
            + "\n- ".join(ch.errors[:30])
            + "\nИсправь их и верни ответ целиком в том же формате."
        )
        messages = [
            *messages,
            {"role": "assistant", "content": json.dumps(data, ensure_ascii=False)},
            {"role": "user", "content": fix},
        ]
        data = await llm.complete_json(messages, schema, "presentation")
        result, ch = build(data)
    return data, result, [f"Не вошло в слайды: {e}" for e in ch.errors]


async def generate(
    llm: LLMProvider,
    mode: DeckMode,
    request: str,
    n_slides: int,
    source: Source,
) -> tuple[str, list[Slide], list[str]]:
    """Название, содержательные слайды и предупреждения для новой презентации.

    Пустое название — модель вернула его с ошибкой; запасное выбирает вызывающий.
    """
    count = f"Нужно содержательных слайдов: {n_slides} (без титульного и финального)."
    if mode == "grounded":
        task = request.strip() or "подготовить презентацию по докладу"
        user = (
            f"Задача пользователя: {task}\n{count}\n\n"
            f"Источник (обезличен, числа размечены):\n{source.text}"
        )
    else:
        user = f"Тема и пожелания пользователя: {request.strip()}\n{count}"
    messages = [
        {"role": "system", "content": SYSTEM_GENERATE[mode]},
        {"role": "user", "content": user},
    ]

    def build(data: dict[str, Any]) -> tuple[tuple[str, list[Slide]], Checker]:
        ch = Checker(source.facts, source.pii, mode, source=source.text)
        return _slides_from(data, ch, set(), ""), ch

    _, (title, slides), warnings = await _ask(
        llm, messages, _schema(with_reply=False), build
    )
    if not slides:
        msg = (
            "Нейросеть не составила ни одного слайда. "
            "Попробуйте ещё раз или опишите задание подробнее"
        )
        raise ValueError(msg)
    # Объём задаёт пользователь: лишнее убираем, последний слайд с выводами сохраняем.
    if len(slides) > n_slides:
        slides = [*slides[: n_slides - 1], slides[-1]]
    return title, slides, warnings


def _segments_to_llm(segs: list[Segment], pii: PiiMap) -> str:
    """Сегменты для LLM: ссылки на факты и метки вместо ПДн.

    Текст обезличивается заново: пользователь мог вписать в редакторе новые ФИО
    и контакты, которых нет в карте.
    """
    return "".join(f"{{{s.fact}}}" if s.fact else anonymize(s.text, pii) for s in segs)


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
                "items": [
                    {
                        "value": _segments_to_llm(i.value, pii),
                        "text": _segments_to_llm(i.text, pii),
                    }
                    for i in s.items
                ],
                "notes": anonymize(s.notes, pii),
            }
            for n, s in enumerate(deck.slides, 1)
            if s.kind in CONTENT_KINDS
        ],
    }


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
            *(i.text for i in s.items),
            *(i.value for i in s.items),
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
    focus: int | None = None,
) -> tuple[str, list[Slide], str, list[str]]:
    """Название, слайды, ответ пользователю и предупреждения после правки."""
    mode = deck.mode
    current = deck_to_llm(deck, pii=source.pii)
    where = (
        f"Пользователь сейчас смотрит на слайд {focus}: "
        "«этот слайд» в просьбе означает его.\n"
        if focus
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
    if mode == "grounded" and source.text:
        user = f"Источник (обезличен, числа размечены):\n{source.text}\n\n{user}"
    messages = [
        {"role": "system", "content": SYSTEM_EDIT[mode]},
        {"role": "user", "content": user},
    ]
    keep = {s.id for s in deck.slides}
    old = {s.id: s for s in deck.slides}
    allowed = manual_numbers(deck)

    def build(data: dict[str, Any]) -> tuple[tuple[str, list[Slide]], Checker]:
        ch = Checker(source.facts, source.pii, mode, allowed, source=source.text)
        return _slides_from(data, ch, set(keep), deck.title, old), ch

    data, (title, slides), warnings = await _ask(
        llm, messages, _schema(with_reply=True), build
    )
    if not slides and any(s.kind in CONTENT_KINDS for s in deck.slides):
        msg = (
            "Нейросеть вернула пустую презентацию. "
            "Попробуйте сформулировать просьбу иначе"
        )
        raise ValueError(msg)
    # В ответе чата ссылки на факты показываем числами источника, неизвестные убираем.
    reply = FACT_TOKEN_RE.sub(
        lambda m: source.facts[m.group(1)].raw if m.group(1) in source.facts else "",
        _s(data.get("reply")),
    )
    reply = source.pii.restore(reply).strip() or "Готово."
    return title, slides, reply, warnings
