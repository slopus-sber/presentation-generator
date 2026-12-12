"""Обезличивание: персональные данные заменяются метками до любого обращения к LLM.

Детекторы — регулярные выражения для ФИО в форме «Фамилия И. О.», «И. О. Фамилия», «Фамилия Имя Отчество»,
телефонов, email, СНИЛС. Карта замен хранится в контексте проекта в зашифрованном виде
и применяется в обратную сторону перед показом пользователю.
"""

import re
from dataclasses import dataclass, field

_UP = "А-ЯЁ"
_LO = "а-яё"
_WORD = rf"[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?"
_SURNAME = _WORD
_NAME = _WORD
_PATR_END = r"(?:вич|вна|чна|ична|инична|оглы|кызы)"
_PATRONYMIC = rf"[{_UP}][{_LO}]+{_PATR_END}(?:а|у|ем|ом|е|ы|ой)?"
# Инициал: «И.», последний может быть без точки («Иванова И.И»), но не первая буква следующего слова.
_INITS = rf"[{_UP}]\.(?:\s?[{_UP}](?:\.|(?![{_LO}])))?"

PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("EMAIL", re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")),
    ("ТЕЛЕФОН", re.compile(r"(?<![\d+])(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]?\d{2}[\s-]?\d{2}(?![\d])")),
    ("СНИЛС", re.compile(r"(?<![\d-])\d{3}-\d{3}-\d{3}[\s-]\d{2}(?![\d-])")),
    ("СНИЛС", re.compile(r"(?<![\d])(?<!\d[.,])\d{11}(?!\d|[.,]\d)")),
    ("ТЕЛЕФОН", re.compile(r"(?<![\d.,-])\d{3}-\d{2}-\d{2}(?![\d-])")),  # местный: 312-00-07
    ("ФИО", re.compile(rf"\b{_SURNAME}\s+{_NAME}\s+{_PATRONYMIC}\b")),  # Фамилия Имя Отчество
    ("ФИО", re.compile(rf"\b{_NAME}\s+{_PATRONYMIC}\s+{_SURNAME}\b")),  # Имя Отчество Фамилия
    ("ФИО", re.compile(rf"\b{_NAME}\s+{_PATRONYMIC}\b")),  # Имя Отчество
]
# Инициалы рядом с фамилией. Обе формы ищутся вместе: в «Руководитель И. В. Смирнов» к инициалам
# относится фамилия справа, а в «Смирнов И. В. Благодарность…» — слева.
_SURNAME_INITS = re.compile(rf"\b(?P<s>{_SURNAME})\s{_INITS}")  # Фамилия И. О.
_INITS_SURNAME = re.compile(rf"[{_UP}]\.\s?(?:[{_UP}]\.\s?)?(?P<s>{_SURNAME})\b")  # И. О. Фамилия
_SURNAME_LIKE = re.compile(
    r"(?:ов|ев|ёв|ин|ын|ск|цк|ой|ая|ко|ук|юк|их|ых|ян|дзе|швили|ман|ер|ич|енко)(?:а|у|ым|ой|ом|е|ий|ая|ую|ого|ому)?$"
)

_PATR_RE = re.compile(rf"^[{_UP}][{_LO}]+{_PATR_END}")


def _parts(value: str) -> tuple[str | None, str, str, str]:
    """(фамилия, инициалы, пол m/f/?, форма) упоминания; форма: full | initials | named."""
    words = re.findall(_WORD, value)
    inits = re.findall(rf"[{_UP}](?=\.|\s|$)", re.sub(_WORD, " ", value))
    patr = next((i for i, w in enumerate(words) if _PATR_RE.match(w)), None)
    gender = "?"
    if patr is not None:
        p = words[patr].lower()
        gender = "f" if re.search(r"(?:вн|чн|кызы)", p) else "m"
    if patr is None:
        return (words[0] if words else None), "".join(inits), gender, "initials"
    if patr == 2:  # Фамилия Имя Отчество
        return words[0], words[1][0] + words[2][0], gender, "full"
    if patr == 1 and len(words) > 2:  # Имя Отчество Фамилия
        return words[2], words[0][0] + words[1][0], gender, "full"
    return None, words[0].lower() + words[1][:4].lower(), gender, "named"  # Имя Отчество без фамилии


