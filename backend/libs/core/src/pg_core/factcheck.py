"""Сверка цифр, дат и фамилий на слайдах с исходным текстом доклада.

Извещение № 4.3/П-03 (пивот № 3, «Автопроверка фактов»): каждая цифра, дата
и фамилия на слайде сверяется с текстом доклада. Точное совпадение
подтверждается автоматически; всё остальное получает отметку «не подтверждено»
и попадает в отчёт проверки. Отметка одна для всех случаев: значение изменено,
значения в докладе нет, дата на слайде точнее, чем в докладе.

Источник подтверждения \u2014 только текст доклада (и докладчик, указанный при
создании). Повтор значения на другом слайде, в отчёте или слова «как указано
выше» его не подтверждают: проверяется каждое место отдельно.

Индекс доклада строит generator из исходного (не обезличенного) текста, хранит
его только api: в LLM он не уходит, клиенту отдаётся только отчёт по слайдам.
Подробности \u2014 .claude/docs/fact-check.md.
"""

import re
from bisect import bisect_left
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field

from .models import Deck, Segment, Slide
from .numbers import NUMBER_RE, parse_value, unit_key
from .source_index import MonthMention, SourceDate, SourceIndex, SourceNumber

CheckKind = Literal["number", "date", "name"]
CheckPart = Literal["title", "subtitle", "value", "text", "cell"]

_SP = "[ \u00a0\u202f]"
_DASH = "[-\u2010-\u2015]"
_SCALE = {"тыс": 1e3, "млн": 1e6, "млрд": 1e9}
# Месяцы в родительном падеже — так пишут даты: «14 марта».
_MONTHS_GEN = {
    "января": 1,
    "февраля": 2,
    "марта": 3,
    "апреля": 4,
    "мая": 5,
    "июня": 6,
    "июля": 7,
    "августа": 8,
    "сентября": 9,
    "октября": 10,
    "ноября": 11,
    "декабря": 12,
}
_MONTH_NAMES = {v: k for k, v in _MONTHS_GEN.items()}
_LAST_MONTH, _LAST_DAY = 12, 31
_DATE_TEXT_RE = re.compile(
    rf"(?<![\w.,])(?P<d1>\d{{1,2}})(?:{_SP}*{_DASH}{_SP}*(?P<d2>\d{{1,2}}))?"
    rf"{_SP}+(?P<m>{'|'.join(_MONTHS_GEN)})"
    rf"(?:{_SP}+(?P<y>\d{{4}})(?:{_SP}*(?:года|году|год|г\.))?)?(?![\w])",
    re.IGNORECASE,
)
_DATE_DOT_RE = re.compile(
    r"(?<![\w.,])(?P<d1>\d{1,2})\.(?P<m>\d{1,2})\.(?P<y>\d{4}|\d{2})(?![\w]|[.,]\d)"
)
# Учебный год: «2024/25», «2024-2025».
_YEARS_RE = re.compile(
    rf"(?<![\w.,])(?P<a>\d{{4}}){_SP}*(?:/|{_DASH}){_SP}*(?P<b>\d{{4}}|\d{{2}})(?![\w.,])"
)
# Упоминание месяца в любом падеже: «в марте», «во второй половине марта».
_MONTH_WORD_RE = re.compile(
    r"(?<![а-яё])(?P<m>январ[ьяеюё]|феврал[ьяеюё]|март[аеу]?|апрел[ьяеюё]|ма[йяюе]"
    r"|июн[ьяеюё]|июл[ьяеюё]|август[аеу]?|сентябр[ьяеюё]|октябр[ьяеюё]"
    r"|ноябр[ьяеюё]|декабр[ьяеюё])(?![а-яё])",
    re.IGNORECASE,
)
_MONTH_STEMS = (
    "январ",
    "феврал",
    "март",
    "апрел",
    "ма",
    "июн",
    "июл",
    "август",
    "сентябр",
    "октябр",
    "ноябр",
    "декабр",
)
_WORD_RE = re.compile(r"[А-ЯЁа-яёA-Za-z]+(?:-[А-ЯЁа-яёA-Za-z]+)*")
_CAP_WORD_RE = re.compile(r"(?<![\w-])[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?(?![\w-])")
# Фамилия с типичным окончанием: Лаврова, Сомов, Синицын, Рощина, Крылов.
# Окончание «-ск» не берём: так кончаются названия городов (Первоуральск),
# а фамилии на «-ский», «-ская» — прилагательные по форме и ловятся с инициалами.
_SURNAME_RE = re.compile(
    r"[А-ЯЁ][а-яё]*(?:ов|ев|ёв|ин|ын|их|ых|ко|юк|ук|ян|дзе|швили)"
    # После суффикса — только падежное окончание, иначе «Структура» (-ук-тура)
    # и подобные слова похожи на фамилию.
    r"(?:а|у|е|ы|ом|ым|им|ой|ою|ых|их|ыми|ими)?"
    r"(?:-[А-ЯЁ][а-яё]+)?"
)
# Прилагательные, причастия и глаголы с теми же окончаниями — не фамилии:
# «Свердловской», «Итоговый», «Основные», «Обучающихся», «Приняли».
_ADJECTIVE_RE = re.compile(
    r"(?:(?:ск|цк)(?:ий|ой|ая|ое|ие|ого|ому|им|ими|их|ую|ом)"
    r"|ый|ые|ыми|ую|ого|ому|ая|яя|ое|ее|ся|сь"
    # Глаголы: «Приняли», «Выросло».
    r"|ли|ло|ть)$"
)
# Города и посёлки с окончанием как у фамилии: Ревда, Богданович, Байкалово.
_NOT_NAMES = (
    "екатеринбург",
    "москв",
    "ревд",
    "богданович",
    "байкалов",
    "махнев",
    "камышлов",
)
_INITIAL_BEFORE_RE = re.compile(r"[А-ЯЁ]\.\s?$")
_INITIAL_AFTER_RE = re.compile(r"^\s?[А-ЯЁ]\.")
_SENTENCE_START = '.!?…:;«"(\n'
_STEM_LEN = 5
_STEM_WORD = re.compile(r"[а-яё]{4,}")
_MIN_COMMON_STEM = 4
_COMMON_STEM = 5
_QUOTE_MAX = 240
_QUOTE_SIDE = 110
_HINT_NAME_DISTANCE = 2
_HINT_NAME_PREFIX = 3
_TWO_DIGIT_YEAR = 100
_CENTURY = 2000

