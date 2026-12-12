"""Составление и правка слайдов через LLM с проверкой ответа.

Режим «по документу» (grounded): числа только ссылками {F-n} на факты, извлечённые кодом из источника.
Режим «по теме» (topic): источника нет, содержание пишет модель; её цифры остаются обычным текстом.
"""

import dataclasses
import json
import re
from typing import Any

from pg_core.models import Deck, DeckMode, Fact, Item, Segment, Slide
from pg_core.numbers import DIGIT_RE, NUMBER_RE, parse_value, unit_key

from .facts import FACT_TOKEN_RE
from .llm import LLMProvider
from .privacy import PiiMap, anonymize


@dataclasses.dataclass(frozen=True)
class KindSpec:
    """Сколько пунктов на слайде и что лежит в items[].value."""

    min_items: int
    max_items: int
    # "none" — пусто, "number" — число (в «по документу» — ссылка на факт), "required" — непустое,
    # "label" — по желанию, "focus" — число у первого пункта, пусто у остальных
    value: str
    numbers_in_text: bool = False  # можно ли ссылаться на факты в подписи (года на оси диаграммы)


SPECS: dict[str, KindSpec] = {
    "bullets": KindSpec(1, 6, "none"),
    "kpi": KindSpec(2, 4, "number"),
    "chart": KindSpec(2, 8, "number", numbers_in_text=True),
    "progress": KindSpec(2, 5, "number"),
    "compare": KindSpec(2, 2, "number", numbers_in_text=True),
    "timeline": KindSpec(3, 5, "required"),
    "process": KindSpec(3, 4, "label"),
    "cards": KindSpec(3, 6, "label"),
    "focus": KindSpec(2, 5, "focus"),
    "section": KindSpec(0, 0, "none"),
    "statement": KindSpec(0, 0, "none"),
}
CONTENT_KINDS = list(SPECS)
PII_RE = re.compile(r"\[[A-ZА-ЯЁ]+_\d+\]")
# Обозначения, где цифры приклеены к буквам: «3D», «5G», «10а», «COVID-19». Это не величины, и фактами
# они не размечаются; на слайде допустимы, если такие же есть в источнике или в документе.
GLUED_RE = re.compile(r"(?<![\w])(?=[\w-]*\d)(?=[\w-]*[^\W\d_])[\w]+(?:-[\w]+)*")


def glued_key(token: str) -> str:
    """Ключ обозначения без хвоста-слова: «3D-принтеры» и «3D-принтеров» → «3d», «COVID-19» → «covid-19»."""
    parts = token.split("-")
    last = max(i for i, p in enumerate(parts) if DIGIT_RE.search(p))
    return "-".join(parts[: last + 1]).lower()


def _schema(with_reply: bool) -> dict[str, Any]:
    slide = {
        "type": "object",
        "additionalProperties": False,
        "required": ["id", "kind", "title", "subtitle", "items", "notes"],
        "properties": {
            "id": {"type": "string"},
            "kind": {"type": "string", "enum": CONTENT_KINDS},
            "title": {"type": "string"},
            "subtitle": {"type": "string"},
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["value", "text"],
                    "properties": {"value": {"type": "string"}, "text": {"type": "string"}},
                },
            },
            "notes": {"type": "string"},
        },
    }
    props: dict[str, Any] = {"title": {"type": "string"}, "slides": {"type": "array", "items": slide}}
    required = ["title", "slides"]
    if with_reply:
        props = {"reply": {"type": "string"}, **props}
        required = ["reply", *required]
    return {"type": "object", "additionalProperties": False, "required": required, "properties": props}


