"""Обезличивание: персональные данные заменяются метками до любого обращения к LLM.

Детекторы — регулярные выражения для ФИО в форме «Фамилия И. О.», «И. О. Фамилия»,
«Фамилия Имя Отчество», «Имя Отчество Фамилия», «Имя Фамилия», телефонов, email,
СНИЛС, паспорта, ИНН, даты рождения и домашнего адреса. Фамилия человека, уже
найденного в полной форме, скрывается и там, где она написана одна. Карта замен
хранится в контексте проекта в зашифрованном виде и применяется в обратную сторону
перед показом пользователю.
"""

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import partial
from typing import Any

from pg_core.factcheck import common_like, norm_word, sentence_start, surname_shape

_UP = "А-ЯЁ"
_LO = "а-яё"
# Начало слова: \b не работает с дефисом в фамилии.
_NB = rf"(?<![{_UP}{_LO}\w])"
_NE = rf"(?![{_UP}{_LO}\w])"
_SURNAME = rf"[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?"
_NAME = rf"[{_UP}][{_LO}]+"
_INIT = rf"[{_UP}]\.\s?[{_UP}]\."
# Метка телефона: у телефонов три шаблона.
_PHONE = "ТЕЛЕФОН"
_BIRTH = "РОЖДЕНИЕ"
_SCHOOL = "ШКОЛА"
# Начало метки человека: «[ФИО_1]».
_PERSON_LABEL = "[ФИО_"
# Отчество в любом падеже: Иванович(а, у, ем), Ивановна(ы, е, ой), Ильич,
# Кузьминична; «оглы», «кызы» — отдельным словом. Женское — только -овн/-евн/-ичн:
# с любым «вн» отчеством считались «Главное», «Основная».
_PATRONYMIC = (
    rf"(?:[{_UP}][{_LO}]*(?:вич|ич|овн|евн|ичн)[{_LO}]{{0,3}}"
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
    "Ульян|Юли|Яна|Ян|"
    # Имена, частые в Свердловской области, и формы с мягким знаком
    "Наталь|Аксинь|Агат|Аделин|Айгул|Алевтин|Алён|Ален|Алис|Алсу|"
    "Альбин|Амин|Анжел|Антонин|Арин|Асел|Варвар|Василис|Венер|Вероник|"
    "Владислав|Гульнар|Гузел|Диан|Дарин|Злат|Зарин|Зульфи|Инн|Карин|Кира|Лейл|"
    "Лиан|Лили|Луиз|Майя|Милан|Милен|Мирослав|Нелли|Регин|Рената|Рит|Роз|"
    "Сабин|Снежан|Стефани|Таиси|Фатим|Эвелин|Элеонор|Элин|Эльвир|Эльмир|Эмили|"
    "Ясмин|Айдар|Азат|Айрат|Альберт|Арсени|Арслан|Богдан|Булат|Глеб|Давид|Данил|"
    "Динар|Захар|Ильдар|Ильнур|Ильяс|Камил|Лев|Льв|Марат|Марк|Матве|Назар|Платон|"
    "Радик|Рамил|Ренат|Ринат|Рустам|Савели|Святослав|Семён|Семен|Тимофе|Филипп|"
    "Эдуард|Эльдар|Эмил|Яков|Всеволод|Герман|Ефим|Игнат|Мирон|Прохор|Тагир|Фарид|"
    "Шамил|Рафаэл|Рашид|Салават|Эрик|Ахмед|Магомед|Алишер"
)
_FIRST = rf"(?:{_FIRST_NAMES})[{_LO}]{{0,3}}"

# Метки мест в PATTERNS, где выполняются особые проходы: полные ФИО с отчеством
# и упоминания с инициалами. Выражения разные: re кэширует одинаковые, и проверка
# «is» перепутала бы метки.
_FULL_NAMES_PASS = re.compile(r"[^\s\S]full-names")
_INITIALS_PASS = re.compile(r"[^\s\S]initials")