CONFIRMED_NOTE = "Есть в докладе"
TOPIC_NOTE = "Презентация составлена по теме, без доклада: сверить не с чем"


# --- Числа, записанные словами («двенадцать площадок») ---


def _forms() -> dict[str, int]:
    """Все словоформы чисел от одного до тысячи со значениями."""
    table: dict[int, str] = {
        1: "один одного одному одним одном одна одной одну одно",
        2: "два две двух двум двумя",
        3: "три трёх трех трём трем тремя",
        4: "четыре четырёх четырех четырём четырем четырьмя",
        5: "пять пяти пятью",
        6: "шесть шести шестью",
        7: "семь семи",
        8: "восемь восьми восемью восьмью",
        9: "девять девяти девятью",
        10: "десять десяти десятью",
        40: "сорок сорока",
        50: "пятьдесят пятидесяти пятьюдесятью",
        60: "шестьдесят шестидесяти шестьюдесятью",
        70: "семьдесят семидесяти семьюдесятью",
        80: "восемьдесят восьмидесяти восемьюдесятью",
        90: "девяносто девяноста",
        100: "сто ста",
        200: "двести двухсот двумстам двумястами двухстах",
        300: "триста трёхсот трехсот трёмстам тремстам тремястами трёхстах трехстах",
        400: "четыреста четырёхсот четырехсот четырёмстам четыремстам "
        "четырьмястами четырёхстах четырехстах",
        500: "пятьсот пятисот пятистам пятьюстами пятистах",
        600: "шестьсот шестисот шестистам шестьюстами шестистах",
        700: "семьсот семисот семистам семьюстами семистах",
        800: "восемьсот восьмисот восьмистам восемьюстами восьмьюстами восьмистах",
        900: "девятьсот девятисот девятистам девятьюстами девятистах",
    }
    stems = {
        11: "одиннадцат",
        12: "двенадцат",
        13: "тринадцат",
        14: "четырнадцат",
        15: "пятнадцат",
        16: "шестнадцат",
        17: "семнадцат",
        18: "восемнадцат",
        19: "девятнадцат",
        20: "двадцат",
        30: "тридцат",
    }
    for value, stem in stems.items():
        table[value] = f"{stem}ь {stem}и {stem}ью"
    return {form: value for value, forms in table.items() for form in forms.split()}