KINDS_RULES = """Типы слайдов (поле kind). Подбирай вид под содержание: цифры — в диаграммы и карточки, этапы — в схему, даты — в шкалу времени.
   Текстовые:
   - "bullets": заголовок и 3–5 пунктов в items[].text (до 120 символов каждый); items[].value — пустая строка. Только когда содержание не ложится в визуальные виды ниже.
   - "section": разделитель между крупными частями: заголовок и подзаголовок в subtitle; items пустой.
   - "statement": одна крупная фраза-акцент в title (до 90 символов); items пустой.
   Визуальные:
   - "kpi": 2–4 ключевые цифры карточками: items[].value — только число с единицей, до 8 символов («1949», «96 %», «1,4 млрд»), всё остальное («г. до н. э.», пояснения) — в подпись; items[].text — короткая подпись с маленькой буквы (до 60 символов) без цифр: само число уже в value.
   - "chart": столбчатая диаграмма для 2–8 однородных величин одной единицы измерения (по годам, предметам, территориям): items[].value — число, items[].text — короткая подпись столбца (до 30 символов, можно год). Не смешивай в одной диаграмме проценты и штуки.
   - "progress": доли в процентах полосами прогресса, 2–5 пунктов: items[].value — процент («98,7 %»), items[].text — что измерено, с маленькой буквы (до 70 символов, без цифр).
   - "compare": сравнение «было → стало» одного показателя за два периода, ровно 2 пункта: items[].value — число, items[].text — подпись с периодом («в 2024 году», «в 2025 году»). Первый пункт — раньше, второй — позже.
   - "timeline": шкала времени, 3–5 событий по порядку: items[].value — дата, год или период (до 14 символов), items[].text — событие (до 60 символов).
   - "process": схема этапов или алгоритм со стрелками, 3–4 шага по порядку: items[].value — название шага (1–2 слова), items[].text — пояснение (до 70 символов).
   - "cards": 3–6 смысловых блоков сеткой (направления, задачи, меры): items[].value — заголовок блока (1–4 слова), items[].text — пояснение (до 90 символов).
   - "focus": одна главная цифра и пояснения к ней: первый пункт — items[0].value — цифра, items[0].text — подпись к ней (до 60 символов); следующие 2–4 пункта — items[].text (до 90 символов), их value — пустая строка.
Разнообразие: не меньше половины содержательных слайдов — визуальные; не ставь подряд два слайда одного вида; "bullets" — не больше трети слайдов.
Заголовки — до 60 символов, без точки в конце. subtitle заполняй только для "section", иначе пустая строка.
Поле id слайда: для существующих слайдов верни их id без изменений, для новых — пустая строка.
В notes — 1–2 предложения подсказки докладчику. В поле title верхнего уровня — название презентации до 80 символов.
Титульный и финальный слайды добавляются автоматически — не создавай их."""

GROUNDED_RULES = """Правила работы с источником:
1. Используй только сведения из источника. Ничего не придумывай: ни фактов, ни выводов, которых нет в тексте.
2. Числа, проценты, даты и годы в источнике размечены так: «78,4⟦F-12⟧». Метка относится к числу прямо перед ней вместе с единицей («96,1 %⟦F-3⟧» — это «96,1 %»).
   Любое число на слайде пиши ТОЛЬКО ссылкой вида {F-12}: в заголовках, тексте, цифрах kpi и заметках. Сам цифры не пиши, не округляй и не пересчитывай.
   Если нужного числа нет в источнике — пиши без числа. В items[].value у "kpi", "chart", "progress", "compare" и у первого пункта "focus" — ровно одна ссылка {F-n} и ничего больше.
3. Подпись к цифре описывает ровно то, что этим числом измерено в источнике: не объединяй разные показатели под одной цифрой.
4. Метки персональных данных вида [ФИО_1] копируй как есть. Контакты ([ТЕЛЕФОН_n], [EMAIL_n] и т. п.) на слайды не выноси.
5. Стиль официально-деловой, только русский язык. На слайде — тезисы, а не полный текст.
6. Структура: от общего к частному, последний слайд — "bullets" с заголовком «Выводы» по тексту источника."""

TOPIC_RULES = """Правила для презентации по теме без документа:
1. Пиши содержательно и по существу, опираясь на общеизвестные, проверяемые сведения. Не выдумывай статистику, цитаты и источники.
2. Цифры и даты пиши обычным текстом и только те, в которых уверен; лучше меньше цифр, но точных.
3. Стиль — понятный, деловой, только русский язык. На слайде — тезисы, а не сплошной текст.
4. Структура: от общего к частному, разделы в логичном порядке, последний слайд — "bullets" с заголовком «Выводы» или «Итоги».
5. Используй разные типы слайдов: "section" для крупных частей, визуальные виды — для цифр, этапов и дат, "statement" — для одной главной мысли."""

SYSTEM_GENERATE = {
    "grounded": f"Ты готовишь презентацию для Министерства образования Свердловской области по материалам доклада.\n\n{GROUNDED_RULES}\n\n{KINDS_RULES}",
    "topic": f"Ты готовишь презентацию для Министерства образования Свердловской области по заданной теме.\n\n{TOPIC_RULES}\n\n{KINDS_RULES}",
}

