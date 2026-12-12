"""Поиск и нормализация чисел в русском тексте.

Примеры: «1 742 000», «78,4 %», «1,7 млн», «12.05.2025».
"""

import re

# Пробел, неразрывный пробел и узкий неразрывный пробел.
_SPACE = "[ \u00a0\u202f]"
_UNIT = r"(?:%|процент\w*|млн\.?|млрд\.?|тыс\.?)"

# Дата целиком, иначе число с разделителями тысяч и дробной частью
# и, при наличии, единицей.
NUMBER_RE = re.compile(
    rf"(?<![\w.,])(?:"
    rf"\d{{1,2}}\.\d{{1,2}}\.\d{{2,4}}"
    rf"|(?:\d{{1,3}}(?:{_SPACE}\d{{3}})+|\d+)(?:[.,]\d+)?(?:{_SPACE}?{_UNIT})?"
    rf")(?![\w])"
)

DIGIT_RE = re.compile(r"\d")


def parse_value(raw: str) -> float | None:
    """Числовое значение без учёта единиц; для дат — None."""
    if re.fullmatch(r"\d{1,2}\.\d{1,2}\.\d{2,4}", raw):
        return None
    m = re.match(rf"((?:\d{{1,3}}(?:{_SPACE}\d{{3}})+|\d+)(?:[.,]\d+)?)", raw)
    if not m:
        return None
    digits = re.sub(_SPACE, "", m.group(1)).replace(",", ".")
    try:
        return float(digits)
    except ValueError:
        return None


def find_numbers(text: str) -> list[re.Match[str]]:
    """Все числа и даты в тексте."""
    return list(NUMBER_RE.finditer(text))