_NUMBER_WORDS = _forms()
_THOUSAND = frozenset(
    [
        "тысяча",
        "тысячи",
        "тысячу",
        "тысячей",
        "тысячею",
        "тысяч",
        "тысячам",
        "тысячами",
        "тысячах",
    ]
)
_THOUSAND_VALUE = 1000


@dataclass(slots=True)
class _WordNumber:
    """Число, записанное словами, и его место в тексте."""

    value: int
    start: int
    end: int


def _joined(text: str, end: int, start: int) -> bool:
    """Слово идёт сразу за предыдущим словом-числом, через одни пробелы."""
    return end >= 0 and not text[end:start].strip()


def _word_numbers(text: str) -> Iterator[_WordNumber]:
    """Числа, записанные словами: «двести сорок» → 240, «две тысячи» → 2000."""
    total, group, last, start, end = 0, 0, 0, -1, -1
    for m in _WORD_RE.finditer(text):
        word = m.group().lower()
        joined = _joined(text, end, m.start())
        value = _NUMBER_WORDS.get(word)
        if word in _THOUSAND and joined:
            total += (group or 1) * _THOUSAND_VALUE
            group, last, end = 0, _THOUSAND_VALUE, m.end()
            continue
        if value is not None and joined and value < last:
            group, last, end = group + value, value, m.end()
            continue
        if start >= 0:
            yield _WordNumber(total + group, start, end)
        total, group, last, start, end = 0, 0, 0, -1, -1
        if value is not None:
            group, last, start, end = value, value, m.start(), m.end()
    if start >= 0:
        yield _WordNumber(total + group, start, end)


# --- Индекс доклада ---


def norm_word(word: str) -> str:
    """Словоформа для сравнения: строчными, «ё» как «е»."""
    return word.lower().replace("ё", "е")


def number_key(raw: str) -> tuple[float, bool] | None:
    """Значение числа без знака с учётом «тыс.»/«млн» и признак процента."""
    value = parse_value(raw)
    if value is None:
        return None
    unit = unit_key(raw)
    return abs(value) * _SCALE.get(unit, 1.0), unit == "%"


def _quote(text: str, start: int, end: int) -> str:
    """Предложение вокруг найденного значения, не длиннее _QUOTE_MAX."""
    left = max(text.rfind(m, 0, start) for m in (". ", "! ", "? ", "\n"))
    left = 0 if left < 0 else left + 1
    rights = [i for m in (". ", "! ", "? ", "\n") if (i := text.find(m, end)) != -1]
    right = min(rights) + 1 if rights else len(text)
    quote = " ".join(text[left:right].split())
    if len(quote) <= _QUOTE_MAX:
        return quote
    a, b = max(left, start - _QUOTE_SIDE), min(right, end + _QUOTE_SIDE)
    head = "…" if a > left else ""
    tail = "…" if b < right else ""
    middle = " ".join(text[a:b].split())
    return f"{head}{middle}{tail}"


def _year(raw: str) -> int:
    """Год из даты: «24» → 2024."""
    y = int(raw)
    return y + _CENTURY if y < _TWO_DIGIT_YEAR else y


