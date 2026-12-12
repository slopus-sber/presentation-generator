"""Русский текст для сообщений пользователю."""

# Правила склонения: 1, 21 слайд; 2, 3, 4, 22 слайда; 5, 11, 12 слайдов.
_TEEN_ONE = 11
_FEW_ENDINGS = frozenset({2, 3, 4})
_FEW_TEENS = frozenset({12, 13, 14})


def plural(n: int, one: str, few: str, many: str) -> str:
    """Форма слова для числа n: для 3 из «слайд, слайда, слайдов» — «слайда»."""
    m10, m100 = n % 10, n % 100
    if m10 == 1 and m100 != _TEEN_ONE:
        return one
    if m10 in _FEW_ENDINGS and m100 not in _FEW_TEENS:
        return few
    return many
