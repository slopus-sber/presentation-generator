"""Сборка нативного PPTX на макетах шаблона министерства.

Фон, логотип и стили текста наследуются из макетов. Генератор только заполняет
плейсхолдеры и рисует скруглённые карточки для ключевых цифр.
"""

import copy
import io
from pathlib import Path
from typing import cast

from pg_core.models import Deck, Item, Segment, Slide
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE, PP_PLACEHOLDER
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.xmlchemy import OxmlElement
from pptx.presentation import Presentation as PresentationType
from pptx.shapes.base import BaseShape
from pptx.shapes.placeholder import SlidePlaceholder
from pptx.slide import Slide as SlideType
from pptx.util import Cm, Emu, Length, Pt

# Шаблон министерства без слайдов: только мастер, макеты, тема и шрифты
# Geologica. Собран из «Шаблон презентации (стандарт).pptx»
# (см. .claude/docs/template.md).
TEMPLATE = Path(__file__).parent / "assets" / "template.pptx"

# Индексы макетов в шаблоне (см. .claude/docs/template.md):
# 9 — 1_Заголовок раздела (титул и финал в образцах), 10 — Заголовок раздела,
# 5 — Заголовок и объект, 20 — 4_Только заголовок (крупная фраза на заливке).
LAYOUT = {
    "title": 9,
    "closing": 9,
    "section": 10,
    "bullets": 5,
    "kpi": 5,
    "statement": 20,
}

# В python-pptx у RGBColor нет аннотаций типов.
BLUE = RGBColor(0x00, 0x83, 0xC7)  # type: ignore[no-untyped-call]
INK = RGBColor(0x38, 0x39, 0x4A)  # type: ignore[no-untyped-call]
CARD = RGBColor(0xE1, 0xED, 0xFF)  # type: ignore[no-untyped-call]

# Плотная раскладка: больше пунктов или цифр — мельче шрифт.
FEW_ITEMS = 3
LONG_VALUE_CHARS = 8
TITLE_IDX = 0
BODY_IDX = 1

# Кегли под длину текста, чтобы он не вылезал за плейсхолдер. Макет титула
# задаёт 60 pt, а в образце титула шаблона — 32 pt (см. .claude/docs/template.md).
TITLE_SLIDE_PT = 32
TITLE_SLIDE_LONG_PT = 28
TITLE_SLIDE_LONG_CHARS = 70
STATEMENT_LONG_CHARS = 60
STATEMENT_LONG_PT = 36
BULLETS_DENSE_CHARS = 400
BULLETS_DENSE_PT = 18


def _text(segs: list[Segment]) -> str:
    """Текст сегментов без пробелов по краям."""
    return "".join(s.text for s in segs).strip()


def _drop_sample_slides(prs: PresentationType) -> None:
    """Удаляет слайды, если они есть в шаблоне.

    В нашем шаблоне их нет, но TEMPLATE_PATH может указывать на шаблон заказчика
    со слайдами-образцами.
    """
    ids = prs.slides.element
    for sld in list(ids):
        prs.part.drop_rel(sld.rId)
        ids.remove(sld)


def _ph(slide: SlideType, idx: int) -> SlidePlaceholder | None:
    """Плейсхолдер слайда с нужным индексом."""
    for ph in slide.placeholders:
        if ph.placeholder_format.idx == idx:
            return cast("SlidePlaceholder", ph)
    return None


def _remove(shape: BaseShape) -> None:
    """Удаляет фигуру со слайда."""
    element = shape.element
    parent = element.getparent()
    if parent is not None:
        parent.remove(element)


def _add_slide_number(slide: SlideType) -> None:
    """Копирует плейсхолдер номера слайда из макета.

    python-pptx не переносит его сам, а в нём поле slidenum.
    """
    for ph in slide.slide_layout.shapes:
        if (
            ph.is_placeholder
            and ph.placeholder_format.type == PP_PLACEHOLDER.SLIDE_NUMBER
        ):
            slide.shapes.element.append(copy.deepcopy(ph.element))
            return


def _fill_title(slide: SlideType, text: str, size: int | None = None) -> None:
    """Заголовок слайда; size — кегль вместо кегля макета."""
    ph = _ph(slide, TITLE_IDX)
    if ph is not None and not text:
        # Пустой плейсхолдер PowerPoint покажет надписью «Заголовок слайда».
        _remove(ph)
    elif ph is not None:
        ph.text_frame.text = text
        # Текст длиннее рамки PowerPoint и LibreOffice ужимают, а не выпускают.
        ph.text_frame.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE
        if size:
            for r in ph.text_frame.paragraphs[0].runs:
                r.font.size = Pt(size)