@dataclass(slots=True)
class _Found:
    """Значение, найденное в тексте: место и разобранный смысл."""

    start: int
    end: int
    kind: CheckKind
    raw: str
    # Даты: (день, месяц, год или None); для диапазона — несколько дат.
    dates: tuple[tuple[int, int, int | None], ...] = ()
    # Числа: (значение, процент) или None — запись не разбирается как число.
    number: tuple[float, bool] | None = None
    # Учебный год «2024/25»: оба года.
    years: tuple[int, ...] = ()


def _find_dates(text: str) -> list[_Found]:
    """Даты словами («12 мая 2024») и через точку («12.05.2024»)."""
    found: list[_Found] = []
    for m in _DATE_TEXT_RE.finditer(text):
        month = _MONTHS_GEN[m.group("m").lower()]
        year = int(m.group("y")) if m.group("y") else None
        days = [int(m.group("d1"))] + ([int(m.group("d2"))] if m.group("d2") else [])
        if all(1 <= d <= _LAST_DAY for d in days):
            dates = tuple((d, month, year) for d in days)
            found.append(_Found(m.start(), m.end(), "date", m.group(), dates=dates))
    for m in _DATE_DOT_RE.finditer(text):
        d, mo = int(m.group("d1")), int(m.group("m"))
        if 1 <= d <= _LAST_DAY and 1 <= mo <= _LAST_MONTH:
            dates = ((d, mo, _year(m.group("y"))),)
            found.append(_Found(m.start(), m.end(), "date", m.group(), dates=dates))
    return found


def _overlaps(start: int, end: int, taken: Sequence[_Found]) -> bool:
    """Отрезок пересекается с уже найденным значением."""
    return any(start < f.end and f.start < end for f in taken)


def _find_values(text: str) -> list[_Found]:
    """Даты, учебные годы и числа в тексте; число внутри даты — часть даты."""
    found = _find_dates(text)
    for m in _YEARS_RE.finditer(text):
        a, b = int(m.group("a")), int(m.group("b"))
        if b < _TWO_DIGIT_YEAR:
            b += a - a % _TWO_DIGIT_YEAR
        if not _overlaps(m.start(), m.end(), found) and b == a + 1:
            found.append(_Found(m.start(), m.end(), "number", m.group(), years=(a, b)))
    for m in NUMBER_RE.finditer(text):
        if not _overlaps(m.start(), m.end(), found):
            found.append(
                _Found(
                    m.start(),
                    m.end(),
                    "number",
                    m.group(),
                    number=number_key(m.group()),
                )
            )
    return sorted(found, key=lambda f: f.start)


def _index_values(index: SourceIndex, text: str, values: list[_Found]) -> None:
    """Даты и числа абзаца; год из даты — ещё и отдельное число."""
    block_years = sorted(
        {int(f.raw) for f in values if f.number and re.fullmatch(r"\d{4}", f.raw)}
        | {y for f in values for y in f.years}
        | {y for f in values for _, _, y in f.dates if y}
    )
    for f in values:
        quote = _quote(text, f.start, f.end)
        for day, month, year in f.dates:
            index.dates.append(
                SourceDate(
                    day=day,
                    month=month,
                    year=year,
                    raw=f.raw,
                    quote=quote,
                    years=block_years,
                )
            )
            if year:
                index.numbers.append(
                    SourceNumber(value=year, raw=str(year), quote=quote)
                )
        index.numbers += [
            SourceNumber(value=y, raw=f.raw, quote=quote) for y in f.years
        ]
        if f.number:
            value, percent = f.number
            index.numbers.append(
                SourceNumber(value=value, percent=percent, raw=f.raw, quote=quote)
            )


def _index_word_numbers(index: SourceIndex, text: str) -> None:
    """Числа, записанные словами: «двенадцать площадок»."""
    for w in _word_numbers(text):
        after = text[w.end : w.end + 12].lower().lstrip()
        index.numbers.append(
            SourceNumber(
                value=w.value,
                percent=after.startswith(("процент", "%")),
                raw=text[w.start : w.end],
                quote=_quote(text, w.start, w.end),
            )
        )


