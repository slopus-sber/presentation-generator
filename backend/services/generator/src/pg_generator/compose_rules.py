"""Правила генерации: виды слайдов, подсказки модели, регистр слов и источник."""

import re
from dataclasses import dataclass
from importlib import resources
from typing import Any

from pg_core.models import (
    Fact,
    Segment,
)
from pg_core.numbers import DIGIT_RE

from .privacy import PiiMap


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
