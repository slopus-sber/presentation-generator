"""Сборка нативного PPTX на макетах шаблона министерства.

Фон, логотип и стили текста наследуются из макетов. Генератор только заполняет плейсхолдеры
и рисует скруглённые карточки для ключевых цифр. Слайды-образцы шаблона удаляются.
"""

import copy
import io
from pathlib import Path

from pg_core.models import Deck, Segment, Slide
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.shapes import PP_PLACEHOLDER
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Cm, Pt

# Индексы макетов в шаблоне «Шаблон презентации (стандарт).pptx» (см. .claude/docs/template.md)
LAYOUT = {
    "title": 9,  # 1_Заголовок раздела: титул и финал в образцах
    "closing": 9,
    "section": 10,  # Заголовок раздела
    "bullets": 5,  # Заголовок и объект
    "kpi": 5,
    "statement": 20,  # 4_Только заголовок: крупная фраза на заливке
}

BLUE = RGBColor(0x00, 0x83, 0xC7)
INK = RGBColor(0x38, 0x39, 0x4A)
CARD = RGBColor(0xE1, 0xED, 0xFF)


def _text(segs: list[Segment]) -> str:
    return "".join(s.text for s in segs).strip()


def _drop_sample_slides(prs) -> None:
    ids = prs.slides._sldIdLst
    for sld in list(ids):
        prs.part.drop_rel(sld.rId)
        ids.remove(sld)


def _ph(slide, idx: int):
    for ph in slide.placeholders:
        if ph.placeholder_format.idx == idx:
            return ph
    return None


def _remove(shape) -> None:
    shape._element.getparent().remove(shape._element)


def _add_slide_number(slide) -> None:
    """python-pptx не переносит номер слайда из макета: копируем плейсхолдер с полем slidenum."""
    for ph in slide.slide_layout.placeholders:
        if ph.placeholder_format.type == PP_PLACEHOLDER.SLIDE_NUMBER:
            slide.shapes._spTree.append(copy.deepcopy(ph._element))
            return


def _fill_title(slide, text: str) -> None:
    ph = _ph(slide, 0)
    if ph is not None:
        ph.text_frame.text = text


def _fill_body(slide, idx: int, lines: list[str], size: int | None = None) -> None:
    ph = _ph(slide, idx)
    if ph is None:
        return
    if not lines:
        _remove(ph)
        return
    tf = ph.text_frame
    tf.text = lines[0]
    for line in lines[1:]:
        tf.add_paragraph().text = line
    if size:
        for p in tf.paragraphs:
            for r in p.runs:
                r.font.size = Pt(size)


def _kpi_cards(slide, s: Slide) -> None:
    body = _ph(slide, 1)
    left, top, width, height = Cm(2.3), Cm(5.6), Cm(29.2), Cm(11.0)
    if body is not None:
        left, top, width = body.left, body.top + Cm(0.5), body.width
        _remove(body)
    n = len(s.items)
    gap = Cm(0.8)
    card_w = int((width - gap * (n - 1)) / n)
    card_h = Cm(7.5)
    y = top + int((height - card_h) / 2) - Cm(1)
    for i, item in enumerate(s.items):
        x = left + i * (card_w + gap)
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
        long_value = len(r.text) > 8
        r.font.size = Pt((32 if n <= 3 else 26) if long_value else (44 if n <= 3 else 34))
        r.font.bold = True
        r.font.color.rgb = BLUE
        p2 = tf.add_paragraph()
        p2.alignment = PP_ALIGN.LEFT
        p2.space_before = Pt(6)
        r2 = p2.add_run()
        r2.text = _text(item.text)
        r2.font.size = Pt(18 if n <= 3 else 16)
        r2.font.color.rgb = INK


def _add(prs, s: Slide, number: bool) -> None:
    slide = prs.slides.add_slide(prs.slide_layouts[LAYOUT[s.kind]])
    if s.transition != "none":
        transition = OxmlElement("p:transition")
        transition.set("spd", "fast")
        effect = OxmlElement(f"p:{s.transition}")
        if s.transition in ("cover", "wipe"):
            effect.set("dir", "d" if s.transition == "wipe" else "l")
        transition.append(effect)
        slide.element.insert_element_before(transition, "p:timing", "p:extLst")
    _fill_title(slide, _text(s.title))
    if s.kind in ("title", "closing", "section"):
        _fill_body(slide, 1, [_text(s.subtitle)] if _text(s.subtitle) else [])
    elif s.kind == "bullets":
        lines = [_text(i.text) for i in s.items if _text(i.text)]
        _fill_body(slide, 1, lines, size=24 if len(lines) <= 3 else 20)
    elif s.kind == "kpi":
        if s.items:
            _kpi_cards(slide, s)
        else:
            _fill_body(slide, 1, [])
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
