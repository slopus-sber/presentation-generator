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
    Target,
)
from pg_core.numbers import DIGIT_RE, NUMBER_RE, parse_value, split_value, unit_key
from pg_core.targets import Resolved, resolve

from . import partial_json
from .facts import FACT_TOKEN_RE, normalize_refs, strip_marks
from .llm import DEFAULT_MAX_TOKENS, LLMProvider, OutputLimitError, TextSink
from .privacy import SLIDE_LABELS, PiiMap, anonymize

log = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class KindSpec:
    """Сколько пунктов на слайде и что лежит в items[].value.

    value: "none" — пусто, "number" — число (в «по документу» — ссылка на факт),
    "required" — непустое, "label" — по желанию, "focus" — число у первого
    пункта, пусто у остальных, "mixed" — число или пусто (пункты с числом —
    цифры или столбцы, без числа — пояснения), "table" — первый столбец
    таблицы, а text — остальные ячейки через «|». text_chars — сколько
    символов в подписи пункта ещё помещается на слайд (в промпте предел
    строже, с запасом).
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
    "table": KindSpec(3, 8, "table"),
    "line": KindSpec(3, 12, "number", 20),
    "checklist": KindSpec(2, 5, "label", 80),
    "chevrons": KindSpec(2, 4, "label", 80),
    "blocks": KindSpec(2, 7, "mixed", 80),
    "insights": KindSpec(3, 9, "mixed", 70),
    "quote": KindSpec(1, 1, "label", 220),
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
    """Основы слов текста: начала слов для грубого сравнения по смыслу."""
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
            """Возвращает слову регистр из доклада."""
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


@dataclass(frozen=True, slots=True)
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
            """Число рядом с меткой совпадает с фактом — оставляет одну метку."""
            fid = m.group("fid")
            fact = self.facts.get(fid)
            if fact is not None and canon(m.group("num")) == canon(fact.raw):
                return f"{{{fid}}}"
            return m.group()

        def drop_unit(m: re.Match[str]) -> str:
            """Убирает единицу после метки, если она уже есть в факте."""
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
        return re.sub(r"\{(F-\d+)\}(?:\s*\{\1\})+", r"{\1}", text)

    def _autofix(self, text: str) -> str:
        """Число, написанное моделью вручную, заменяем ссылкой на однозначный факт."""
        text = self._dedupe(text)
        words = _stems(FACT_TOKEN_RE.sub(" ", text))

        def repl(m: re.Match[str]) -> str:
            """Заменяет число из доклада меткой его факта."""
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
        """Метки ПДн должны существовать; на слайд выносятся ФИО и названия школ."""
        ok = True
        for label in PII_RE.findall(text):
            if label not in self.pii.by_label:
                self.errors.append(f"{where}: метка {label} не существует")
                ok = False
            elif not label.startswith(SLIDE_LABELS):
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
    return re.sub(r"\s", "", raw).lower()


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
    error = _number_error(kind, item, ch.mode)
    if error:
        ch.errors.append(f"{where}: {error}")
    return not error


def _number_error(kind: str, item: Item, mode: str) -> str:
    """Первая ошибка пункта с цифрой; пусто — ошибок нет."""
    value_facts = {s.fact for s in item.value if s.fact}
    checks = (
        (
            any(s.fact in value_facts for s in item.text),
            "в подписи повторено число из value — оставь его только в value",
        ),
        (
            mode == "grounded" and not any(s.fact for s in item.value),
            "в value нужна ровно одна ссылка вида {F-n}",
        ),
        (
            kind in {"chart", "pie", "progress", "line", "insights"}
            and parse_value(_joined(item.value).strip()) is None,
            "для диаграммы нужно число, а не дата",
        ),
    )
    return next((message for bad, message in checks if bad), "")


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
    if spec.value == "table":
        return _table_row(k, it, where, ch)
    text = ch.segments(_s(it.get("text")), f"{where}, пункт {k}")
    value = ch.segments(_s(it.get("value")), f"{where}, значение {k}")
    if text is None or value is None:
        return None
    return _valued_item(kind, k, Item(value=value, text=text), where, ch)


def _valued_item(kind: str, k: int, item: Item, where: str, ch: Checker) -> Item | None:
    """Пункт по правилу значения его вида; None — значение не подошло."""
    rule = _item_rule(SPECS[kind].value, k, item.value)
    if rule in _TEXT_RULES:
        return _text_item(kind, rule, item)
    return item if _value_ok(kind, rule, item, f"{where}, пункт {k}", ch) else None


# Правила, по которым value пункта не проверяется на факт.
_TEXT_RULES = frozenset({"note", "none", "label"})


def _item_rule(rule: str, k: int, value: list[Segment]) -> str:
    """Правило пункта: «focus» и «mixed» сводятся к конкретному правилу."""
    if rule == "focus":
        return "number" if k == 1 else "none"
    if rule == "mixed":
        # Без значения пункт — пояснение («note»): текст как в списке.
        return "number" if _joined(value).strip() else "note"
    return rule


def _text_item(kind: str, rule: str, item: Item) -> Item | None:
    """Пункт без проверяемого значения; None — пустой пункт."""
    if rule == "note":
        item.value = []
        item.text = _cap(item.text)
        return item if _joined(item.text).strip() else None
    if rule == "none":
        item = _merge(item)
        item.text = _cap(item.text)
        return item if _joined(item.text).strip() else None
    has_value = bool(_joined(item.value).strip())
    item.value = _cap(item.value)
    if kind == "columns" or not has_value:
        item.text = _cap(item.text)
    return item if _joined(item.text).strip() or has_value else None


# Ячейки строки таблицы в ответе модели разделены этим знаком.
CELL_SEP = "|"
# Столбцов в таблице после первого: на слайде 16:9 при кегле 18 pt больше
# не помещается.
TABLE_MAX_CELLS = 4
TABLE_CELL_CHARS = 40


def _table_row(k: int, it: dict[str, Any], where: str, ch: Checker) -> Item | None:
    """Строка таблицы: value — первый столбец, text — ячейки через «|»."""
    value = ch.segments(_s(it.get("value")), f"{where}, строка {k}")
    cells = _table_cells(k, _s(it.get("text")), where, ch)
    if value is None or cells is None:
        return None
    empty = not _joined(value).strip() and not any(_joined(c).strip() for c in cells)
    return None if empty else Item(value=_cap(value), cells=cells)


def _table_cells(
    k: int, raw_text: str, where: str, ch: Checker
) -> list[list[Segment]] | None:
    """Ячейки строки таблицы после первого столбца; None — ячейка с ошибкой."""
    cells: list[list[Segment]] = []
    for c, raw in enumerate(raw_text.split(CELL_SEP), 2):
        cell = ch.segments(raw.strip(), f"{where}, строка {k}, столбец {c}")
        if cell is None:
            return None
        size = len(_joined(cell).strip())
        if size > TABLE_CELL_CHARS:
            ch.soft.append(
                f"{where}, строка {k}, столбец {c}: {size} символов — в ячейке "
                f"поместится до {TABLE_CELL_CHARS * 3 // 4}"
            )
        cells.append(cell)
    return cells


def _table_items(items: list[Item], where: str, ch: Checker) -> list[Item] | None:
    """Строки таблицы с одинаковым числом ячеек; None — таблицы не вышло.

    Число столбцов задаёт шапка (первый пункт): у строк лишние ячейки
    отбрасываются, недостающие остаются пустыми.
    """
    if not items:
        return None
    n = min(len(items[0].cells), TABLE_MAX_CELLS)
    if n == 0 or not any(_joined(c).strip() for c in items[0].cells):
        ch.errors.append(
            f"{where}: у таблицы нет столбцов — в text первого пункта (шапки) "
            "нужны названия столбцов через «|»"
        )
        return None
    return [
        i.model_copy(
            update={"cells": [*i.cells[:n], *([] for _ in range(n - len(i.cells)))]}
        )
        for i in items
    ]


def _table_lines(items: list[Item]) -> list[Item]:
    """Строки таблицы пунктами списка: «первый столбец — ячейки через запятую».

    Ссылки на факты в ячейках сохраняются.
    """
    out = []
    for i in items[1:]:
        cells = [c for c in i.cells if _joined(c).strip()]
        text: list[Segment] = []
        for n, c in enumerate(cells):
            if n:
                text.append(Segment(text=", "))
            text.extend(c)
        out.append(_merge(Item(id=i.id, value=i.value, text=text)))
    return [i for i in out if _joined(i.text).strip()]


def _value_ok(kind: str, rule: str, item: Item, where: str, ch: Checker) -> bool:
    """Обязательное значение пункта есть и подходит виду слайда."""
    if not _joined(item.value).strip():
        ch.errors.append(f"{where}: нужно значение в value")
        return False
    if rule == "number":
        return _number_ok(kind, item, where, ch)
    return kind != "timeline" or _date_ok(item, where, ch)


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
    ]
    if spec.value == "mixed":
        # Сначала цифры, потом пояснения: так их рисует слайд.
        items = [i for i in items if _has(i.value)] + [
            i for i in items if not _has(i.value)
        ]
    items = items[: spec.max_items]
    for k, item in enumerate(items, 1):
        size = len(_joined(item.text).strip())
        if spec.text_chars and size > spec.text_chars:
            ch.soft.append(
                f"{where}, пункт {k}: {size} символов — на слайде не поместится, "
                f"сократи до {spec.text_chars * 3 // 4} символов, сохранив цифры"
            )
    return _checked(kind, items, where, ch)


def _checked(
    kind: SlideKind, items: list[Item], where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Итоговый вид по проверенным пунктам: данных на рисунок может не хватить."""
    if kind == "table":
        return _checked_table(items, where, ch)
    if kind == "quote":
        items = [i for i in items if _has(i.text)]
    if SPECS[kind].value == "mixed":
        return _mixed(kind, items, where, ch)
    return _checked_plain(kind, items, where, ch)


