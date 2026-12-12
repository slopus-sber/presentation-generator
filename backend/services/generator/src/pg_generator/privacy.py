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
_SURNAME = rf"[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?"
_INIT = rf"[{_UP}]\.\s?[{_UP}]\."
_PATRONYMIC = (
    rf"[{_UP}][{_LO}]+(?:вич|вна|чна|ична|инична|оглы|кызы)(?:а|у|ем|ом|е|ы|ой)?"
)

PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("EMAIL", re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")),
    ("ТЕЛЕФОН", re.compile(r"(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]?\d{2}[\s-]?\d{2}")),
    ("СНИЛС", re.compile(r"\b\d{3}-\d{3}-\d{3}[\s-]\d{2}\b")),
    ("ФИО", re.compile(rf"\b{_SURNAME}\s+[{_UP}][{_LO}]+\s+{_PATRONYMIC}\b")),
    ("ФИО", re.compile(rf"\b{_SURNAME}\s{_INIT}")),
    ("ФИО", re.compile(rf"{_INIT}\s?{_SURNAME}\b")),
]


def _person_key(value: str) -> str:
    """Ключ склейки упоминаний одного человека: основа фамилии + инициалы."""
    words = re.findall(rf"[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?", value)
    inits = re.findall(rf"[{_UP}](?=\.)", value)
    if not words:
        return value
    if inits:
        surname = words[0]
        initials = "".join(inits)
    else:
        # Фамилия Имя Отчество.
        surname, initials = words[0], "".join(w[0] for w in words[1:3])
    stem = re.sub(
        r"(?:ой|ая|ую|ым|ом|ов|ова|ову|овой|ев|ева|ин|ина|ину|а|у|е|ы)$",
        "",
        surname.lower(),
    )
    return f"{stem[:6]}:{initials}"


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