SYSTEM_EDIT = {
    "grounded": f"Ты редактируешь готовую презентацию по просьбе пользователя. Меняй только то, о чём просят, остальное верни без изменений.\n\n{GROUNDED_RULES}\n\n{KINDS_RULES}\n\nВ поле reply — одно-два предложения пользователю о том, что сделано (без цифр). Если просьбу выполнить нельзя (например, нужных данных нет в источнике), объясни это в reply и верни слайды без изменений.",
    "topic": f"Ты редактируешь готовую презентацию по просьбе пользователя. Меняй только то, о чём просят, остальное верни без изменений.\n\n{TOPIC_RULES}\n\n{KINDS_RULES}\n\nВ поле reply — одно-два предложения пользователю о том, что сделано.",
}


class Checker:
    """Разбор строк из ответа LLM в сегменты с проверкой цифр и меток ПДн."""

    def __init__(self, facts: dict[str, Fact], pii: PiiMap, mode: DeckMode, allowed_numbers: set[str] | None = None, source: str = ""):
        self.facts = facts
        self.pii = pii
        self.mode = mode
        self.allowed = allowed_numbers or set()  # цифры, которые пользователь сам вписал в документ
        self.glued = {glued_key(m.group()) for m in GLUED_RE.finditer(source)} | self.allowed
        self.errors: list[str] = []
        self._by_raw: dict[str, list[str]] = {}
        for f in facts.values():
            self._by_raw.setdefault(norm(f.raw), []).append(f.id)

    def _autofix(self, text: str) -> str:
        """Число, написанное моделью вручную, заменяем ссылкой, если оно однозначно совпадает с фактом."""

        def repl(m: re.Match[str]) -> str:
            ids = self._by_raw.get(norm(m.group()))
            return f"{{{ids[0]}}}" if ids and len({self.facts[i].raw for i in ids}) == 1 else m.group()

        parts = FACT_TOKEN_RE.split(text)
        for i in range(0, len(parts), 2):  # чётные части — текст вне ссылок
            parts[i] = NUMBER_RE.sub(repl, parts[i])
        return "".join(p if i % 2 == 0 else f"{{{p}}}" for i, p in enumerate(parts))

    def segments(self, text: str, where: str) -> list[Segment] | None:
        """None — в строке ошибка: неизвестный факт, число не из источника, чужая метка ПДн."""
        text = self._autofix(text.strip())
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
        for s in segs:
            if s.fact is not None:
                continue
            if self.mode == "grounded":
                bare = PII_RE.sub("", s.text)
                bare = GLUED_RE.sub(lambda m: " " if glued_key(m.group()) in self.glued else m.group(), bare)
                for m in NUMBER_RE.finditer(bare):
                    if norm(m.group()) not in self.allowed:
                        self.errors.append(f"{where}: число «{m.group()}» без ссылки на факт или его нет в источнике")
                        ok = False
                if DIGIT_RE.search(NUMBER_RE.sub("", bare)):
                    self.errors.append(f"{where}: цифры без ссылки на факт")
                    ok = False
            for label in PII_RE.findall(s.text):
                if label not in self.pii.by_label:
                    self.errors.append(f"{where}: метка {label} не существует")
                    ok = False
                elif not label.startswith("[ФИО_"):
                    self.errors.append(f"{where}: контакты ({label}) на слайд не выносятся")
                    ok = False
            s.text = self.pii.restore(s.text)
        return segs if ok else None


def norm(raw: str) -> str:
    return re.sub(r"[\s  ]", "", raw).lower()


def _plain(segs: list[Segment]) -> str:
    return "".join(s.text for s in segs).strip()


def _merge(item: Item) -> Item:
    """Пункт для текстового слайда: значение переносится в начало текста, а не теряется."""
    if not _plain(item.value):
        return Item(id=item.id, text=item.text)
    if not _plain(item.text):
        return Item(id=item.id, text=item.value)
    return Item(id=item.id, text=[*item.value, Segment(text=" — "), *item.text])


def _items(kind: str, raw_items: list[dict[str, Any]], ch: Checker, where: str) -> list[Item]:
    """Пункты слайда по правилам вида; пункты с ошибками пропускаются (ошибки — в ch.errors)."""
    spec = SPECS[kind]
    items: list[Item] = []
    for k, it in enumerate(raw_items, 1):
        text = ch.segments(_s(it.get("text")), f"{where}, пункт {k}")
        value = ch.segments(_s(it.get("value")), f"{where}, значение {k}")
        if text is None or value is None:
            continue
        rule = spec.value
        if rule == "focus":
            rule = "number" if k == 1 else "none"
        if rule == "none":
            item = _merge(Item(value=value, text=text))
            if _plain(item.text):
                items.append(item)
            continue
        if rule == "label":
            if _plain(text) or _plain(value):
                items.append(Item(value=value, text=text))
            continue
        if not _plain(value):
            ch.errors.append(f"{where}, пункт {k}: нужно значение в value")
            continue
        if rule == "number":
            if not spec.numbers_in_text and any(s.fact for s in text):
                ch.errors.append(f"{where}, подпись {k}: в подписи к цифре не должно быть чисел — число уже в value")
                continue
            if ch.mode == "grounded" and not any(s.fact for s in value):
                ch.errors.append(f"{where}, цифра {k}: в value нужна ровно одна ссылка вида {{F-n}}")
                continue
            if kind in ("chart", "progress") and parse_value(_plain(value)) is None:
                ch.errors.append(f"{where}, цифра {k}: для диаграммы нужно число, а не дата")
                continue
        items.append(Item(value=value, text=text))
    return items[: spec.max_items]