def _checked_table(
    items: list[Item], where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Таблица, если строк хватает; иначе — список из строк таблицы."""
    table = _table_items(items, where, ch)
    if table is None or len(table) < SPECS["table"].min_items:
        return "bullets", _table_lines(items)[: SPECS["bullets"].max_items]
    return "table", table


def _checked_plain(
    kind: SlideKind, items: list[Item], where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Слайд выбранного вида или список, если пунктов мало или цифры не сходятся."""
    too_few = len(items) < SPECS[kind].min_items or (
        kind == "focus" and not _joined(items[0].value).strip()
    )
    problem = "" if too_few else _numbers_problem(kind, items)
    if problem:
        ch.errors.append(f"{where}: {problem}")
    if too_few or problem:
        return "bullets", _as_bullets(items)
    return kind, items


def _has(segs: list[Segment]) -> bool:
    """Есть ли в поле текст."""
    return bool(_joined(segs).strip())


def _as_bullets(items: list[Item]) -> list[Item]:
    """Пункты визуального слайда, для которого не хватило данных, — списком."""
    return [_merge(i) for i in items][: SPECS["bullets"].max_items]


def _numbers_problem(kind: str, items: list[Item]) -> str:
    """Почему цифры пунктов не складываются в диаграмму; пусто — складываются."""
    units = {unit_key(_joined(i.value)) for i in items}
    if kind in {"chart", "pie", "line", "insights"} and len(units) > 1:
        # «1,4 млрд» и «900 млн» на одной оси дали бы столбцы 1,4 и 900.
        return (
            "в диаграмме разные единицы измерения — нужна одна единица у всех значений"
        )
    if kind in {"chart", "insights"} and _spread(items) > _CHART_MAX_SPREAD:
        # Столбец в сотни раз ниже соседнего превращается в полоску без подписи.
        return (
            "в диаграмме величины разного порядка — маленьких столбцов не будет "
            "видно; оставь сопоставимые величины или выбери другой вид"
        )
    return _pie_problem(items) if kind == "pie" else ""


# Сколько цифр и пояснений бывает на слайдах «цифры и пояснения» и
# «диаграмма с выводами».
_MIXED_LIMITS = {"blocks": ((1, 3), (1, 4)), "insights": ((2, 6), (1, 3))}


def _mixed(
    kind: SlideKind, items: list[Item], where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Цифры и пояснения на одном слайде.

    Без пояснений слайд становится карточками цифр или диаграммой, без
    цифр — списком.
    """
    (n_min, n_max), (t_min, t_max) = _MIXED_LIMITS[kind]
    numbers = [i for i in items if _has(i.value)][:n_max]
    texts = [i for i in items if not _has(i.value)][:t_max]
    plain_kind: SlideKind = "kpi" if kind == "blocks" else "chart"
    problem = ""
    if len(numbers) >= n_min and kind == "insights":
        problem = _numbers_problem(kind, numbers)
        if problem:
            ch.errors.append(f"{where}: {problem}")
    # Без пояснений — карточки цифр или диаграмма, если цифр на них хватает.
    explained = len(texts) >= t_min
    fits_plain = SPECS[plain_kind].min_items <= len(numbers)
    if len(numbers) < n_min or problem or not (explained or fits_plain):
        return "bullets", _as_bullets(items)
    if explained:
        return kind, numbers + texts
    return plain_kind, numbers[: SPECS[plain_kind].max_items]


# Сумма долей круговой диаграммы в процентах: источник округляет доли,
# поэтому 99 % или 101 % — нормально, а 60 % значит, что частей не хватает.
_PIE_PERCENT_MIN = 95
_PIE_PERCENT_MAX = 105


def _pie_problem(items: list[Item]) -> str:
    """Почему пункты не складываются в круг; пусто — складываются."""
    values = [parse_value(_joined(i.value).strip()) or 0.0 for i in items]
    if any(v <= 0 for v in values):
        return "в круговой диаграмме нужны положительные части целого"
    total = sum(values)
    percent = unit_key(_joined(items[0].value)) == "%"
    if percent and not _PIE_PERCENT_MIN <= total <= _PIE_PERCENT_MAX:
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
        """Слайды из ответа модели и проверка их чисел по докладу."""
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
        """Правленые слайды из ответа модели и проверка их чисел по докладу."""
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
