"""Обезличивание: персональные данные заменяются метками до любого обращения к LLM.

Детекторы — регулярные выражения для ФИО в форме «Фамилия И. О.», «И. О. Фамилия», «Фамилия Имя Отчество»,
телефонов, email, СНИЛС. Карта замен хранится в контексте проекта в зашифрованном виде
и применяется в обратную сторону перед показом пользователю.
"""

import re
from dataclasses import dataclass, field

_UP = "А-ЯЁ"
_LO = "а-яё"
_SURNAME = rf"[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?"
_INIT = rf"[{_UP}]\.\s?[{_UP}]\."
_PATRONYMIC = rf"[{_UP}][{_LO}]+(?:вич|вна|чна|ична|инична|оглы|кызы)(?:а|у|ем|ом|е|ы|ой)?"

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
    else:  # Фамилия Имя Отчество
        surname, initials = words[0], "".join(w[0] for w in words[1:3])
    stem = re.sub(rf"(?:ой|ая|ую|ым|ом|ов|ова|ову|овой|ев|ева|ин|ина|ину|ой|а|у|е|ы)$", "", surname.lower())
    return f"{stem[:6]}:{initials}"


@dataclass
class PiiMap:
    by_label: dict[str, str] = field(default_factory=dict)  # [ФИО_1] → «Иванова М. П.»
    by_key: dict[str, str] = field(default_factory=dict)
    counters: dict[str, int] = field(default_factory=dict)

    def label_for(self, kind: str, value: str) -> str:
        key = f"{kind}|{_person_key(value) if kind == 'ФИО' else value.lower()}"
        if key not in self.by_key:
            self.counters[kind] = self.counters.get(kind, 0) + 1
            label = f"[{kind}_{self.counters[kind]}]"
            self.by_key[key] = label
            self.by_label[label] = value
        return self.by_key[key]

    def to_dict(self) -> dict:
        return {"by_label": self.by_label, "by_key": self.by_key, "counters": self.counters}

    @classmethod
    def from_dict(cls, data: dict) -> "PiiMap":
        return cls(by_label=dict(data.get("by_label", {})), by_key=dict(data.get("by_key", {})), counters=dict(data.get("counters", {})))

    def hide_known(self, text: str) -> str:
        """Заменяет уже известные значения их метками (для текста, который вернулся из документа)."""
        for label, value in sorted(self.by_label.items(), key=lambda kv: -len(kv[1])):
            text = text.replace(value, label)
        return text

    def restore(self, text: str) -> str:
        return re.sub(r"\[[A-ZА-ЯЁ]+_\d+\]", lambda m: self.by_label.get(m.group(), m.group()), text)


def anonymize(text: str, pii: PiiMap) -> str:
    text = pii.hide_known(text)
    for kind, pattern in PATTERNS:
        text = pattern.sub(lambda m, k=kind: pii.label_for(k, m.group()), text)
    return text
