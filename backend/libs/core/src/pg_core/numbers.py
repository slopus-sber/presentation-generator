"""Поиск и нормализация чисел в русском тексте.

Примеры: «1 742 000», «78,4 %», «1,7 млн», «12.05.2025».
"""

import re

# Пробел, неразрывный пробел и узкий неразрывный пробел.
_SPACE = "[ \u00a0\u202f]"
_UNIT = r"(?:%|процент\w*|млн\.?|млрд\.?|тыс\.?|тысяч\w*|миллион\w*|миллиард\w*)"
# Минус: дефис или знак минуса прямо перед цифрой, если перед ним пробел,
# скобка или начало строки («снизилось на -5 %»). Тире диапазона
# «2024\u20132025» и дефис «COVID-19» знаком не считаются.
_SIGN = r"(?:(?<![\w.,])[-\u2212])?"

# Дата целиком, иначе число с разделителями тысяч и дробной частью
# и, при наличии, единицей.
NUMBER_RE = re.compile(
    rf"(?<![\w.,])(?:"
    rf"\d{{1,2}}\.\d{{1,2}}\.\d{{2,4}}"
    rf"|{_SIGN}(?:\d{{1,3}}(?:{_SPACE}\d{{3}})+|\d+)(?:[.,]\d+)?(?:{_SPACE}?{_UNIT})?"
    rf")(?![\w])"
)

DIGIT_RE = re.compile(r"\d")


def parse_value(raw: str) -> float | None:
    """Числовое значение без учёта единиц; для дат — None."""
    date = re.fullmatch(r"\d{1,2}\.\d{1,2}\.\d{2,4}", raw)
    m = (
        None
        if date
        else re.match(
            rf"([-\u2212]?(?:\d{{1,3}}(?:{_SPACE}\d{{3}})+|\d+)(?:[.,]\d+)?)", raw
        )
    )
    if not m:
        return None
    digits = re.sub(_SPACE, "", m.group(1)).replace(",", ".").replace("\u2212", "-")
    try:
        return float(digits)
    except ValueError:
        return None


def find_numbers(text: str) -> list[re.Match[str]]:
    """Все числа и даты в тексте."""
    return list(NUMBER_RE.finditer(text))


_HEAD = re.compile(rf"^([-\u2212]?(?:\d{{1,3}}(?:{_SPACE}\d{{3}})+|\d+)(?:[.,](\d+))?)")


def split_value(raw: str) -> tuple[str, int, str] | None:
    """Число в начале строки: запись числа, знаков после запятой и единица.

    «98,7 %» → («98,7», 1, «%»).
    """
    raw = raw.strip()
    m = _HEAD.match(raw)
    if not m:
        return None
    return m.group(1), len(m.group(2) or ""), raw[m.end() :].strip()


def unit_key(raw: str) -> str:
    """Единица для сравнения: «%» и «процентов», «млн» и «млн.» считаются одной."""
    parts = split_value(raw)
    unit = (parts[2] if parts else "").lower().rstrip(".")
    for prefix, key in (
        ("процент", "%"),
        ("тыс", "тыс"),
        ("миллиард", "млрд"),
        ("миллион", "млн"),
    ):
        if unit.startswith(prefix):
            return key
    return unit
