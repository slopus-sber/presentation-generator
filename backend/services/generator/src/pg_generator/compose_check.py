"""Проверка ответа модели: метки фактов, пункты, таблицы, цифры для диаграмм."""

import re
from typing import Any

from pg_core.models import (
    DeckMode,
    Fact,
    Item,
    Segment,
    SlideKind,
)
from pg_core.numbers import DIGIT_RE, NUMBER_RE, parse_value, split_value, unit_key

from .compose_rules import (
    _AUTOFIX_MIN_DIGITS,
    _DASH,
    _UNIT_AFTER_REF_RE,
    PII_RE,
    SPECS,
    WORD_RE,
    CaseFixer,
    _cap,
    _stems,
    glued_key,
    glued_words,
    is_glued,
)
from .facts import FACT_TOKEN_RE, normalize_refs, strip_marks
from .pptx_extra import blocks_fit, table_fits
from .privacy import SLIDE_LABELS, PiiMap


class Checker:
    """Разбор строк из ответа LLM в сегменты с проверкой цифр и меток ПДн."""

    def __init__(
        self,
        facts: dict[str, Fact],
        pii: PiiMap,
        mode: DeckMode,
        allowed_numbers: set[str] | None = None,
        source: str = "",
    ) -> None:
        """Готовит проверку.

        allowed_numbers — цифры, вписанные пользователем; source — текст
        источника, из него берутся допустимые обозначения вроде «3D».
        """
        self.facts = facts
        self.pii = pii
        self.mode = mode
        self.allowed = allowed_numbers or set()
        # Обозначения вроде «3D» берём из текста доклада без меток «⟦F-n⟧»:
        # иначе «F-13» считалось бы допустимым обозначением и попадало на слайд.
        self.glued = {glued_key(w) for w in glued_words(strip_marks(source))}
        self.glued |= self.allowed
        self.errors: list[str] = []
        # Замечания без потери содержания (слишком длинный текст): по ним
        # модель переделывает слайд, но пункт остаётся, даже если не исправит.
        self.soft: list[str] = []
        # Номера слайдов с ошибками; 0 — название презентации.
        self.bad: set[int] = set()
        self._by_raw: dict[str, list[str]] = {}
        for f in facts.values():
            self._by_raw.setdefault(canon(f.raw), []).append(f.id)
        self.case = CaseFixer(source)

    def _dedupe(self, text: str) -> str:
        """Убирает число, которое модель написала рядом со ссылкой на него же.

        «в 9 {F-26}» и «{F-26} {F-26}» дали бы на слайде «в 9 9».
        """

        def keep_ref(m: re.Match[str]) -> str:
            """Число рядом с меткой совпадает с фактом — оставляет одну метку."""
            fid = m.group("fid")
            fact = self.facts.get(fid)
            if fact is not None and canon(m.group("num")) == canon(fact.raw):
                return f"{{{fid}}}"
            return m.group()

        def drop_unit(m: re.Match[str]) -> str:
            """Убирает единицу после метки, если она уже есть в факте."""
            # «{F-3} тыс.» при факте «250 тыс.» дало бы «250 тыс. тыс.».
            fact = self.facts.get(m.group("fid"))
            unit = unit_key(f"1 {m.group('unit')}")
            if fact is not None and unit and unit_key(fact.raw) == unit:
                return f"{{{m.group('fid')}}}"
            return m.group()

        number = NUMBER_RE.pattern
        before = rf"(?P<num>{number})[\s\u00a0]*\{{(?P<fid>F-\d+)\}}"
        after = rf"\{{(?P<fid>F-\d+)\}}[\s\u00a0]*(?P<num>{number})"
        text = re.sub(before, keep_ref, text)
        text = re.sub(after, keep_ref, text)
        text = _UNIT_AFTER_REF_RE.sub(drop_unit, text)
        return re.sub(r"\{(F-\d+)\}(?:\s*\{\1\})+", r"{\1}", text)

    def _autofix(self, text: str) -> str:
        """Число, написанное моделью вручную, заменяем ссылкой на однозначный факт."""
        text = self._dedupe(text)
        words = _stems(FACT_TOKEN_RE.sub(" ", text))

        def repl(m: re.Match[str]) -> str:
            """Заменяет число из доклада меткой его факта."""
            raw = norm(m.group())
            ids = self._by_raw.get(canon(m.group()))
            if not ids:
                return m.group()
            if raw.isdigit() and len(raw) < _AUTOFIX_MIN_DIGITS:
                ids = [i for i in ids if words & _stems(self.facts[i].context)]
            if ids:
                return f"{{{ids[0]}}}"
            return m.group()

        parts = FACT_TOKEN_RE.split(text)
        # Чётные части — текст вне ссылок.
        for i in range(0, len(parts), 2):
            parts[i] = NUMBER_RE.sub(repl, parts[i])
        return "".join(p if i % 2 == 0 else f"{{{p}}}" for i, p in enumerate(parts))

    def _split_facts(self, text: str, where: str) -> tuple[list[Segment], bool]:
        """Делит строку на текст и ссылки {F-n}.

        False во втором значении: есть ссылка на несуществующий факт.
        """
        segs: list[Segment] = []
        pos = 0
        ok = True
        for m in FACT_TOKEN_RE.finditer(text):
            if text[pos : m.start()]:
                segs.append(Segment(text=text[pos : m.start()]))
            fid = m.group(1)
            if fid in self.facts:
                segs.append(Segment(text=self.facts[fid].raw, fact=fid))
            else:
                self.errors.append(f"{where}: ссылка {{{fid}}} не существует")
                ok = False
            pos = m.end()
        if text[pos:]:
            segs.append(Segment(text=text[pos:]))
        return segs, ok

    def _check_numbers(self, plain: str, where: str) -> bool:
        """В режиме «по документу» цифры допустимы только ссылками на факты."""
        ok = True
        plain = WORD_RE.sub(self._drop_known_glued, plain)
        for m in NUMBER_RE.finditer(plain):
            if norm(m.group()) not in self.allowed:
                self.errors.append(
                    f"{where}: число «{m.group()}» без ссылки на факт "
                    "или его нет в источнике"
                )
                ok = False
        if DIGIT_RE.search(NUMBER_RE.sub("", plain)):
            self.errors.append(f"{where}: цифры без ссылки на факт")
            ok = False
        return ok

    def _drop_known_glued(self, m: re.Match[str]) -> str:
        """Известное обозначение («3D» из источника) не проверяется как число."""
        word = m.group()
        return " " if is_glued(word) and glued_key(word) in self.glued else word

    def _check_labels(self, text: str, where: str) -> bool:
        """Метки ПДн должны существовать; на слайд выносятся ФИО и названия школ."""
        ok = True
        for label in PII_RE.findall(text):
            if label not in self.pii.by_label:
                self.errors.append(f"{where}: метка {label} не существует")
                ok = False
            elif not label.startswith(SLIDE_LABELS):
                self.errors.append(f"{where}: контакты ({label}) на слайд не выносятся")
                ok = False
        return ok

    def segments(self, text: str, where: str) -> list[Segment] | None:
        """Сегменты строки.

        None означает ошибку: неизвестный факт, чужое число или метка ПДн.
        """
        text = normalize_refs(text.strip())
        segs, ok = self._split_facts(self._autofix(text), where)
        for s in segs:
            if s.fact is not None:
                continue
            if self.mode == "grounded":
                ok = self._check_numbers(PII_RE.sub("", s.text), where) and ok
            ok = self._check_labels(s.text, where) and ok
            s.text = self.pii.restore(self.case.fix(s.text))
        return segs if ok else None