def _index_months(index: SourceIndex, text: str, values: list[_Found]) -> None:
    """Месяцы, названные без числа: «в мае», «во второй половине марта»."""
    dates = [f for f in values if f.dates]
    for m in _MONTH_WORD_RE.finditer(text):
        if not _overlaps(m.start(), m.end(), dates):
            index.months.append(
                MonthMention(
                    month=_month_of(m.group("m")),
                    quote=_quote(text, m.start(), m.end()),
                )
            )


def _index_words(text: str, words: dict[str, set[str]]) -> None:
    """Словоформы абзаца: все, с заглавной внутри фразы и со строчной."""
    for m in _WORD_RE.finditer(text):
        word = m.group()
        # С заглавной в начале фразы пишется любое слово: фамилией считаем
        # только написанное с заглавной внутри фразы.
        start = _sentence_start(text, m.start())
        head = word.split("-")[0]
        for part in {word, *word.split("-")}:
            key = norm_word(part)
            words["all"].add(key)
            if not part[:1].isupper():
                words["common"].add(key)
            elif not start or part != head:
                words["names"].add(key)


def _index_block(index: SourceIndex, text: str, words: dict[str, set[str]]) -> None:
    """Добавляет в индекс значения и слова одного абзаца доклада."""
    values = _find_values(text)
    _index_values(index, text, values)
    _index_word_numbers(index, text)
    _index_months(index, text, values)
    _index_words(text, words)


def surname_shape(word: str) -> bool:
    """Слово похоже на фамилию: типичное окончание, не прилагательное, не глагол.

    «Лаврова», «Сомов», «Синицын» — да; «Свердловской», «Итоговый», «Приняли»,
    «Екатеринбург», названия месяцев — нет.
    """
    key = norm_word(word)
    if key.startswith(_NOT_NAMES) or _month_of(word):
        return False
    return bool(_SURNAME_RE.fullmatch(word)) and not _ADJECTIVE_RE.search(key)


def common_like(word: str, common: list[str]) -> bool:
    """Обычное слово документа в той или иной форме («Участников» ↔ «участие»).

    common — словоформы, написанные со строчной, по алфавиту и через norm_word.
    """
    key = norm_word(word)
    if _has(common, key):
        return True
    stem = key[:_COMMON_STEM] if len(key) > _COMMON_STEM else key
    return len(stem) >= _MIN_COMMON_STEM and _has_prefix(common, stem)


def sentence_start(text: str, pos: int) -> bool:
    """Слово стоит в начале фразы, поля или после двоеточия, кавычки, тире."""
    return _sentence_start(text, pos)


def _sentence_start(text: str, pos: int) -> bool:
    """Слово стоит в начале фразы, поля или после двоеточия, кавычки, тире."""
    before = text[:pos].rstrip()
    if _INITIAL_BEFORE_RE.search(text[:pos]):
        # «А. Б. Ким»: точка после инициала не заканчивает фразу.
        return False
    return not before or before[-1] in _SENTENCE_START


def _month_of(word: str) -> int:
    """Номер месяца по слову («мая» → 5); 0 — не месяц."""
    low = word.lower()
    for i, stem in enumerate(_MONTH_STEMS, 1):
        if low.startswith(stem) and (stem != "ма" or len(low) == len("май")):
            return i
    return 0


def build_index(texts: Sequence[str], *, has_report: bool = True) -> SourceIndex:
    """Индекс доклада по абзацам исходного (не обезличенного) текста.

    texts \u2014 абзацы доклада, просьба пользователя и докладчик из формы.
    has_report=False \u2014 презентация по теме: доклада нет, сверять не с чем.
    """
    index = SourceIndex(has_report=has_report)
    words: dict[str, set[str]] = {"all": set(), "names": set(), "common": set()}
    for text in texts:
        if text.strip():
            _index_block(index, text, words)
    index.words = sorted(words["all"])
    index.names = sorted(words["names"])
    index.common = sorted(words["common"])
    return index


# --- Отчёт проверки ---