def _s(v: Any) -> str:
    """Строка из поля ответа модели: провайдер может вернуть null или число вопреки схеме."""
    return v if isinstance(v, str) else "" if v is None else str(v)


def _slides_from(data: dict[str, Any], ch: Checker, keep_ids: set[str], old_notes: dict[str, str] | None = None) -> tuple[str | None, list[Slide]]:
    """Название (None — не прошло проверку или пустое) и слайды.

    old_notes — заметки слайдов до правки: если новые не прошли проверку, остаются прежние, а не пустые."""
    title_segs = ch.segments(_s(data.get("title")), "название") or []
    title = "".join(s.text for s in title_segs).strip()[:200] or None
    slides: list[Slide] = []
    for n, raw in enumerate(data.get("slides") or [], 1):
        if not isinstance(raw, dict):
            continue
        where = f"слайд {n}"
        kind = raw.get("kind") if raw.get("kind") in CONTENT_KINDS else "bullets"
        t = ch.segments(_s(raw.get("title")), f"{where}, заголовок") or [Segment(text="")]
        sub = (ch.segments(_s(raw.get("subtitle")), f"{where}, подзаголовок") or []) if kind == "section" else []
        raw_items = [i for i in (raw.get("items") or []) if isinstance(i, dict)]
        items = _items(kind, raw_items, ch, where) if SPECS[kind].max_items else []
        if len(items) < SPECS[kind].min_items:
            # Данных на визуальный вид не хватило: показываем то, что есть, обычным списком.
            items = [_merge(i) for i in items]
            kind = "bullets"
        if kind == "focus" and not _plain(items[0].value):
            items = [_merge(i) for i in items]
            kind = "bullets"
        if kind == "chart" and len({unit_key(_plain(i.value)) for i in items}) > 1:
            # «1,4 млрд» и «900 млн» на одной оси дали бы столбцы 1,4 и 900.
            ch.errors.append(f"{where}: в диаграмме разные единицы измерения — нужна одна единица у всех столбцов")
            items = [_merge(i) for i in items]
            kind = "bullets"
        notes = ch.segments(_s(raw.get("notes")), f"{where}, заметки")
        if notes is None and old_notes and raw.get("id") in old_notes:
            note_text = old_notes[raw["id"]]
        else:
            note_text = "".join(s.text for s in notes or [])
        slide = Slide(kind=kind, title=t, subtitle=sub, items=items, notes=note_text)
        if raw.get("id") in keep_ids:
            slide.id = raw["id"]
            keep_ids.discard(raw["id"])  # один id — один слайд
        slides.append(slide)
    return title, slides


async def _ask(llm: LLMProvider, messages: list[dict[str, str]], schema: dict[str, Any], build):
    """Вызов, проверка, один повтор с перечнем ошибок; если не помогло — проблемные пункты убираются с предупреждением."""
    data = await llm.complete_json(messages, schema, "presentation")
    result, ch = build(data)
    if ch.errors:
        fix = (
            "В ответе есть нарушения правил:\n- "
            + "\n- ".join(ch.errors[:30])
            + "\nИсправь их и верни ответ целиком в том же формате."
        )
        messages = [*messages, {"role": "assistant", "content": json.dumps(data, ensure_ascii=False)}, {"role": "user", "content": fix}]
        data = await llm.complete_json(messages, schema, "presentation")
        result, ch = build(data)
    return data, result, [f"Не вошло в слайды: {e}" for e in ch.errors]