def norm(raw: str) -> str:
    """Число без пробелов (в том числе неразрывных) в нижнем регистре."""
    return re.sub(r"\s", "", raw).lower()


_DATE_RE = re.compile(r"\d{1,2}\.\d{1,2}\.\d{2,4}")


def canon(raw: str) -> str:
    """Число и единица в одной записи: «57 процентов» и «57 %» совпадают.

    Модель пишет единицы словами («88 миллиардов»), в источнике — сокращения.
    """
    parts = split_value(raw)
    if parts is None or _DATE_RE.fullmatch(raw.strip()):
        return norm(raw)
    return norm(parts[0]).replace(".", ",") + unit_key(raw)


def _joined(segs: list[Segment]) -> str:
    """Текст сегментов одной строкой."""
    return "".join(s.text for s in segs)


def _s(v: object) -> str:
    """Строка из поля ответа модели: провайдер может вернуть null или число."""
    if isinstance(v, str):
        return v
    return "" if v is None else str(v)


def _merge(item: Item) -> Item:
    """Пункт для текстового слайда: значение переносится в начало текста."""
    if not _joined(item.value).strip():
        return Item(id=item.id, text=item.text)
    if not _joined(item.text).strip():
        return Item(id=item.id, text=item.value)
    return Item(id=item.id, text=[*item.value, _DASH, *item.text])


def _as_item(it: object) -> dict[str, Any]:
    """Пункт из ответа LLM; модель иногда присылает строку вместо объекта."""
    if isinstance(it, dict):
        return it
    return {"text": _s(it), "value": ""}