# Тип учреждения сокращением: МАОУ, МБДОУ, ГАПОУ СО, МАУ ДО и т. п.
_ORG_ABBR = (
    r"(?:М[АБК]?(?:Д|Н)?ОУ|Г[АБК](?:П|Н)?ОУ|ЧОУ|НОУ|АНО|М[АБК]?У\s?ДО|"
    r"М[АБК]ОУ\s?ДО|Г[АБ]У\s?ДО)(?:\s?СО)?"
)
# Тип учреждения словами в любом падеже.
_ORG_WORDS = (
    r"(?:(?:средн|основн|начальн)\w*\s+общеобразовательн\w*\s+школ\w*"
    r"|школ\w*|гимнази\w*|лице[йяюе]\w*|детск\w*\s+сад\w*|д/с|кадетск\w*\s+корпус\w*"
    r"|колледж\w*|техникум\w*|СОШ|ООШ|НОШ|ДОУ|ДЮСШ|ЦДТ|ДДТ|ЦО)"
)
_ORG_NUMBER = r"№\s?\d+[а-яА-Я]?"
_ORG_QUOTED = r"(?:«[^»\n]{2,100}»|\"[^\"\n]{2,100}\")"
# «имени А. С. Пушкина», «им. Героя Советского Союза Н. И. Кузнецова».
_ORG_NAMED = (
    rf"(?:\s+(?:имени|им\.)\s+(?:[{_UP}][{_LO}]+\s+){{0,4}}?"
    rf"(?:[{_UP}]\.\s?){{1,2}}\s?[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?)?"
)
_SCHOOL_ABBR_RE = re.compile(
    rf"(?<![\w]){_ORG_ABBR}\s+(?:{_ORG_QUOTED}(?:\s*{_ORG_NUMBER})?"
    rf"|(?:{_ORG_WORDS}\s*)?(?:{_ORG_WORDS}\s*)?{_ORG_NUMBER}(?:\s*{_ORG_QUOTED})?)"
    rf"{_ORG_NAMED}",
)
_SCHOOL_NUMBER_RE = re.compile(
    rf"(?i:(?<![\w]){_ORG_WORDS})\s*{_ORG_NUMBER}(?:\s*{_ORG_QUOTED})?{_ORG_NAMED}"
)
_SCHOOL_QUOTED_RE = re.compile(
    rf"(?i:(?<![\w])(?:школ\w*|гимнази\w*|лице[йяюе]\w*|колледж\w*|техникум\w*"
    rf"|детск\w*\s+сад\w*))\s+{_ORG_QUOTED}{_ORG_NAMED}"
)
# Дата рождения рядом с ФИО без слова-ключа: строка таблицы «[ФИО_1] | 12.05.1985».
# Дата старше _ADULT_YEARS лет в той же строке, что и человек, — дата рождения.
_BIRTH_NEAR_NAME_RE = re.compile(
    r"(?<![\d.])(?:\d{1,2}\.\d{1,2}\.(?:19\d\d|20[01]\d)"
    r"|\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября"
    r"|октября|ноября|декабря)\s+(?:19\d\d|20[01]\d))(?:\s?г\.)?(?![\d])"
)

PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("EMAIL", re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")),
    # Документы — только с ключевым словом: иначе любое длинное число — «номер».
    (
        "СНИЛС",
        re.compile(r"(?i)СНИЛС[:\s№]*\d{3}[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{2}(?!\d)"),
    ),
    ("СНИЛС", re.compile(r"(?<!\w)\d{3}-\d{3}-\d{3}[\s-]\d{2}(?!\d)")),
    # Дата рождения — только со словом-ключом; само слово остаётся (группа v).
    (
        _BIRTH,
        re.compile(
            r"(?i)(?:дат[аеыу]\s+рождения|д\.\s?р\.|родил(?:ся|ась))[:\s]*"
            r"(?P<v>\d{1,2}\.\d{1,2}\.\d{2,4}|\d{1,2}\s+[а-яё]+\s+\d{4}(?:\s?г\.)?)"
        ),
    ),
    # «12.05.1985 г. р.», «1985 г.р.», «1985 года рождения», «родилась в 1985 году».
    (
        _BIRTH,
        re.compile(r"(?<![\w.])(?:\d{1,2}\.\d{1,2}\.)?\d{4}\s?(?:г\.\s?р\.|гр\.)"),
    ),
    (
        _BIRTH,
        re.compile(
            r"(?i)(?<![\w.])(?P<v>(?:\d{1,2}\.\d{1,2}\.\d{2,4}|\d{1,2}\s+[а-яё]+\s+\d{4}"
            r"|\d{4}))\s+(?:года?|г\.)\s+рождения"
        ),
    ),
    (
        _BIRTH,
        re.compile(
            r"(?i)(?:родил(?:ся|ась)|дата\s+рожд\.?|д\.\s?р\.?)[:\s]+(?:в\s+)?"
            r"(?P<v>\d{4})(?:\s?(?:году|г\.))"
        ),
    ),
    # Домашний адрес: улица, дом и квартира. Адреса школ без квартиры не трогаем.
    (
        "АДРЕС",
        re.compile(
            r"(?i)(?:ул\.|улиц[аеы]|пр-т|просп\.|проспект|пер\.|переул[оке]к|"
            r"б-р|бульвар|ш\.|шоссе)\s*[А-ЯЁ0-9][^,\n]{1,40},\s*(?:д\.|дом)\s*"
            r"\d+[а-яё]?(?:\s*[/к]\s*\d+)?,?\s*(?:кв\.|квартира)\s*\d+"
        ),
    ),
    (
        "ПАСПОРТ",
        re.compile(r"(?i)паспорт\w*[^\d\n]{0,20}\d{2}\s?\d{2}\s?№?\s?\d{6}(?!\d)"),
    ),
    ("ИНН", re.compile(r"ИНН[:\s№]*\d{10}(?:\d{2})?(?!\d)")),
    # Телефоны: с кодом страны, с кодом города в скобках, местные «312-00-01».
    # Не внутри других чисел.
    (
        _PHONE,
        re.compile(
            r"(?<!\w)(?:\+7|8|7)[\s-]*\(?\d{3,5}\)?[\s-]*\d{1,3}(?:[\s-]?\d{2}){2}(?!\d)"
        ),
    ),
    (_PHONE, re.compile(r"(?<!\w)\(\d{3,5}\)\s*\d{1,3}(?:-?\d{2}){2}(?!\d)")),
    (_PHONE, re.compile(r"(?<![\w.,])\d{3}-\d{2}-\d{2}(?![\d-])")),
    # Наименования образовательных организаций (требование юридической службы):
    # «МАОУ СОШ № 5», «гимназия № 9 имени А. С. Пушкина», «лицей «Созвездие»».
    # Скрываются раньше ФИО, чтобы «имени А. С. Пушкина» вошло в ту же метку.
    (_SCHOOL, _SCHOOL_ABBR_RE),
    (_SCHOOL, _SCHOOL_NUMBER_RE),
    (_SCHOOL, _SCHOOL_QUOTED_RE),
    # «Фамилия Имя Отчество», «Имя Отчество Фамилия», «Имя Отчество» — особым
    # проходом, см. _full_name_spans.
    ("ФИО", _FULL_NAMES_PASS),
    # ФИО заглавными буквами
    (
        "ФИО",
        re.compile(
            rf"{_NB}[{_UP}]{{2,}}(?:-[{_UP}]{{2,}})?\s+[{_UP}]{{2,}}"
            rf"\s+[{_UP}]*(?:ВИЧ|ИЧ|ВН|ЧН)[{_UP}]{{0,3}}{_NE}"
        ),
    ),
    # «Фамилия И. О.» и «И. О. Фамилия» — особым проходом, см. _initials_spans.
    ("ФИО", _INITIALS_PASS),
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


@dataclass(slots=True)
class PiiMap:
    """Карта замен: метка ↔ исходное значение, одна метка на одного человека."""

    # [ФИО_1] → «Иванова М. П.»
    by_label: dict[str, str] = field(default_factory=dict)
    by_key: dict[str, str] = field(default_factory=dict)
    counters: dict[str, int] = field(default_factory=dict)
    # Словоформы материалов, написанные со строчной (norm_word): по ним слово
    # с заглавной в начале фразы отличается от одиночной фамилии.
    common: set[str] = field(default_factory=set)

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
            "common": sorted(self.common),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PiiMap":
        """Карта из сохранённого вида."""
        return cls(
            by_label=dict(data.get("by_label", {})),
            by_key=dict(data.get("by_key", {})),
            counters=dict(data.get("counters", {})),
            common=set(data.get("common", [])),
        )

    def hide_known(self, text: str) -> str:
        """Заменяет уже известные значения их метками.

        Нужно для текста, который вернулся из документа.
        """
        for label, value in sorted(self.by_label.items(), key=lambda kv: -len(kv[1])):
            # Только целым словом: «Ким» не должен задеть «Кимберли».
            text = re.sub(rf"(?<!\w){re.escape(value)}(?!\w)", label, text)
        return text

    def restore(self, text: str) -> str:
        """Возвращает исходные значения на место меток; чужие метки остаются."""
        return re.sub(r"\[[A-ZА-ЯЁ]+_\d+\]", self._value_of, text)

    def _value_of(self, m: re.Match[str]) -> str:
        """Исходное значение для найденной метки."""
        return self.by_label.get(m.group(), m.group())


def _label(pii: PiiMap, kind: str, m: re.Match[str]) -> str:
    """Метка для найденного значения вида kind.

    Есть группа v — скрывается только она, слово-ключ остаётся в тексте.
    """
    if "v" not in m.re.groupindex:
        return pii.label_for(kind, m.group())
    whole, (start, end) = m.group(), m.span("v")
    head, tail = whole[: start - m.start()], whole[end - m.start() :]
    return head + pii.label_for(kind, m.group("v")) + tail


# Слова перед «Имя Отчество», которые не фамилия: обращения, должности.
_NOT_SURNAME = frozenset(
    [
        "уважаемый",
        "уважаемая",
        "уважаемые",
        "глубокоуважаемый",
        "глубокоуважаемая",
        "дорогой",
        "дорогая",
        "дорогие",
        "директор",
        "директора",
        "министр",
        "министра",
        "учитель",
        "учителя",
        "педагог",
        "заместитель",
        "председатель",
        "руководитель",
        "начальник",
        "ректор",
        "губернатор",
        "глава",
        "победитель",
        "победительница",
        "призёр",
        "призер",
        "ученик",
        "ученица",
        "студент",
        "студентка",
        "выпускник",
        "выпускница",
        "наставник",
        "куратор",
        "методист",
        "автор",
        "докладчик",
        "спикер",
        "эксперт",
        "господин",
        "госпожа",
        "коллега",
        "коллеги",
        "спасибо",
        "слово",
        # Прилагательные на -ых, -их с заглавной в названиях: «Движение Первых».
        "первых",
        "лучших",
        "новых",
    ]
)
# Глагол в начале фразы: «Выступила», «Поздравляем», «Отметил».
_VERB_END = re.compile(r"(?:ла|ли|ло|ал|ил|ел|ял|ем|им|ет|ит|ют|ят|ут)$")
_VERB_MIN = 5
_NAME_PATR = re.compile(rf"{_NB}{_NAME}\s+{_PATRONYMIC}{_NE}")
_WORD_BEFORE = re.compile(rf"{_NB}({_SURNAME})\s+$")
_WORD_AFTER = re.compile(rf"\s+({_SURNAME}){_NE}")


def _surname_like(word: str) -> bool:
    """Слово рядом с «Имя Отчество» может быть фамилией."""
    low = word.lower()
    if low in _NOT_SURNAME:
        return False
    return len(word) < _VERB_MIN or not _VERB_END.search(low)


def _full_name_spans(text: str) -> list[tuple[int, int]]:
    """Полные ФИО с отчеством: ядро «Имя Отчество» и фамилия рядом.

    Фамилия с типичным окончанием перед ядром или после него выигрывает: в
    «Выступила Елена Викторовна Смирнова» фамилия — «Смирнова», а не первое
    слово фразы. Глагол или обращение перед ядром остаются в тексте.
    """
    spans: list[tuple[int, int]] = []
    for m in _NAME_PATR.finditer(text):
        start, end = m.span()
        if spans and start < spans[-1][1]:
            continue
        before = _WORD_BEFORE.search(text, max(0, start - 40), start)
        after = _WORD_AFTER.match(text, end)
        prev = before.group(1) if before else ""
        nxt = after.group(1) if after else ""
        if before and _SURNAME_LIKE.fullmatch(prev):
            start = before.start(1)
        elif after and _surname_like(nxt):
            end = after.end(1)
        elif before and _surname_like(prev):
            start = before.start(1)
        spans.append((start, end))
    return spans


# «Фамилия И. О.» и «И. О. Фамилия». Ищутся вместе: в «Директор И. В. Смирнов»
# первый шаблон принял бы за фамилию «Директор», и настоящая фамилия ушла бы в LLM.
_SURNAME_INITS = re.compile(rf"{_NB}(?P<s>{_SURNAME})\s?{_INIT}")
_INITS_SURNAME = re.compile(rf"{_INIT}\s?(?P<s>{_SURNAME}){_NE}")
_SURNAME_LIKE = re.compile(_SURNAME_TYPED)


def _initials_spans(text: str) -> list[tuple[int, int]]:
    """Упоминания с инициалами без пересечений.

    При споре выигрывает вариант, где слово рядом с инициалами похоже на фамилию.
    """
    cands = [
        (m.start(), m.end(), _SURNAME_LIKE.fullmatch(m.group("s")) is not None)
        for p in (_SURNAME_INITS, _INITS_SURNAME)
        for m in p.finditer(text)
    ]
    cands.sort(key=lambda c: (not c[2], c[0]))
    taken: list[tuple[int, int]] = []
    for start, end, _ in cands:
        if all(end <= a or start >= b for a, b in taken):
            taken.append((start, end))
    return sorted(taken)


def anonymize(text: str, pii: PiiMap) -> str:
    """Текст с метками вместо ФИО и контактов; карта пополняется.

    Повторный вызов на уже обезличенном тексте безопасен: так скрываются фамилии,
    которые встретились раньше полного ФИО (например, в другом файле).
    """
    text = pii.hide_known(text)
    for kind, pattern in PATTERNS:
        if pattern is _INITIALS_PASS:
            text = _hide_spans(text, pii, _initials_spans(text))
        elif pattern is _FULL_NAMES_PASS:
            text = _hide_spans(text, pii, _full_name_spans(text))
        else:
            text = pattern.sub(partial(_label, pii, kind), text)
    text = _hide_lone_surnames(_hide_surnames(text, pii), pii)
    return _hide_birth_near_names(text, pii)


# Метки, которые возвращаются на слайд настоящими значениями: ФИО и названия
# учреждений. Контакты, документы и даты рождения на слайд не выносятся.
SLIDE_LABELS = (_PERSON_LABEL, f"[{_SCHOOL}_")


def _hide_birth_near_names(text: str, pii: PiiMap) -> str:
    """Дата рождения без слова-ключа: старая дата в одной строке с человеком."""

    def hide(m: re.Match[str]) -> str:
        """Метка вместо найденной даты рождения."""
        return pii.label_for(_BIRTH, m.group())

    return "\n".join(
        _BIRTH_NEAR_NAME_RE.sub(hide, line) if _PERSON_LABEL in line else line
        for line in text.split("\n")
    )


def anonymize_all(
    texts: Sequence[str], pii: PiiMap, known: Sequence[str] = ()
) -> list[str]:
    """Обезличивает несколько текстов одного проекта.

    known — имена, известные заранее (докладчик из формы): их фамилии скрываются
    во всех текстах. Второй проход скрывает фамилию, написанную в первом тексте
    одной, если полностью человек назван только в следующем.
    """
    pii.common |= {
        norm_word(m.group())
        for t in texts
        for m in _WORD_RE.finditer(t)
        if m.group()[:1].islower()
    }
    for name in known:
        anonymize(name, pii)
    first = [anonymize(t, pii) for t in texts]
    return [anonymize(t, pii) for t in first]


def _hide_spans(text: str, pii: PiiMap, spans: list[tuple[int, int]]) -> str:
    """Заменяет найденные упоминания ФИО метками по порядку в тексте."""
    parts: list[str] = []
    pos = 0
    for start, end in spans:
        parts += [text[pos:start], pii.label_for("ФИО", text[start:end])]
        pos = end
    return "".join([*parts, text[pos:]])


# Основа фамилии: «Иванов», «Иванова», «Ивановой» → «Иванов».
_STEM = re.compile(r"^(.+?(?:ов|ев|ёв|ин|ын|ск|цк))[а-яё]{0,3}$")
# «Ким», «Пак» — короче трёх букв фамилию со словом не различить.
_MIN_SURNAME = 3
# Фамилия и ещё хотя бы имя или инициал: одно слово — не полная форма.
_MIN_PARTS = 2
_GIVEN = re.compile(rf"(?:{_FIRST_NAMES})[{_LO}]{{0,3}}")
_PATRONYMIC_RE = re.compile(_PATRONYMIC)


def _surnames(pii: PiiMap) -> set[str]:
    """Фамилии людей, найденных в полной форме: с именем, отчеством или инициалами."""
    out: set[str] = set()
    for label, value in pii.by_label.items():
        if not label.startswith(_PERSON_LABEL):
            continue
        words = re.findall(rf"[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?", value)
        inits = re.findall(rf"[{_UP}]\.", value)
        if len(words) + len(inits) < _MIN_PARTS:
            continue
        surname = _pick_surname([w for w in words if not _PATRONYMIC_RE.fullmatch(w)])
        if surname and len(surname) >= _MIN_SURNAME:
            out.add(surname)
    return out


def _pick_surname(words: list[str]) -> str | None:
    """Какое слово полного ФИО — фамилия; None, если не понять.

    «Иванова» похожа и на имя («Иван…»), поэтому сначала смотрим на окончание
    фамилии, а словарь имён лишь отсеивает спорные слова.
    """
    if len(words) == 1:
        return words[0]
    typed = [w for w in words if _SURNAME_LIKE.fullmatch(w)]
    not_given = [w for w in words if not _GIVEN.fullmatch(w)]
    for group in ([w for w in typed if w in not_given], not_given, typed):
        if len(group) == 1:
            return group[0]
    return None


def _hide_surnames(text: str, pii: PiiMap) -> str:
    """Фамилия уже найденного человека, написанная одна: «Иванова отметила…».

    Каждая форма получает свою метку и при показе возвращается как была написана.
    """
    stems = {m.group(1) if (m := _STEM.match(s)) else s for s in _surnames(pii)}
    if not stems:
        return text
    words = "|".join(re.escape(s) for s in sorted(stems, key=len, reverse=True))
    pattern = re.compile(rf"{_NB}(?:{words})[{_LO}]{{0,3}}{_NE}")
    return pattern.sub(partial(_label, pii, "ФИО"), text)


_WORD_RE = re.compile(rf"[{_UP}{_LO}]+")
_CAP_WORD_RE = re.compile(rf"{_NB}[{_UP}][{_LO}]+(?:-[{_UP}][{_LO}]+)?{_NE}")
_PLACE_BEFORE_RE = re.compile(
    r"(?i)(?<![а-яё])(?:ул\.|улиц\w*|просп\w*|пр-т|пер\.|переул\w*|бульвар\w*|б-р"
    r"|площад\w*|пл\.|наб\.|набережн\w*|шоссе|имени|им\.|г\.|город\w*|пос\.|посёл\w*"
    r"|посел\w*|с\.|сел[оеау]|деревн\w*|район\w*)\s*$"
)


def _hide_lone_surnames(text: str, pii: PiiMap) -> str:
    """Одиночная фамилия без имени и инициалов: «выступили Орлова, Синицын и Крылова».

    Внутри фразы скрывается каждое слово с заглавной, похожее на фамилию. В начале
    фразы — только если оно не похоже на обычное слово материалов («Участников»
    при «участие»): с заглавной там пишется любое слово.
    """
    common = sorted(pii.common)

    def hide(m: re.Match[str]) -> str:
        """Метка вместо слова, похожего на фамилию; остальные слова — как есть."""
        word = m.group()
        keep = (
            word.lower() in _NOT_SURNAME
            or not surname_shape(word)
            # «улица Ленина», «г. Серов», «имени Пушкина» — название, а не человек.
            or _PLACE_BEFORE_RE.search(text, 0, m.start()) is not None
            # Без словаря материалов слово в начале фразы не отличить от обычного.
            or (
                sentence_start(text, m.start())
                and (not common or common_like(word, common))
            )
        )
        return word if keep else pii.label_for("ФИО", word)

    return _CAP_WORD_RE.sub(hide, text)