class CheckEntry(BaseModel):
    """Одно значение на слайде и итог его сверки с докладом."""

    slide_id: str
    # Номер слайда, с 1 — как в редакторе.
    slide: int
    item_id: str | None = None
    part: CheckPart
    # Номер ячейки строки таблицы (для part="cell").
    cell: int | None = None
    # Место значения в тексте поля, в символах.
    start: int
    end: int
    kind: CheckKind
    text: str
    ok: bool
    # Пояснение для сотрудника: что нашлось в докладе.
    note: str = ""
    # Фрагмент доклада, подтверждающий значение или относящийся к нему.
    quote: str = ""


class CheckReport(BaseModel):
    """Отчёт проверки: все цифры, даты и фамилии на слайдах."""

    revision: int = 0
    has_report: bool = True
    # Проверку выключили: значения не сверяются, отметок нет.
    enabled: bool = True
    entries: list[CheckEntry] = Field(default_factory=list)

    @property
    def unconfirmed(self) -> list[CheckEntry]:
        """Значения с отметкой «не подтверждено»."""
        return [e for e in self.entries if not e.ok]


def _plain(segs: list[Segment]) -> str:
    """Текст поля без разметки фактов."""
    return "".join(s.text for s in segs)


def _stems(text: str) -> set[str]:
    """Основы слов текста для сравнения контекста."""
    return {w[:_STEM_LEN] for w in _STEM_WORD.findall(norm_word(text))}


def _distance(a: str, b: str) -> int:
    """Расстояние Левенштейна."""
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def _has(sorted_words: list[str], word: str) -> bool:
    """Слово есть в отсортированном списке."""
    i = bisect_left(sorted_words, word)
    return i < len(sorted_words) and sorted_words[i] == word


def _has_prefix(sorted_words: list[str], prefix: str) -> bool:
    """В отсортированном списке есть слово с таким началом."""
    i = bisect_left(sorted_words, prefix)
    return i < len(sorted_words) and sorted_words[i].startswith(prefix)


@dataclass(slots=True)
class _Field:
    """Поле слайда для сверки: где оно и его текст."""

    slide: Slide
    n: int
    part: CheckPart
    text: str
    item_id: str | None = None
    cell: int | None = None


def _fields(slide: Slide, n: int) -> list[_Field]:
    """Все поля слайда по порядку: заголовок, подзаголовок, пункты и ячейки."""
    fields = [
        _Field(slide, n, "title", _plain(slide.title)),
        _Field(slide, n, "subtitle", _plain(slide.subtitle)),
    ]
    for item in slide.items:
        fields.extend(
            (
                _Field(slide, n, "value", _plain(item.value), item.id),
                _Field(slide, n, "text", _plain(item.text), item.id),
            )
        )
        fields.extend(
            _Field(slide, n, "cell", _plain(cell), item.id, k)
            for k, cell in enumerate(item.cells)
        )
    return fields


def _digits(raw: str) -> str:
    """Только цифры записи."""
    return re.sub(r"\D", "", raw)


def _similar_digits(a: str, b: str) -> bool:
    """Цифры переставлены или одна изменена: 204 и 240, 56 и 65, 2052 и 2025."""
    if not a or not b or a == b:
        return False
    if len(a) == len(b) and sorted(a) == sorted(b):
        return True
    return len(a) > 1 and len(b) > 1 and _distance(a, b) == 1