def _number_ok(kind: str, item: Item, where: str, ch: Checker) -> bool:
    """Пункт с цифрой: ссылка на факт в value и подпись без чисел."""
    error = _number_error(kind, item, ch.mode)
    if error:
        ch.errors.append(f"{where}: {error}")
    return not error


def _number_error(kind: str, item: Item, mode: str) -> str:
    """Первая ошибка пункта с цифрой; пусто — ошибок нет."""
    value_facts = {s.fact for s in item.value if s.fact}
    checks = (
        (
            any(s.fact in value_facts for s in item.text),
            "в подписи повторено число из value — оставь его только в value",
        ),
        (
            mode == "grounded" and not any(s.fact for s in item.value),
            "в value нужна ровно одна ссылка вида {F-n}",
        ),
        (
            kind in {"chart", "pie", "progress", "line", "insights"}
            and parse_value(_joined(item.value).strip()) is None,
            "для диаграммы нужно число, а не дата",
        ),
    )
    return next((message for bad, message in checks if bad), "")


def _date_ok(item: Item, where: str, ch: Checker) -> bool:
    """На шкале времени в value — дата, год или период, а не сумма или доля."""
    for seg in item.value:
        fact = ch.facts.get(seg.fact or "")
        if fact is not None and unit_key(fact.raw):
            ch.errors.append(
                f"{where}: «{fact.raw}» — не дата; в value шкалы времени нужен "
                "год, дата или период, а количество — в подпись"
            )
            return False
    return True


def _item(
    kind: str, k: int, it: dict[str, Any], where: str, ch: Checker
) -> Item | None:
    """Пункт слайда по правилам вида; None — пункт с ошибкой (она в ch.errors)."""
    spec = SPECS[kind]
    if spec.value == "table":
        return _table_row(k, it, where, ch)
    text = ch.segments(_s(it.get("text")), f"{where}, пункт {k}")
    value = ch.segments(_s(it.get("value")), f"{where}, значение {k}")
    if text is None or value is None:
        return None
    return _valued_item(kind, k, Item(value=value, text=text), where, ch)


def _valued_item(kind: str, k: int, item: Item, where: str, ch: Checker) -> Item | None:
    """Пункт по правилу значения его вида; None — значение не подошло."""
    rule = _item_rule(SPECS[kind].value, k, item.value)
    if rule in _TEXT_RULES:
        return _text_item(kind, rule, item)
    return item if _value_ok(kind, rule, item, f"{where}, пункт {k}", ch) else None


# Правила, по которым value пункта не проверяется на факт.
_TEXT_RULES = frozenset({"note", "none", "label"})


def _item_rule(rule: str, k: int, value: list[Segment]) -> str:
    """Правило пункта: «focus» и «mixed» сводятся к конкретному правилу."""
    if rule == "focus":
        return "number" if k == 1 else "none"
    if rule == "mixed":
        # Без значения пункт — пояснение («note»): текст как в списке.
        return "number" if _joined(value).strip() else "note"
    return rule


def _text_item(kind: str, rule: str, item: Item) -> Item | None:
    """Пункт без проверяемого значения; None — пустой пункт."""
    if rule == "note":
        item.value = []
        item.text = _cap(item.text)
        return item if _joined(item.text).strip() else None
    if rule == "none":
        item = _merge(item)
        item.text = _cap(item.text)
        return item if _joined(item.text).strip() else None
    has_value = bool(_joined(item.value).strip())
    item.value = _cap(item.value)
    if kind == "columns" or not has_value:
        item.text = _cap(item.text)
    return item if _joined(item.text).strip() or has_value else None


# Ячейки строки таблицы в ответе модели разделены этим знаком.
CELL_SEP = "|"
# Столбцов в таблице после первого: на слайде 16:9 при кегле 18 pt больше
# не помещается.
TABLE_MAX_CELLS = 4
TABLE_CELL_CHARS = 40


def _table_row(k: int, it: dict[str, Any], where: str, ch: Checker) -> Item | None:
    """Строка таблицы: value — первый столбец, text — ячейки через «|»."""
    value = ch.segments(_s(it.get("value")), f"{where}, строка {k}")
    cells = _table_cells(k, _s(it.get("text")), where, ch)
    if value is None or cells is None:
        return None
    empty = not _joined(value).strip() and not any(_joined(c).strip() for c in cells)
    return None if empty else Item(value=_cap(value), cells=cells)


