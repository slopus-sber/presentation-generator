"""Обезличивание: персональные данные заменяются метками до любого обращения к LLM.

Детекторы — регулярные выражения для ФИО в форме «Фамилия И. О.», «И. О. Фамилия»,
«Фамилия Имя Отчество», телефонов, email, СНИЛС. Карта замен хранится в контексте
проекта в зашифрованном виде и применяется в обратную сторону перед показом
пользователю.
"""

import re
from dataclasses import dataclass, field
from functools import partial
from typing import Any

_UP = "А-ЯЁ"
_LO = "а-яё"
_NB = rf"(?<![{_UP}{_LO}\w])"  # начало слова (\b не работает с дефисом в фамилии)
_NE = rf"(?![{_UP}{_LO}\w])"
_SURNAME = rf"[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?"
_NAME = rf"[{_UP}][{_LO}]+"
_INIT = rf"[{_UP}]\.\s?[{_UP}]\."
# Отчество в любом падеже: Иванович(а, у, ем), Ивановна(ы, е, ой), Ильич,
# Кузьминична; «оглы», «кызы» — отдельным словом.
_PATRONYMIC = (
    rf"(?:[{_UP}][{_LO}]*(?:вич|ич|вн|чн)[{_LO}]{{0,3}}"
    rf"|[{_UP}][{_LO}]+\s(?:оглы|кызы))"
)
# Фамилия с типичным окончанием — для форм без отчества («Иван Петров»,
# «Петров И.»), чтобы не ловить обычные слова.
_SURNAME_TYPED = (
    rf"[{_UP}][{_LO}]*(?:ов|ев|ёв|ин|ын|ск|цк|их|ых|ко|юк|ук|ян|дзе|швили)"
    rf"(?:[{_LO}]{{0,4}})(?:-[{_UP}][{_LO}]+)?"
)
# Частые русские имена (основа): «Анна», «Анны», «Анне» — основа и окончание.
_FIRST_NAMES = (
    "Александр|Алексе|Анатоли|Андре|Антон|Аркади|Артём|Артем|Борис|Вадим|"
    "Валентин|Валери|Василий|Васили|Виктор|Виталий|Витали|Владимир|"
    "Владислав|Вячеслав|Геннади|Георги|Григори|Даниил|Денис|Дмитри|Евгени|"
    "Егор|Иван|Игор|Илья|Иль|Кирилл|Константин|Леонид|Максим|Михаил|Никита|"
    "Никола|Олег|Павел|Павл|Пётр|Петр|Роман|Руслан|Серге|Станислав|Степан|"
    "Тимур|Фёдор|Федор|Юри|Ярослав|Александра|Алин|Алл|Анастаси|Ангелин|Анн|"
    "Валентин|Вер|Виктори|Галин|Дарь|Ев|Евгени|Екатерин|Елен|Елизавет|Жанн|"
    "Зо|Ирин|Кристин|Ксени|Лари|Лиди|Любов|Людмил|Мари|Марин|Маргарит|"
    "Надежд|Натали|Нин|Оксан|Ольг|Полин|Светлан|Софь|Софи|Тамар|Татьян|"
    "Ульян|Юли|Яна|Ян"
)
_FIRST = rf"(?:{_FIRST_NAMES})[{_LO}]{{0,3}}"

PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("EMAIL", re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")),
    # Документы — только с ключевым словом: иначе любое длинное число — «номер».
    (
        "СНИЛС",
        re.compile(r"(?i)СНИЛС[:\s№]*\d{3}[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{2}(?!\d)"),
    ),
    ("СНИЛС", re.compile(r"(?<![\d\w])\d{3}-\d{3}-\d{3}[\s-]\d{2}(?!\d)")),
    (
        "ПАСПОРТ",
        re.compile(r"(?i)паспорт\w*[^\d\n]{0,20}\d{2}\s?\d{2}\s?№?\s?\d{6}(?!\d)"),
    ),
    ("ИНН", re.compile(r"ИНН[:\s№]*\d{10}(?:\d{2})?(?!\d)")),
    # Телефоны: с кодом страны, с кодом города в скобках, местные «312-00-01».
    # Не внутри других чисел.
    (
        "ТЕЛЕФОН",
        re.compile(
            r"(?<![\d\w])(?:\+7|8|7)[\s-]*\(?\d{3,5}\)?[\s-]*\d{1,3}(?:[\s-]?\d{2}){2}(?!\d)"
        ),
    ),
    ("ТЕЛЕФОН", re.compile(r"(?<![\d\w])\(\d{3,5}\)\s*\d{1,3}(?:-?\d{2}){2}(?!\d)")),
    ("ТЕЛЕФОН", re.compile(r"(?<![\d\w.,])\d{3}-\d{2}-\d{2}(?![\d-])")),
    ("ФИО", re.compile(rf"{_NB}{_SURNAME}\s+{_NAME}\s+{_PATRONYMIC}{_NE}")),
    ("ФИО", re.compile(rf"{_NB}{_NAME}\s+{_PATRONYMIC}\s+{_SURNAME_TYPED}{_NE}")),
    # ФИО заглавными буквами
    (
        "ФИО",
        re.compile(
            rf"{_NB}[{_UP}]{{2,}}(?:-[{_UP}]{{2,}})?\s+[{_UP}]{{2,}}"
            rf"\s+[{_UP}]*(?:ВИЧ|ИЧ|ВН|ЧН)[{_UP}]{{0,3}}{_NE}"
        ),
    ),
    ("ФИО", re.compile(rf"{_NB}{_SURNAME}\s?{_INIT}")),
    ("ФИО", re.compile(rf"{_INIT}\s?{_SURNAME}{_NE}")),
    ("ФИО", re.compile(rf"{_NB}{_SURNAME_TYPED}\s[{_UP}]\.(?!\s?[{_UP}]\.)")),
    ("ФИО", re.compile(rf"{_NB}[{_UP}]\.\s?{_SURNAME_TYPED}{_NE}")),
    ("ФИО", re.compile(rf"{_NB}{_FIRST}\s+{_SURNAME_TYPED}{_NE}")),
    ("ФИО", re.compile(rf"{_NB}{_SURNAME_TYPED}\s+{_FIRST}{_NE}")),
]


def _person_key(value: str) -> str:
    """Ключ склейки упоминаний одного человека: фамилия как написана + инициалы.

    «Иванова Мария Петровна» и «М. П. Иванова» — одна метка. Фамилию не сводим
    к основе: «Сидоров А. Б.» и «Сидорова А. Б.» — разные люди.
    """
    words = re.findall(rf"[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?", value)
    inits = re.findall(rf"[{_UP}](?=\.)", value)
    if not words:
        return re.sub(r"\s+", "", value)
    if inits:
        return f"{words[0].lower()}:{''.join(inits)}"
    return f"{words[0].lower()}:{''.join(w[0] for w in words[1:3])}"


@dataclass
class PiiMap:
    """Карта замен: метка ↔ исходное значение, одна метка на одного человека."""

    # [ФИО_1] → «Иванова М. П.»
    by_label: dict[str, str] = field(default_factory=dict)
    by_key: dict[str, str] = field(default_factory=dict)
    counters: dict[str, int] = field(default_factory=dict)

    def label_for(self, kind: str, value: str) -> str:
        """Метка значения; упоминания одного человека получают одну метку."""
        key = f"{kind}|{_person_key(value) if kind == 'ФИО' else value.lower()}"
        if key not in self.by_key:
            self.counters[kind] = self.counters.get(kind, 0) + 1
            label = f"[{kind}_{self.counters[kind]}]"
            self.by_key[key] = label
            self.by_label[label] = value
        return self.by_key[key]

    def to_dict(self) -> dict[str, Any]:
        """Карта для сохранения в контексте проекта."""
        return {
            "by_label": self.by_label,
            "by_key": self.by_key,
            "counters": self.counters,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PiiMap":
        """Карта из сохранённого вида."""
        return cls(
            by_label=dict(data.get("by_label", {})),
            by_key=dict(data.get("by_key", {})),
            counters=dict(data.get("counters", {})),
        )

    def hide_known(self, text: str) -> str:
        """Заменяет уже известные значения их метками.

        Нужно для текста, который вернулся из документа.
        """
        for label, value in sorted(self.by_label.items(), key=lambda kv: -len(kv[1])):
            text = text.replace(value, label)
        return text

    def restore(self, text: str) -> str:
        """Возвращает исходные значения на место меток; чужие метки остаются."""
        return re.sub(r"\[[A-ZА-ЯЁ]+_\d+\]", self._value_of, text)

    def _value_of(self, m: re.Match[str]) -> str:
        """Исходное значение для найденной метки."""
        return self.by_label.get(m.group(), m.group())


def _label(pii: PiiMap, kind: str, m: re.Match[str]) -> str:
    """Метка для найденного значения вида kind."""
    return pii.label_for(kind, m.group())


def anonymize(text: str, pii: PiiMap) -> str:
    """Текст с метками вместо ФИО и контактов; карта пополняется."""
    text = pii.hide_known(text)
    for kind, pattern in PATTERNS:
        text = pattern.sub(partial(_label, pii, kind), text)
    return text