def _stem(surname: str) -> str:
    return re.sub(r"(?:ой|ая|ую|ым|ом|ов|ова|ову|овой|ев|ева|ин|ина|ину|а|у|е|ы)$", "", surname.lower())[:6]


def _display_rank(value: str) -> tuple[int, int]:
    """Какую форму показывать на слайде: полное ФИО в именительном падеже, иначе самая короткая фамилия
    («Смирнов И. В.», а не «И. В. Смирнову»): метка встаёт в новый текст, где падеж неизвестен."""
    surname, _, _, form = _parts(value)
    nominative = bool(re.search(rf"[{_LO}]{_PATR_END}\b", value))
    return (2 if form == "full" and nominative else 1 if form == "full" else 0, -len(surname or value))


@dataclass
class PiiMap:
    by_label: dict[str, str] = field(default_factory=dict)  # [ФИО_1] → «Иванова М. П.»
    by_key: dict[str, str] = field(default_factory=dict)
    counters: dict[str, int] = field(default_factory=dict)

    def label_for(self, kind: str, value: str) -> str:
        if kind == "ФИО":
            return self._person_label(value)
        key = f"{kind}|{value.lower()}"
        if key not in self.by_key:
            self.by_key[key] = self._new_label(kind, value)
        return self.by_key[key]

    def _new_label(self, kind: str, value: str) -> str:
        self.counters[kind] = self.counters.get(kind, 0) + 1
        label = f"[{kind}_{self.counters[kind]}]"
        self.by_label[label] = value
        return label

    def _person_label(self, value: str) -> str:
        """Одно лицо — одна метка: склеиваются формы с той же основой фамилии и инициалами.
        Пол из отчества разделяет однофамильцев («Иванов Михаил Петрович» и «Иванова Мария Петровна»)."""
        surname, initials, gender, _ = _parts(value)
        base = f"ФИО|{_stem(surname) if surname else '~'}:{initials}"
        key = f"{base}:{gender}"
        label = self.by_key.get(key)
        if label is None:
            same = {k: v for k, v in self.by_key.items() if k.startswith(base + ":")}
            if gender == "?" and same:
                label = next(iter(same.values()))  # пол неизвестен — то же лицо, что уже встречалось
            elif f"{base}:?" in same:
                label = same[f"{base}:?"]  # раньше встречалось без пола — теперь он известен
            else:
                label = self._new_label("ФИО", value)
            self.by_key[key] = label
        if _display_rank(value) > _display_rank(self.by_label[label]):
            self.by_label[label] = value
        return label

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
        def repl(m: re.Match[str]) -> str:
            value = self.by_label.get(m.group(1), m.group(1))
            return value[:-1] + "." if value.endswith(".") and m.group(2) else value + m.group(2)

        # «[ФИО_1].» в конце предложения: точка инициала и точка предложения не дублируются.
        return re.sub(r"(\[[A-ZА-ЯЁ]+_\d+\])(\.?)", repl, text)


def _initials_spans(text: str) -> list[tuple[int, int]]:
    """Упоминания с инициалами без пересечений; при споре выигрывает вариант, где «фамилия» похожа на фамилию."""
    cands = [(m.start(), m.end(), bool(_SURNAME_LIKE.search(m.group("s").lower()))) for p in (_SURNAME_INITS, _INITS_SURNAME) for m in p.finditer(text)]
    cands.sort(key=lambda c: (not c[2], c[0]))  # сначала похожие на фамилию
    taken: list[tuple[int, int]] = []
    for start, end, _ in cands:
        if all(end <= a or start >= b for a, b in taken):
            taken.append((start, end))
    return sorted(taken)


def anonymize(text: str, pii: PiiMap) -> str:
    text = pii.hide_known(text)
    for kind, pattern in PATTERNS:
        text = pattern.sub(lambda m, k=kind: pii.label_for(k, m.group()), text)
    for start, end in reversed(_initials_spans(text)):
        text = text[:start] + pii.label_for("ФИО", text[start:end].rstrip()) + text[start + len(text[start:end].rstrip()) :]
    return text