def _table_cells(
    k: int, raw_text: str, where: str, ch: Checker
) -> list[list[Segment]] | None:
    """Ячейки строки таблицы после первого столбца; None — ячейка с ошибкой."""
    cells: list[list[Segment]] = []
    for c, raw in enumerate(raw_text.split(CELL_SEP), 2):
        cell = ch.segments(raw.strip(), f"{where}, строка {k}, столбец {c}")
        if cell is None:
            return None
        size = len(_joined(cell).strip())
        if size > TABLE_CELL_CHARS:
            ch.soft.append(
                f"{where}, строка {k}, столбец {c}: {size} символов — в ячейке "
                f"поместится до {TABLE_CELL_CHARS * 3 // 4}"
            )
        cells.append(cell)
    return cells


def _table_items(items: list[Item], where: str, ch: Checker) -> list[Item] | None:
    """Строки таблицы с одинаковым числом ячеек; None — таблицы не вышло.

    Число столбцов задаёт шапка (первый пункт): у строк лишние ячейки
    отбрасываются, недостающие остаются пустыми.
    """
    if not items:
        return None
    n = min(len(items[0].cells), TABLE_MAX_CELLS)
    if n == 0 or not any(_joined(c).strip() for c in items[0].cells):
        ch.errors.append(
            f"{where}: у таблицы нет столбцов — в text первого пункта (шапки) "
            "нужны названия столбцов через «|»"
        )
        return None
    return [
        i.model_copy(
            update={"cells": [*i.cells[:n], *([] for _ in range(n - len(i.cells)))]}
        )
        for i in items
    ]


def _table_lines(items: list[Item]) -> list[Item]:
    """Строки таблицы пунктами списка: «первый столбец — ячейки через запятую».

    Ссылки на факты в ячейках сохраняются.
    """
    out = []
    for i in items[1:]:
        cells = [c for c in i.cells if _joined(c).strip()]
        text: list[Segment] = []
        for n, c in enumerate(cells):
            if n:
                text.append(Segment(text=", "))
            text.extend(c)
        out.append(_merge(Item(id=i.id, value=i.value, text=text)))
    return [i for i in out if _joined(i.text).strip()]


def _value_ok(kind: str, rule: str, item: Item, where: str, ch: Checker) -> bool:
    """Обязательное значение пункта есть и подходит виду слайда."""
    if not _joined(item.value).strip():
        ch.errors.append(f"{where}: нужно значение в value")
        return False
    if rule == "number":
        return _number_ok(kind, item, where, ch)
    return kind != "timeline" or _date_ok(item, where, ch)


