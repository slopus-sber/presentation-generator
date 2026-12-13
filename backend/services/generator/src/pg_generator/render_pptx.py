"""Сборка нативного PPTX на макетах шаблона министерства.

Фон, логотип и стили текста наследуются из макетов. Генератор заполняет
плейсхолдеры и рисует визуальные блоки нативными объектами PowerPoint:
скруглённые фигуры, стрелки и диаграммы с данными во встроенной таблице.
Всё остаётся редактируемым.

Оформление — по брендбуку: сплошные цвета фирменной палитры без градиентов,
одинаковое скругление у всех смысловых блоков, текст не мельче 16 pt
(14 pt — только если иначе не помещается).
"""

import io
from collections.abc import Callable
from pathlib import Path

from pg_core.models import Deck, Item, Slide
from pg_core.numbers import unit_key
from pptx import Presentation
from pptx.oxml.ns import qn
from pptx.oxml.xmlchemy import BaseOxmlElement, OxmlElement
from pptx.presentation import Presentation as PresentationType
from pptx.slide import Slide as SlideType

from .pptx_base import (
    BODY_IDX,
    CONTENT_LAYOUT,
    INK,
    LAYOUT,
    TEMPLATE,
    _add_slide_number,
    _bullets_size,
    _clean,
    _drop_sample_slides,
    _fill_body,
    _fill_title,
    _hyphenate_long_words,
    _number,
    _text,
    _title_size,
)
from .pptx_extra import _blocks, _checklist, _chevrons, _insights, _line, _quote, _table
from .pptx_kinds import (
    _cards,
    _chart,
    _columns,
    _compare,
    _focus,
    _kpi_cards,
    _pie,
    _process,
    _progress,
    _timeline,
)

# Общий интерфейс сборки: render и путь к шаблону по умолчанию.
__all__ = ["TEMPLATE", "render"]


VISUALS: dict[str, Callable[[SlideType, Slide], None]] = {
    "kpi": _kpi_cards,
    "chart": _chart,
    "pie": _pie,
    "progress": _progress,
    "compare": _compare,
    "timeline": _timeline,
    "process": _process,
    "cards": _cards,
    "focus": _focus,
    "columns": _columns,
    "table": _table,
    "line": _line,
    "checklist": _checklist,
    "chevrons": _chevrons,
    "blocks": _blocks,
    "insights": _insights,
    "quote": _quote,
}
MIN_ITEMS = {
    "chart": 2,
    "pie": 2,
    "progress": 1,
    "compare": 2,
    "timeline": 2,
    "process": 2,
    "cards": 1,
    "focus": 1,
    "kpi": 1,
    "columns": 1,
    "table": 2,
    "line": 2,
    "checklist": 1,
    "chevrons": 1,
    "blocks": 1,
    "insights": 2,
    "quote": 1,
}


def _visual_ok(s: Slide) -> bool:
    """Хватает ли данных для рисунка; иначе слайд выводится списком."""
    items = _drawn_items(s)
    if len(items) < MIN_ITEMS[s.kind]:
        return False
    if s.kind == "table":
        return any(_text(c) for c in items[0].cells)
    # Главной цифры нет — показывать нечего.
    return _numbers_ok(s.kind, items) and not (
        s.kind == "focus" and not _text(items[0].value)
    )


def _drawn_items(s: Slide) -> list[Item]:
    """Пункты, которые попадут в рисунок."""
    items = [i for i in s.items if _filled(i)]
    if s.kind in MIXED:
        # Рисуются только пункты с цифрой, пояснения — рядом.
        return [i for i in items if _text(i.value)]
    if s.kind == "quote":
        return [i for i in items if _text(i.text)]
    return items


def _numbers_ok(kind: str, items: list[Item]) -> bool:
    """Значения можно нарисовать: числа, одна единица, у круга — положительные."""
    numbers = [_number(i.value) for i in items]
    if kind in {"chart", "pie", "progress", "line", "insights"} and None in numbers:
        return False
    units = {unit_key(_text(i.value)) for i in items}
    if kind in {"chart", "pie", "line", "insights"} and len(units) > 1:
        # Разные единицы на одной оси или в одном круге.
        return False
    # Отрицательную или нулевую часть целого в круге не нарисовать.
    return not (kind == "pie" and any(v is not None and v <= 0 for v in numbers))


# Виды, где пункты с цифрой рисуются, а пункты без цифры — пояснения рядом.
MIXED = frozenset({"blocks", "insights"})


def _filled(item: Item) -> bool:
    """Есть ли в пункте хоть какой-то текст."""
    return any(_text(p) for p in item.parts())


def _as_lines(s: Slide) -> list[str]:
    """Пункты визуального слайда строками списка: «значение — подпись».

    У таблицы — «название строки — ячейки через запятую», без шапки.
    """
    out = []
    rows = s.items[1:] if s.kind == "table" else s.items
    for i in rows:
        value = _text(i.value)
        text = (
            ", ".join(t for c in i.cells if (t := _text(c)))
            if s.kind == "table"
            else _text(i.text)
        )
        out.append(f"{value} — {text}" if value and text else value or text)
    return [line for line in out if line]


