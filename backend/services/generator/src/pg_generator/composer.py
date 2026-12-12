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
from dataclasses import dataclass
from importlib import resources
from typing import Any, cast

from pg_core.models import (
    Deck,
    DeckMode,
    DraftDeck,
    Fact,
    Item,
    Segment,
    Slide,
    SlideKind,
)
from pg_core.numbers import DIGIT_RE, NUMBER_RE, parse_value, split_value, unit_key

from . import partial_json
from .facts import FACT_TOKEN_RE, normalize_refs, strip_marks
from .llm import DEFAULT_MAX_TOKENS, LLMProvider, OutputLimitError, TextSink
from .privacy import PiiMap, anonymize

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class KindSpec:
    """Сколько пунктов на слайде и что лежит в items[].value.

    value: "none" — пусто, "number" — число (в «по документу» — ссылка на факт),
    "required" — непустое, "label" — по желанию, "focus" — число у первого
    пункта, пусто у остальных. text_chars — сколько символов в подписи
    пункта ещё помещается на слайд (в промпте предел строже, с запасом).
    """

    min_items: int
    max_items: int
    value: str
    text_chars: int = 0


# Брендбук: не больше 5 пунктов на слайде.
# Подписи короткие: слайд сопровождает речь докладчика, а не пересказывает её,
# подробности уходят в заметки.
SPECS: dict[str, KindSpec] = {
    "bullets": KindSpec(1, 5, "none", 90),
    "kpi": KindSpec(2, 4, "number", 60),
    "chart": KindSpec(2, 8, "number", 40),
    "pie": KindSpec(2, 6, "number", 40),
    "progress": KindSpec(2, 5, "number", 50),
    "compare": KindSpec(2, 2, "number", 50),
    "timeline": KindSpec(3, 5, "required", 60),
    "process": KindSpec(3, 4, "label", 70),
    "cards": KindSpec(3, 5, "label", 80),
    "focus": KindSpec(2, 5, "focus", 80),
    "columns": KindSpec(2, 3, "label", 180),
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
    else:
        # Чего из просьбы пользователя нет в источнике: без этого поля модель
        # молча пропускала тему, и пользователь не понимал, почему её нет.
        props["missing"] = {"type": "string"}
        required = [*required, "missing"]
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
# Сколько символов списка недостающих тем показать пользователю.
_MISSING_CHARS = 200
# Предел длины ответа: модель рассуждает перед ответом (сверяет каждый пункт
# с правилами), и рассуждение растёт с числом слайдов и сильно колеблется:
# на одном докладе в 10 слайдов — от 13 до более чем 20 тыс. токенов.
# С постоянным пределом 12 тыс. падали доклады на 10 и 12 слайдов; верхняя
# граница не даёт зациклившейся модели писать бесконечно.
_TOKENS_BASE = 10000
_TOKENS_PER_SLIDE = 2000
_TOKENS_MAX = 36000
# Название презентации длиннее не сохраняется (так же режет редактор).
MAX_TITLE = 200


_UNIT_AFTER_REF_RE = re.compile(
    r"\{(?P<fid>F-\d+)\}[\s\u00a0]*"
    r"(?P<unit>%|процент\w*|млн\.?|млрд\.?|тыс\.?|тысяч\w*|миллион\w*|миллиард\w*)"
    r"(?!\w)"
)
_WORD_CASE_RE = re.compile(r"[А-ЯЁA-Z]{2,}(?![а-яёa-z])|[А-ЯЁA-Zа-яёa-z][а-яёa-z]*")
# Конец предложения перед словом: после него заглавная буква ничего не значит.
_SENTENCE_END = ".!?…\n"
_ABBR_MIN = 2
# Прописное слово такой длины — не аббревиатура, а текст, набранный капсом.
_CAPS_WORD = 6


class CaseFixer:
    """Написание слов как в источнике.

    GigaChat часто пишет всё со строчной: «егэ», «рособрнадзора»,
    «нацпроект «педагоги и наставники»». Слово из ответа, которое в
    источнике встречается только с заглавной (не в начале предложения) или
    только прописными, получает написание источника.
    """

    def __init__(self, source: str) -> None:
        """Словарь написаний по тексту источника."""
        lower: set[str] = set()
        cased: dict[str, str] = {}
        quoted: dict[str, str] = {}
        for m in _WORD_CASE_RE.finditer(source):
            word = m.group()
            key = word.lower()
            if word == key:
                lower.add(key)
                continue
            before = source[: m.start()].rstrip(" \u00a0")
            prev = before[-1:] or "\n"
            mid_sentence = prev not in _SENTENCE_END and not prev.isdigit()
            if word.isupper() and (
                len(word) >= _CAPS_WORD or _caps_run(source, m.start(), m.end())
            ):
                # Заголовок или слоган капсом («ДЕТСКИЙ САД — ПРЕДПРИЯТИЕ»):
                # это не аббревиатуры.
                continue
            if prev == "«":
                quoted.setdefault(key, word)
            elif (len(word) >= _ABBR_MIN and word.isupper()) or (
                mid_sentence and prev != ")"
            ):
                cased.setdefault(key, word)
        self.cased = {k: v for k, v in cased.items() if k not in lower}
        self.quoted = quoted

    def fix(self, text: str) -> str:
        """Текст, где слова со строчной получили написание источника."""

        def repl(m: re.Match[str]) -> str:
            word = m.group()
            if word != word.lower():
                return word
            if text[: m.start()].endswith("«") and word in self.quoted:
                return self.quoted[word]
            return self.cased.get(word, word)

        return _WORD_CASE_RE.sub(repl, text)


def _caps_run(source: str, start: int, end: int) -> bool:
    """Соседнее слово набрано прописными и длинное — это текст капсом.

    Аббревиатуры короче (ЕГЭ, СПО, МАДОУ), а «ДЕТСКИЙ САД — ПРЕДПРИЯТИЕ»
    в заголовке или слогане — обычные слова.
    """
    before = re.findall(r"[А-ЯЁа-яё]+", source[max(0, start - 30) : start])
    after = re.findall(r"[А-ЯЁа-яё]+", source[end : end + 30])
    near = before[-1:] + after[:1]
    return any(w.isupper() and len(w) >= _CAPS_WORD for w in near)


def _cap(segs: list[Segment]) -> list[Segment]:
    """Строка с заглавной буквы: модель забывает правило «пункт с заглавной»."""
    if segs and segs[0].fact is None and segs[0].text[:1].islower():
        first = segs[0]
        segs[0] = Segment(text=first.text[:1].upper() + first.text[1:])
    return segs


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
        # Обозначения вроде «3D» берём из текста доклада без меток «⟦F-n⟧»:
        # иначе «F-13» считалось бы допустимым обозначением и попадало на слайд.
        self.glued = {glued_key(w) for w in glued_words(strip_marks(source))}
        self.glued |= self.allowed
        self.errors: list[str] = []
        # Замечания без потери содержания (слишком длинный текст): по ним
        # модель переделывает слайд, но пункт остаётся, даже если не исправит.
        self.soft: list[str] = []
        # Номера слайдов с ошибками; 0 — название презентации.
        self.bad: set[int] = set()
        self._by_raw: dict[str, list[str]] = {}
        for f in facts.values():
            self._by_raw.setdefault(canon(f.raw), []).append(f.id)
        self.case = CaseFixer(source)

    def _dedupe(self, text: str) -> str:
        """Убирает число, которое модель написала рядом со ссылкой на него же.

        «в 9 {F-26}» и «{F-26} {F-26}» дали бы на слайде «в 9 9».
        """

        def keep_ref(m: re.Match[str]) -> str:
            fid = m.group("fid")
            fact = self.facts.get(fid)
            if fact is not None and canon(m.group("num")) == canon(fact.raw):
                return f"{{{fid}}}"
            return m.group()

        def drop_unit(m: re.Match[str]) -> str:
            # «{F-3} тыс.» при факте «250 тыс.» дало бы «250 тыс. тыс.».
            fact = self.facts.get(m.group("fid"))
            unit = unit_key(f"1 {m.group('unit')}")
            if fact is not None and unit and unit_key(fact.raw) == unit:
                return f"{{{m.group('fid')}}}"
            return m.group()

        number = NUMBER_RE.pattern
        before = rf"(?P<num>{number})[\s\u00a0]*\{{(?P<fid>F-\d+)\}}"
        after = rf"\{{(?P<fid>F-\d+)\}}[\s\u00a0]*(?P<num>{number})"
        text = re.sub(before, keep_ref, text)
        text = re.sub(after, keep_ref, text)
        text = _UNIT_AFTER_REF_RE.sub(drop_unit, text)
        return re.sub(r"\{(F-\d+)\}(?:[\s\u00a0]*\{\1\})+", r"{\1}", text)

    def _autofix(self, text: str) -> str:
        """Число, написанное моделью вручную, заменяем ссылкой на однозначный факт."""
        text = self._dedupe(text)
        words = _stems(FACT_TOKEN_RE.sub(" ", text))

        def repl(m: re.Match[str]) -> str:
            raw = norm(m.group())
            ids = self._by_raw.get(canon(m.group()))
            if not ids:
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
        text = normalize_refs(text.strip())
        segs, ok = self._split_facts(self._autofix(text), where)
        for s in segs:
            if s.fact is not None:
                continue
            if self.mode == "grounded":
                ok = self._check_numbers(PII_RE.sub("", s.text), where) and ok
            ok = self._check_labels(s.text, where) and ok
            s.text = self.pii.restore(self.case.fix(s.text))
        return segs if ok else None


def norm(raw: str) -> str:
    """Число без пробелов (в том числе неразрывных) в нижнем регистре."""
    return re.sub(r"[\s\u00a0\u202f]", "", raw).lower()


_DATE_RE = re.compile(r"\d{1,2}\.\d{1,2}\.\d{2,4}")


def canon(raw: str) -> str:
    """Число и единица в одной записи: «57 процентов» и «57 %» совпадают.

    Модель пишет единицы словами («88 миллиардов»), в источнике — сокращения.
    """
    parts = split_value(raw)
    if parts is None or _DATE_RE.fullmatch(raw.strip()):
        return norm(raw)
    return norm(parts[0]).replace(".", ",") + unit_key(raw)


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


def _number_ok(kind: str, item: Item, where: str, ch: Checker) -> bool:
    """Пункт с цифрой: ссылка на факт в value и подпись без чисел."""
    value_facts = {s.fact for s in item.value if s.fact}
    if any(s.fact in value_facts for s in item.text):
        ch.errors.append(
            f"{where}: в подписи повторено число из value — оставь его только в value"
        )
        return False
    if ch.mode == "grounded" and not any(s.fact for s in item.value):
        ch.errors.append(f"{where}: в value нужна ровно одна ссылка вида {{F-n}}")
        return False
    if (
        kind in {"chart", "pie", "progress"}
        and parse_value(_joined(item.value).strip()) is None
    ):
        ch.errors.append(f"{where}: для диаграммы нужно число, а не дата")
        return False
    return True


def _date_ok(item: Item, where: str, ch: Checker) -> bool:
    """На шкале времени в value — дата, год или период, а не сумма или доля."""
    for seg in item.value:
        fact = ch.facts.get(seg.fact or "")
        if fact is not None and unit_key(fact.raw):
            ch.errors.append(
                f"{where}: «{fact.raw}» — не дата; в value шкалы времени нужен "
                "год, дата или период, а количество — в подпись"
            )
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
        item.text = _cap(item.text)
        return item if _joined(item.text).strip() else None
    if rule == "label":
        item.value = _cap(item.value)
        if kind == "columns" or not _joined(value).strip():
            item.text = _cap(item.text)
        return item if _joined(text).strip() or _joined(value).strip() else None
    return item if _value_ok(kind, rule, item, f"{where}, пункт {k}", ch) else None


def _value_ok(kind: str, rule: str, item: Item, where: str, ch: Checker) -> bool:
    """Обязательное значение пункта есть и подходит виду слайда."""
    if not _joined(item.value).strip():
        ch.errors.append(f"{where}: нужно значение в value")
        return False
    if rule == "number":
        return _number_ok(kind, item, where, ch)
    if kind == "timeline":
        return _date_ok(item, where, ch)
    return True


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
    for k, item in enumerate(items, 1):
        size = len(_joined(item.text).strip())
        if spec.text_chars and size > spec.text_chars:
            ch.soft.append(
                f"{where}, пункт {k}: {size} символов — на слайде не поместится, "
                f"сократи до {spec.text_chars * 3 // 4} символов, сохранив цифры"
            )
    if len(items) < spec.min_items or (
        kind == "focus" and not _joined(items[0].value).strip()
    ):
        return "bullets", [_merge(i) for i in items][: SPECS["bullets"].max_items]
    units = {unit_key(_joined(i.value)) for i in items}
    if kind in {"chart", "pie"} and len(units) > 1:
        # «1,4 млрд» и «900 млн» на одной оси дали бы столбцы 1,4 и 900.
        ch.errors.append(
            f"{where}: в диаграмме разные единицы измерения — "
            "нужна одна единица у всех столбцов"
        )
        return "bullets", [_merge(i) for i in items][: SPECS["bullets"].max_items]
    if kind == "chart" and _spread(items) > _CHART_MAX_SPREAD:
        # Столбец в сотни раз ниже соседнего превращается в полоску без подписи.
        ch.errors.append(
            f"{where}: в диаграмме величины разного порядка — маленьких столбцов "
            "не будет видно; оставь сопоставимые величины или выбери другой вид"
        )
        return "bullets", [_merge(i) for i in items][: SPECS["bullets"].max_items]
    if kind == "pie" and (problem := _pie_problem(items)):
        ch.errors.append(f"{where}: {problem}")
        return "bullets", [_merge(i) for i in items][: SPECS["bullets"].max_items]
    return kind, items


# Сумма долей круговой диаграммы в процентах: источник округляет доли,
# поэтому 99 % или 101 % — нормально, а 60 % значит, что частей не хватает.
_PIE_PERCENT_MIN = 95
_PIE_PERCENT_MAX = 105


def _pie_problem(items: list[Item]) -> str:
    """Почему пункты не складываются в круг; пусто — складываются."""
    values = [parse_value(_joined(i.value).strip()) or 0.0 for i in items]
    if any(v <= 0 for v in values):
        return "в круговой диаграмме нужны положительные части целого"
    if unit_key(_joined(items[0].value)) != "%":
        return ""
    total = sum(values)
    if not _PIE_PERCENT_MIN <= total <= _PIE_PERCENT_MAX:
        return (
            f"доли круговой диаграммы в сумме дают {total:g} %, а не 100 % — "
            "возьми все части одного целого или выбери другой вид"
        )
    return ""


# Во сколько раз самый высокий столбец диаграммы может превышать самый низкий.
_CHART_MAX_SPREAD = 100


def _spread(items: list[Item]) -> float:
    """Отношение наибольшего значения к наименьшему среди положительных."""
    values = [
        v
        for i in items
        if (v := parse_value(_joined(i.value).strip())) is not None and v > 0
    ]
    return max(values) / min(values) if values else 1.0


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
    if ch.errors:
        ch.bad.add(0)
    title = _joined(title_segs).strip()[:MAX_TITLE] or fallback_title
    slides: list[Slide] = []
    shown: dict[str, int] = {}
    raw_slides = data.get("slides") or []
    for n, raw in enumerate(raw_slides if isinstance(raw_slides, list) else [], 1):
        errors = len(ch.errors) + len(ch.soft)
        if isinstance(raw, dict):
            slide = _slide_from(raw, n, ch, keep_ids, old or {})
            if SPECS[slide.kind].min_items and not slide.items:
                # После проверки фактов даже непустой ответ может потерять все
                # пункты. Номер для повтора относится к исходному массиву slides.
                ch.errors.append(
                    f"слайд {n}: остался только заголовок. Заполни items "
                    "содержательными пунктами по теме слайда"
                )
                if old and slide.id in old:
                    slides.append(old[slide.id])
            else:
                slides.append(slide)
                _check_repeats(slide, n, shown, ch)
        else:
            # Слайд не по схеме: пропускаем, при повторе модель увидит ошибку.
            ch.errors.append(f"слайд {n}: ожидался объект слайда, а не текст")
        if len(ch.errors) + len(ch.soft) > errors:
            ch.bad.add(n)
    return title, slides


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
_TAIL_TOKEN_RE = re.compile(r"(?:\{[^}]*|⟦[^⟧]*|\[[A-ZА-ЯЁF_\d-]*)$")


def _draft_text(value: object, source: Source) -> list[Segment]:
    """Текст черновика: цифры из источника вместо ссылок, ПДн вместо меток.

    Только для показа, без проверки: итоговые слайды проходит Checker.
    """
    text = normalize_refs(_TAIL_TOKEN_RE.sub("", _s(value)))

    def fact(m: re.Match[str]) -> str:
        found = source.facts.get(m.group(1))
        return found.raw if found else ""

    def person(m: re.Match[str]) -> str:
        # Как в Checker: на слайд выносятся только ФИО, контакты — никогда.
        label = m.group()
        return source.pii.restore(label) if label.startswith("[ФИО_") else ""

    text = PII_RE.sub(person, FACT_TOKEN_RE.sub(fact, text))
    # Одиночные суррогаты (\ud83d без пары) не сериализуются в JSON события.
    text = text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return [Segment(text=text)] if text else []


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
            Item(
                id=f"draft-{n}-{j}",
                text=_draft_text(it.get("text"), source),
                value=_draft_text(it.get("value"), source),
            )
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
        self.llm = llm
        self.source = source
        self.on_draft = on_draft
        self.first = True
        self.parsed_at = 0.0

    async def _sink(self, text: str) -> None:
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

    async def blocked(self, text: str) -> bool:
        return await self.llm.blocked(text)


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
    count = _count_rule(mode, n_slides, source)
    if mode == "grounded":
        task = request.strip() or "подготовить презентацию по докладу"
        user = (
            f"Задача пользователя: {task}\n{count}\n"
            "Тему просьбы раскрывай подробнее остального. "
            "Если пользователь просит то, чего в источнике нет, не придумывай, "
            "а перечисли эти темы в поле missing через запятую, каждую не длиннее "
            "пяти слов, с маленькой буквы; иначе missing — пустая строка.\n\n"
            f"Источник (обезличен, числа размечены):\n{source.text}"
        )
    else:
        user = (
            f"Тема и пожелания пользователя: {request.strip()}\n{count}\n"
            "Поле missing — пустая строка."
        )
    messages = [
        {"role": "system", "content": SYSTEM_GENERATE[mode]},
        {"role": "user", "content": user},
    ]

    def build(data: dict[str, Any]) -> tuple[tuple[str, list[Slide]], Checker]:
        ch = Checker(source.facts, source.pii, mode, source=source.text)
        return _slides_from(data, ch, set(), ""), ch

    limit = AUTO_MAX if n_slides is None else n_slides
    data, (title, slides), warnings = await _ask(
        llm, messages, _schema(with_reply=False), build, limit
    )
    missing = FACT_TOKEN_RE.sub("", _s(data.get("missing"))).strip(" .")
    if mode == "grounded" and request.strip() and missing:
        missing = source.pii.restore(missing)[:_MISSING_CHARS]
        missing = missing[:1].lower() + missing[1:]
        warnings = [
            f"В материалах нет сведений: {missing}. Эти темы в слайды не вошли.",
            *warnings,
        ]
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
        llm, messages, _schema(with_reply=True), build, len(old) + 1
    )
    if not slides and any(s.kind in CONTENT_KINDS for s in deck.slides):
        msg = "Не получилось выполнить просьбу. Попробуйте сформулировать просьбу иначе"
        raise ValueError(msg)
    # В ответе чата ссылки на факты показываем числами источника, неизвестные убираем.
    reply = FACT_TOKEN_RE.sub(
        lambda m: source.facts[m.group(1)].raw if m.group(1) in source.facts else "",
        normalize_refs(_s(data.get("reply"))),
    )
    reply = source.pii.restore(reply).strip() or describe_changes(deck, title, slides)
    return title, slides, reply, warnings


def _slide_key(s: Slide) -> tuple[object, ...]:
    """Содержание слайда для сравнения: вид, текст и пункты."""
    return (
        s.kind,
        _joined(s.title),
        _joined(s.subtitle),
        tuple((_joined(i.value), _joined(i.text)) for i in s.items),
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