def _items(
    raw: dict[str, Any], kind: SlideKind, where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Пункты слайда и итоговый вид.

    Если данных на визуальный вид не хватило, то, что есть, показывается
    обычным списком.
    """
    spec = SPECS[kind]
    if not spec.max_items:
        return kind, []
    raw_items = raw.get("items") or []
    items = [
        item
        for k, it in enumerate(raw_items if isinstance(raw_items, list) else [], 1)
        if (item := _item(kind, k, _as_item(it), where, ch)) is not None
    ]
    if spec.value == "mixed":
        # Сначала цифры, потом пояснения: так их рисует слайд.
        items = [i for i in items if _has(i.value)] + [
            i for i in items if not _has(i.value)
        ]
    items = items[: spec.max_items]
    for k, item in enumerate(items, 1):
        size = len(_joined(item.text).strip())
        if spec.text_chars and size > spec.text_chars:
            ch.soft.append(
                f"{where}, пункт {k}: {size} символов — на слайде не поместится, "
                f"сократи до {spec.text_chars * 3 // 4} символов, сохранив цифры"
            )
    return _checked(kind, items, where, ch)


def _checked(
    kind: SlideKind, items: list[Item], where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Итоговый вид по проверенным пунктам: данных на рисунок может не хватить."""
    if kind == "table":
        return _checked_table(items, where, ch)
    if kind == "quote":
        items = [i for i in items if _has(i.text)]
    if SPECS[kind].value == "mixed":
        return _mixed(kind, items, where, ch)
    return _checked_plain(kind, items, where, ch)


def _checked_table(
    items: list[Item], where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Таблица, если строк хватает; иначе — список из строк таблицы."""
    table = _table_items(items, where, ch)
    if table is None or len(table) < SPECS["table"].min_items:
        return "bullets", _table_lines(items)[: SPECS["bullets"].max_items]
    if not table_fits(table):
        ch.soft.append(
            f"{where}: таблица не помещается на слайд — оставь до 5 самых важных "
            "строк или сократи названия столбцов и ячейки"
        )
    return "table", table


def _checked_plain(
    kind: SlideKind, items: list[Item], where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Слайд выбранного вида или список, если пунктов мало или цифры не сходятся."""
    too_few = len(items) < SPECS[kind].min_items or (
        kind == "focus" and not _joined(items[0].value).strip()
    )
    problem = "" if too_few else _numbers_problem(kind, items)
    if problem:
        ch.errors.append(f"{where}: {problem}")
    if too_few or problem:
        return "bullets", _as_bullets(items)
    return kind, items


def _has(segs: list[Segment]) -> bool:
    """Есть ли в поле текст."""
    return bool(_joined(segs).strip())


def _as_bullets(items: list[Item]) -> list[Item]:
    """Пункты визуального слайда, для которого не хватило данных, — списком."""
    return [_merge(i) for i in items][: SPECS["bullets"].max_items]


def _numbers_problem(kind: str, items: list[Item]) -> str:
    """Почему цифры пунктов не складываются в диаграмму; пусто — складываются."""
    units = {unit_key(_joined(i.value)) for i in items}
    if kind in {"chart", "pie", "line", "insights"} and len(units) > 1:
        # «1,4 млрд» и «900 млн» на одной оси дали бы столбцы 1,4 и 900.
        return (
            "в диаграмме разные единицы измерения — нужна одна единица у всех значений"
        )
    if kind in {"chart", "insights"} and _spread(items) > _CHART_MAX_SPREAD:
        # Столбец в сотни раз ниже соседнего превращается в полоску без подписи.
        return (
            "в диаграмме величины разного порядка — маленьких столбцов не будет "
            "видно; оставь сопоставимые величины или выбери другой вид"
        )
    return _pie_problem(items) if kind == "pie" else ""


# Сколько цифр и пояснений бывает на слайдах «цифры и пояснения» и
# «диаграмма с выводами».
_MIXED_LIMITS = {"blocks": ((1, 3), (1, 4)), "insights": ((2, 6), (1, 3))}


def _mixed(
    kind: SlideKind, items: list[Item], where: str, ch: Checker
) -> tuple[SlideKind, list[Item]]:
    """Цифры и пояснения на одном слайде.

    Без пояснений слайд становится карточками цифр или диаграммой, без
    цифр — списком.
    """
    (n_min, n_max), (t_min, t_max) = _MIXED_LIMITS[kind]
    numbers = [i for i in items if _has(i.value)][:n_max]
    texts = [i for i in items if not _has(i.value)][:t_max]
    plain_kind: SlideKind = "kpi" if kind == "blocks" else "chart"
    problem = ""
    if len(numbers) >= n_min and kind == "insights":
        problem = _numbers_problem(kind, numbers)
        if problem:
            ch.errors.append(f"{where}: {problem}")
    # Без пояснений — карточки цифр или диаграмма, если цифр на них хватает.
    explained = len(texts) >= t_min
    fits_plain = SPECS[plain_kind].min_items <= len(numbers)
    if len(numbers) < n_min or problem or not (explained or fits_plain):
        return "bullets", _as_bullets(items)
    if explained:
        if kind == "blocks" and not blocks_fit(numbers + texts):
            ch.soft.append(
                f"{where}: цифры с подписями не помещаются в блоки — оставь "
                "одну или две цифры с короткими подписями, остальное перенеси "
                "в пояснения"
            )
        return kind, numbers + texts
    return plain_kind, numbers[: SPECS[plain_kind].max_items]


# Сумма долей круговой диаграммы в процентах: источник округляет доли,
# поэтому 99 % или 101 % — нормально, а 60 % значит, что частей не хватает.
_PIE_PERCENT_MIN = 95
_PIE_PERCENT_MAX = 105


def _pie_problem(items: list[Item]) -> str:
    """Почему пункты не складываются в круг; пусто — складываются."""
    values = [parse_value(_joined(i.value).strip()) or 0.0 for i in items]
    if any(v <= 0 for v in values):
        return "в круговой диаграмме нужны положительные части целого"
    total = sum(values)
    percent = unit_key(_joined(items[0].value)) == "%"
    if percent and not _PIE_PERCENT_MIN <= total <= _PIE_PERCENT_MAX:
        return (
            f"доли круговой диаграммы в сумме дают {total:g} %, а не 100 % — "
            "возьми все части одного целого или выбери другой вид"
        )
    return ""


# Во сколько раз самый высокий столбец диаграммы может превышать самый низкий.
_CHART_MAX_SPREAD = 100


def _spread(items: list[Item]) -> float:
    """Отношение наибольшего значения к наименьшему среди положительных."""
    values = [
        v
        for i in items
        if (v := parse_value(_joined(i.value).strip())) is not None and v > 0
    ]
    return max(values) / min(values) if values else 1.0