async def generate(llm: LLMProvider, mode: DeckMode, text: str, request: str, n_slides: int, facts: dict[str, Fact], pii: PiiMap):
    if mode == "grounded":
        user = (
            f"Задача пользователя: {request.strip() or 'подготовить презентацию по докладу'}\n"
            f"Нужно содержательных слайдов: {n_slides} (без титульного и финального).\n\n"
            f"Источник (обезличен, числа размечены):\n{text}"
        )
    else:
        user = f"Тема и пожелания пользователя: {request.strip()}\nНужно содержательных слайдов: {n_slides} (без титульного и финального)."
    messages = [{"role": "system", "content": SYSTEM_GENERATE[mode]}, {"role": "user", "content": user}]

    def build(data):
        ch = Checker(facts, pii, mode, source=text)
        return _slides_from(data, ch, set()), ch

    _, (title, slides), warnings = await _ask(llm, messages, _schema(False), build)
    if not slides:
        raise ValueError("Нейросеть не составила ни одного слайда. Попробуйте ещё раз или опишите задание подробнее")
    if len(slides) > n_slides:  # объём задаёт пользователь: лишнее убираем, последний слайд с выводами сохраняем
        slides = [*slides[: n_slides - 1], slides[-1]]
    return title or "Презентация", slides, warnings


def _segments_to_llm(segs: list[Segment], pii: PiiMap) -> str:
    return "".join(f"{{{s.fact}}}" if s.fact else anonymize(s.text, pii) for s in segs)


def deck_to_llm(deck: Deck, pii: PiiMap) -> dict[str, Any]:
    """Слайды документа в формате ответа LLM: ссылки на факты, метки вместо ПДн.

    Текст обезличивается заново, а не только по известной карте: пользователь мог вписать в редакторе новые ФИО.
    """
    return {
        "title": anonymize(deck.title, pii),
        "slides": [
            {
                "number": n,  # номер, который видит пользователь (титульный — 1)
                "id": s.id,
                "kind": s.kind,
                "title": _segments_to_llm(s.title, pii),
                "subtitle": _segments_to_llm(s.subtitle, pii),
                "items": [{"value": _segments_to_llm(i.value, pii), "text": _segments_to_llm(i.text, pii)} for i in s.items],
                "notes": anonymize(s.notes, pii),
            }
            for n, s in enumerate(deck.slides, 1)
            if s.kind in CONTENT_KINDS
        ],
    }


def manual_numbers(deck: Deck) -> set[str]:
    """Цифры, вписанные пользователем вручную: при правке через чат они допустимы и в режиме «по документу»."""
    texts = [deck.title, *(s.notes for s in deck.slides)]
    for s in deck.slides:
        for part in (s.title, s.subtitle, *(i.text for i in s.items), *(i.value for i in s.items)):
            texts += [seg.text for seg in part if seg.fact is None]
    out: set[str] = set()
    for t in texts:
        out.update(norm(m.group()) for m in NUMBER_RE.finditer(t))
        out.update(glued_key(m.group()) for m in GLUED_RE.finditer(t))
    return out


async def edit(llm: LLMProvider, deck: Deck, instruction: str, text: str, facts: dict[str, Fact], pii: PiiMap, focus: int | None = None):
    mode = deck.mode
    current = deck_to_llm(deck, pii)
    where = f"Пользователь сейчас смотрит на слайд {focus}: «этот слайд» в просьбе означает его.\n" if focus else ""
    user = (
        f"Текущая презентация (JSON). Поле number — номер слайда так, как его видит пользователь: слайд 1 — титульный, "
        f"последний — финальный; их в JSON нет, они не меняются. Поле number в ответе не нужно.\n"
        f"{json.dumps(current, ensure_ascii=False)}\n\n{where}"
        f"Просьба пользователя: {instruction.strip()}"
    )
    if mode == "grounded" and text:
        user = f"Источник (обезличен, числа размечены):\n{text}\n\n{user}"
    messages = [{"role": "system", "content": SYSTEM_EDIT[mode]}, {"role": "user", "content": user}]
    keep = {s.id for s in deck.slides}
    allowed = manual_numbers(deck)

    old_notes = {s.id: s.notes for s in deck.slides}

    def build(data):
        ch = Checker(facts, pii, mode, allowed, source=text)
        return _slides_from(data, ch, set(keep), old_notes), ch

    data, (title, slides), warnings = await _ask(llm, messages, _schema(True), build)
    if not slides and any(s.kind in CONTENT_KINDS for s in deck.slides):
        raise ValueError("Нейросеть вернула пустую презентацию. Попробуйте сформулировать просьбу иначе")
    # В ответе чата ссылки на факты показываем числами из источника, неизвестные убираем.
    reply = FACT_TOKEN_RE.sub(lambda m: facts[m.group(1)].raw if m.group(1) in facts else "", _s(data.get("reply")))
    reply = pii.restore(reply).strip() or "Готово."
    return title, slides, reply, warnings