class Verifier:
    """Сверка значений на слайдах с индексом доклада."""

    def __init__(self, index: SourceIndex) -> None:
        """Готовит сверку по индексу доклада."""
        self.index = index

    def _number_ok(self, f: _Found) -> SourceNumber | None:
        """Число доклада, которое подтверждает значение; None — такого нет."""
        if f.years:
            return self._years_ok(f.years)
        if f.number is None:
            same = (n for n in self.index.numbers if n.raw.strip() == f.raw.strip())
            return next(same, None)
        value, percent = f.number
        close = (
            n
            for n in self.index.numbers
            if abs(n.value - value) <= abs(value) * 1e-9 and (n.percent or not percent)
        )
        return next(close, None)

    def _years_ok(self, years: tuple[int, ...]) -> SourceNumber | None:
        """Учебный год подтверждён, если в докладе есть оба его года."""
        want = set(years)
        hits = [n for n in self.index.numbers if n.value in want and not n.percent]
        return hits[0] if want <= {n.value for n in hits} else None

    def _number_hint(self, f: _Found, context: str) -> SourceNumber | None:
        """Похожее число доклада для подсказки: переставлены или изменены цифры."""
        digits = _digits(f.raw)
        percent = bool(f.number and f.number[1])
        near = _stems(context)
        candidates = [
            n
            for n in self.index.numbers
            if n.percent == percent and _similar_digits(digits, _digits(n.raw))
        ]
        scored = [(len(near & _stems(n.quote)), n) for n in candidates]
        best = max(scored, key=lambda s: s[0], default=None)
        if best and (best[0] > 0 or len(candidates) == 1):
            return best[1]
        return None

    def _date_ok(self, f: _Found) -> SourceDate | None:
        """Дата доклада, которая подтверждает все даты значения."""
        hits: list[SourceDate] = []
        for day, month, year in f.dates:
            hit = next(
                (
                    d
                    for d in self.index.dates
                    if d.day == day
                    and d.month == month
                    and (
                        year is None
                        or d.year == year
                        or (d.year is None and year in d.years)
                    )
                ),
                None,
            )
            if hit is None:
                return None
            hits.append(hit)
        return hits[0] if hits else None

    def _date_note(self, f: _Found, context: str) -> tuple[str, str]:
        """Что есть в докладе о той же дате: другой день или только месяц."""
        near = _stems(context)
        _, month, _ = f.dates[0]
        options: list[tuple[int, int, str, str]] = []
        for d in self.index.dates:
            if d.month == month:
                year = f" {d.year}" if d.year else ""
                day = f"{d.day} {_MONTH_NAMES[d.month]}{year}"
                note = f"В докладе указана другая дата: {day}"
                options.append((len(near & _stems(d.quote)), 0, note, d.quote))
        for m in self.index.months:
            if m.month == month:
                note = "В докладе указан только месяц, без числа"
                options.append((len(near & _stems(m.quote)), 1, note, m.quote))
        if not options:
            return "В докладе такой даты нет", ""
        _, _, note, quote = max(options, key=lambda o: (o[0], o[1]))
        return note, quote

    def _name_ok(self, word: str, *, at_start: bool) -> bool:
        """Словоформа есть в докладе с заглавной (или в начале фразы — любая)."""
        return all(
            self._form_ok(norm_word(p), at_start=at_start) for p in word.split("-")
        )

    def _form_ok(self, key: str, *, at_start: bool) -> bool:
        """Словоформа есть в докладе с нужным регистром."""
        if at_start:
            return _has(self.index.words, key)
        # С заглавной внутри фразы или в начале фразы, но не как обычное слово:
        # «Докладчик: Иванова» в докладе подтверждает «— Иванова» на слайде.
        return _has(self.index.names, key) or (
            _has(self.index.words, key) and not _has(self.index.common, key)
        )

    def _name_hint(self, word: str) -> str:
        """Ближайшая фамилия доклада, если на слайде, похоже, опечатка."""
        key = norm_word(word)
        best: tuple[int, str] | None = None
        for name in self.index.names:
            if name[:_HINT_NAME_PREFIX] != key[:_HINT_NAME_PREFIX] or name == key:
                continue
            d = _distance(name, key)
            if d <= _HINT_NAME_DISTANCE and (best is None or d < best[0]):
                best = (d, name)
        return best[1] if best else ""

    def _surname_like(self, word: str, *, start: bool) -> bool:
        """Похоже на фамилию с учётом места в фразе.

        В начале фразы с заглавной пишется любое слово. Там фамилия — слово,
        которое доклад пишет с заглавной внутри фразы, или слово, которого в
        докладе нет и которое не похоже на обычные слова доклада.
        """
        key = norm_word(word)
        if not surname_shape(word):
            return False
        if not start or _has(self.index.names, key):
            return True
        # Похоже на обычное слово доклада или есть в нём, но только в начале
        # фразы: обычное слово.
        return not common_like(word, self.index.common) and not _has(
            self.index.words, key
        )

    def names_in(self, text: str, taken: Sequence[_Found]) -> list[tuple[_Found, bool]]:
        """Фамилии в тексте поля и признак «в начале фразы»."""
        out: list[tuple[_Found, bool]] = []
        for m in _CAP_WORD_RE.finditer(text):
            word = m.group()
            if _overlaps(m.start(), m.end(), taken):
                continue
            before, after = text[: m.start()], text[m.end() :]
            with_initials = bool(
                _INITIAL_BEFORE_RE.search(before) or _INITIAL_AFTER_RE.match(after)
            )
            start = _sentence_start(text, m.start())
            if not with_initials and not self._surname_like(word, start=start):
                continue
            out.append((_Found(m.start(), m.end(), "name", word), start))
        return out

    def check_field(self, fld: _Field) -> list[CheckEntry]:
        """Значения одного поля слайда с итогом сверки."""
        values = _find_values(fld.text)
        found: list[tuple[_Found, bool]] = [(f, False) for f in values]
        found += self.names_in(fld.text, values)
        entries = [self._entry(fld, f, at_start=s) for f, s in found]
        return sorted(entries, key=lambda e: e.start)

    def _entry(self, fld: _Field, f: _Found, *, at_start: bool) -> CheckEntry:
        """Запись отчёта о значении поля с итогом сверки."""
        ok, note, quote = self._verdict(f, fld.text, at_start=at_start)
        return CheckEntry(
            slide_id=fld.slide.id,
            slide=fld.n,
            item_id=fld.item_id,
            part=fld.part,
            cell=fld.cell,
            start=f.start,
            end=f.end,
            kind=f.kind,
            text=f.raw,
            ok=ok,
            note=note,
            quote=quote,
        )

    def _verdict(
        self, f: _Found, context: str, *, at_start: bool
    ) -> tuple[bool, str, str]:
        """Подтверждено ли значение, пояснение и фрагмент доклада."""
        if not self.index.has_report:
            return False, TOPIC_NOTE, ""
        verdicts = {
            "date": lambda: self._date_verdict(f, context),
            "name": lambda: self._name_verdict(f, at_start=at_start),
        }
        return verdicts.get(f.kind, lambda: self._number_verdict(f, context))()

    def _date_verdict(self, f: _Found, context: str) -> tuple[bool, str, str]:
        """Итог сверки даты."""
        hit = self._date_ok(f)
        if hit:
            return True, CONFIRMED_NOTE, hit.quote
        note, quote = self._date_note(f, context)
        return False, note, quote

    def _name_verdict(self, f: _Found, *, at_start: bool) -> tuple[bool, str, str]:
        """Итог сверки фамилии."""
        if self._name_ok(f.raw, at_start=at_start):
            return True, CONFIRMED_NOTE, ""
        hint = self._name_hint(f.raw)
        if hint:
            return False, f"В докладе написано иначе: {hint.capitalize()}", ""
        return False, "В докладе такой фамилии нет", ""

    def _number_verdict(self, f: _Found, context: str) -> tuple[bool, str, str]:
        """Итог сверки числа."""
        hit = self._number_ok(f)
        if hit:
            return True, CONFIRMED_NOTE, hit.quote
        near = self._number_hint(f, context)
        if near:
            return False, f"В докладе указано {near.raw}", near.quote
        return False, "В докладе такого числа нет", ""


def check_deck(deck: Deck, index: SourceIndex, revision: int = 0) -> CheckReport:
    """Сверяет все цифры, даты и фамилии на слайдах с докладом."""
    verifier = Verifier(index)
    entries = [
        entry
        for n, slide in enumerate(deck.slides, 1)
        for fld in _fields(slide, n)
        if fld.text.strip()
        for entry in verifier.check_field(fld)
    ]
    return CheckReport(revision=revision, has_report=index.has_report, entries=entries)