def _title_size(s: Slide) -> int | None:
    """Кегль заголовка по виду слайда и длине текста; None — как в макете."""
    n = len(_text(s.title))
    if s.kind in {"title", "closing"}:
        return TITLE_SLIDE_LONG_PT if n > TITLE_SLIDE_LONG_CHARS else TITLE_SLIDE_PT
    if s.kind == "statement" and n > STATEMENT_LONG_CHARS:
        return STATEMENT_LONG_PT
    return None


def _fill_body(
    slide: SlideType, idx: int, lines: list[str], size: int | None = None
) -> None:
    """Строки в плейсхолдер; без строк плейсхолдер удаляется."""
    ph = _ph(slide, idx)
    if ph is None:
        return
    if not lines:
        _remove(ph)
        return
    tf = ph.text_frame
    tf.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE
    tf.text = lines[0]
    for line in lines[1:]:
        tf.add_paragraph().text = line
    if size:
        for p in tf.paragraphs:
            for r in p.runs:
                r.font.size = Pt(size)


def _value_size(value: str, n: int) -> int:
    """Кегль цифры kpi: длинные значения и плотная раскладка — мельче."""
    few = n <= FEW_ITEMS
    if len(value) > LONG_VALUE_CHARS:
        return 32 if few else 26
    return 44 if few else 34


def _kpi_card(
    slide: SlideType, item: Item, box: tuple[Length, Length, Length, Length], n: int
) -> None:
    """Скруглённая карточка с цифрой и подписью."""
    x, y, card_w, card_h = box
    card = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, x, y, card_w, card_h)
    card.adjustments[0] = 0.12
    card.fill.solid()
    card.fill.fore_color.rgb = CARD
    card.line.fill.background()
    card.shadow.inherit = False
    tf = card.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    tf.margin_left = tf.margin_right = Cm(0.5)
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.LEFT
    r = p.add_run()
    r.text = _text(item.value)
    r.font.size = Pt(_value_size(r.text, n))
    r.font.bold = True
    r.font.color.rgb = BLUE
    p2 = tf.add_paragraph()
    p2.alignment = PP_ALIGN.LEFT
    p2.space_before = Pt(6)
    r2 = p2.add_run()
    r2.text = _text(item.text)
    r2.font.size = Pt(18 if n <= FEW_ITEMS else 16)
    r2.font.color.rgb = INK


def _kpi_cards(slide: SlideType, s: Slide) -> None:
    """Карточки ключевых цифр вместо плейсхолдера текста."""
    body = _ph(slide, BODY_IDX)
    left, top, width, height = Cm(2.3), Cm(5.6), Cm(29.2), Cm(11.0)
    if body is not None:
        left, top, width = body.left, body.top + Cm(0.5), body.width
        _remove(body)
    n = len(s.items)
    gap = Cm(0.8)
    card_w = Emu(int((width - gap * (n - 1)) / n))
    card_h = Cm(7.5)
    y = Emu(top + int((height - card_h) / 2) - Cm(1))
    for i, item in enumerate(s.items):
        x = Emu(left + i * (card_w + gap))
        _kpi_card(slide, item, (x, y, card_w, card_h), n)


def _add(prs: PresentationType, s: Slide, *, number: bool) -> None:
    """Слайд документа на нужном макете."""
    slide = prs.slides.add_slide(prs.slide_layouts[LAYOUT[s.kind]])
    if s.transition != "none":
        transition = OxmlElement("p:transition")
        transition.set("spd", "fast")
        effect = OxmlElement(f"p:{s.transition}")
        if s.transition in ("cover", "wipe"):
            effect.set("dir", "d" if s.transition == "wipe" else "l")
        transition.append(effect)
        slide.element.insert_element_before(transition, "p:timing", "p:extLst")
    _fill_title(slide, _text(s.title), _title_size(s))
    if s.kind in {"title", "closing", "section"}:
        _fill_body(slide, BODY_IDX, [_text(s.subtitle)] if _text(s.subtitle) else [])
    elif s.kind == "bullets":
        lines = [_text(i.text) for i in s.items if _text(i.text)]
        size = 24 if len(lines) <= FEW_ITEMS else 20
        if sum(len(line) for line in lines) > BULLETS_DENSE_CHARS:
            size = BULLETS_DENSE_PT
        _fill_body(slide, BODY_IDX, lines, size=size)
    elif s.kind == "kpi":
        # Карточка без цифры (пользователь не заполнил) в файл не попадает.
        items = [i for i in s.items if _text(i.value)]
        if items:
            _kpi_cards(slide, s.model_copy(update={"items": items}))
        else:
            _fill_body(slide, BODY_IDX, [])
    if s.notes:
        slide.notes_slide.notes_text_frame.text = s.notes
    if number:
        _add_slide_number(slide)


def render(deck: Deck, template: Path) -> bytes:
    """Собирает PPTX в памяти: файл сразу уходит в хранилище."""
    prs = Presentation(str(template))
    _drop_sample_slides(prs)
    for i, s in enumerate(deck.slides):
        _add(prs, s, number=i > 0)
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()