def _transition(slide: SlideType, kind: str) -> None:
    """Переход к слайду при показе."""
    transition = OxmlElement("p:transition")
    transition.set("spd", "fast")
    # Длительность в миллисекундах, как в slideshow.css.
    duration = {"fade": 420, "cover": 550, "wipe": 650}[kind]
    p14 = "http://schemas.microsoft.com/office/powerpoint/2010/main"
    transition.set(f"{{{p14}}}dur", str(duration))
    effect = OxmlElement(f"p:{kind}")
    if kind in {"cover", "wipe"}:
        effect.set("dir", "d" if kind == "wipe" else "l")
    transition.append(effect)
    slide.element.insert_element_before(transition, "p:timing", "p:extLst")


def _visual_items(s: Slide) -> list[Item]:
    """Пункты, которые попадут в рисунок.

    Пункт без цифры (пользователь не заполнил) в карточки kpi не попадает.
    """
    if s.kind == "kpi":
        return [i for i in s.items if _text(i.value)]
    return [i for i in s.items if _filled(i)]


def _add(prs: PresentationType, s: Slide, *, number: bool) -> None:
    """Слайд документа на нужном макете."""
    layout = LAYOUT.get(s.kind, CONTENT_LAYOUT)
    slide = prs.slides.add_slide(prs.slide_layouts[layout])
    if s.transition != "none":
        _transition(slide, s.transition)
    # В макете «Крупная фраза» заголовок белый на голубом фоне — контраст 2,2:1.
    color = INK if s.kind == "statement" else None
    _fill_title(
        slide,
        _text(s.title),
        _title_size(s),
        fit=layout == CONTENT_LAYOUT or s.kind == "quote",
        color=color,
    )
    if s.kind in {"title", "closing", "section"}:
        _fill_body(slide, BODY_IDX, [_text(s.subtitle)] if _text(s.subtitle) else [])
    elif s.kind in VISUALS:
        visual = s.model_copy(update={"items": _visual_items(s)})
        if _visual_ok(visual):
            VISUALS[s.kind](slide, visual)
        else:
            lines = _as_lines(s)
            _fill_body(slide, BODY_IDX, lines, size=_bullets_size(lines))
    elif s.kind == "bullets":
        lines = [_text(i.text) for i in s.items if _text(i.text)]
        _fill_body(slide, BODY_IDX, lines, size=_bullets_size(lines))
    _hyphenate_long_words(slide)
    if notes := s.speaker_notes():
        slide.notes_slide.notes_text_frame.text = _clean(notes)
    if number:
        # На макете крупной фразы номер сдвинут на иллюстрацию.
        number_layout = CONTENT_LAYOUT if s.kind == "statement" else layout
        _add_slide_number(slide, prs.slide_layouts[number_layout])


# Язык текста презентации. python-pptx пишет текст без языка, и PowerPoint
# проверяет орфографию по языку системы (обычно английскому): весь текст
# подчёркнут красным. Титульные макеты шаблона к тому же размечены en-US.
LANG = "ru-RU"
_RPR = "a:rPr"
_LANG_TAGS = (qn(_RPR), qn("a:endParaRPr"), qn("a:defRPr"))
_RUN_TAGS = (qn("a:r"), qn("a:fld"))


def _russian(root: BaseOxmlElement) -> None:
    """Русский язык всему тексту внутри root: фрагментам, концам абзацев, стилям."""
    for run in root.iter(*_RUN_TAGS):
        if run.find(qn(_RPR)) is None:
            # Свойства фрагмента — первый дочерний элемент a:r и a:fld.
            run.insert(0, OxmlElement(_RPR))
    for el in root.iter(*_LANG_TAGS):
        el.set("lang", LANG)
    # Язык диаграммы (подписи осей и данных).
    for el in root.iter(qn("c:lang")):
        el.set("val", LANG)


def _set_language(prs: PresentationType) -> None:
    """Русский язык во всех частях презентации, где есть текст.

    Слайды, заметки, диаграммы, макеты, мастер и стили по умолчанию.
    """
    roots: list[BaseOxmlElement] = [prs.element]
    for master in prs.slide_masters:
        roots.append(master.element)
        roots.extend(layout.element for layout in master.slide_layouts)
    for slide in prs.slides:
        roots.append(slide.element)
        if slide.has_notes_slide:
            roots.append(slide.notes_slide.element)
        roots.extend(shape.chart.element for shape in slide.shapes if shape.has_chart)
    for root in roots:
        _russian(root)


def render(deck: Deck, template: Path) -> bytes:
    """Собирает PPTX в памяти: файл сразу уходит в хранилище."""
    prs = Presentation(str(template))
    _drop_sample_slides(prs)
    for i, s in enumerate(deck.slides):
        _add(prs, s, number=i > 0)
    _set_language(prs)
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()
