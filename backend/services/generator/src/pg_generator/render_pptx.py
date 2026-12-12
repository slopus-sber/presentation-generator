"""Сборка нативного PPTX на макетах шаблона министерства.

Фон, логотип и стили текста наследуются из макетов. Генератор заполняет плейсхолдеры и рисует
визуальные блоки нативными объектами PowerPoint: скруглённые фигуры, стрелки и диаграммы
с данными во встроенной таблице. Всё остаётся редактируемым. Слайды-образцы шаблона удаляются.

Оформление — по брендбуку: фирменная палитра, градиент синий → бирюзовый, одинаковое скругление
у всех смысловых блоков, текст не мельче 16 pt (14 pt — только если иначе не помещается).
"""

import copy
import io
import math
import re
from pathlib import Path

from pg_core.models import Deck, Item, Segment, Slide
from pg_core.numbers import parse_value, split_value, unit_key
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LABEL_POSITION, XL_TICK_LABEL_POSITION, XL_TICK_MARK
from pptx.enum.shapes import MSO_SHAPE, PP_PLACEHOLDER
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Cm, Emu, Pt

# Индексы макетов в шаблоне «Шаблон презентации (стандарт).pptx» (см. .claude/docs/template.md)
LAYOUT = {
    "title": 9,  # 1_Заголовок раздела: титул и финал в образцах
    "closing": 9,
    "section": 10,  # Заголовок раздела
    "statement": 20,  # 4_Только заголовок: крупная фраза на заливке
}
CONTENT_LAYOUT = 5  # Заголовок и объект: все остальные виды

# Фирменная палитра (brandbook.md)
BLUE = RGBColor(0x00, 0x83, 0xC7)
DEEP = RGBColor(0x00, 0x6C, 0xA2)
TEAL_BLUE = RGBColor(0x17, 0x9D, 0xC1)
TEAL = RGBColor(0x2C, 0xB6, 0xB8)
MINT = RGBColor(0x5B, 0xCE, 0xCE)
SOFT_BLUE = RGBColor(0x81, 0xB2, 0xFC)
INK = RGBColor(0x38, 0x39, 0x4A)
CARD = RGBColor(0xE1, 0xED, 0xFF)
PALE = RGBColor(0xEF, 0xF6, 0xF8)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
NAVY = RGBColor(0x00, 0x5A, 0x89)
STEPS = [NAVY, DEEP, BLUE, TEAL_BLUE]  # этапы схемы: от тёмно-синего к бирюзовому; белый текст читается на всех

RADIUS = Cm(0.45)  # одинаковое скругление у всех блоков
HEADING_FONT = "+mj-lt"  # Geologica Roman из темы шаблона

# Область содержимого макета «Заголовок и объект» (плейсхолдер idx 1), если в макете его нет.
AREA = (Cm(2.3), Cm(5.1), Cm(29.2), Cm(12.1))


NBSP = "\u00a0"
_SHORT_WORD = re.compile(r"(?<![\w-])([\w«(]{1,2}) (?=\S)")
# Управляющие символы (вставка из Word, PDF) python-pptx записал бы как «_x0001_».
# Одиночные суррогаты и U+FFFE/U+FFFF недопустимы в XML и роняют сборку.
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff\ufffe\uffff]")


def _clean(text: str) -> str:
    return _CONTROL.sub("", text)


def _text(segs: list[Segment]) -> str:
    """Текст поля; короткие предлоги и союзы («в», «и», «по») не остаются висеть в конце строки."""
    return _SHORT_WORD.sub(lambda m: m.group(1) + NBSP, _clean("".join(s.text for s in segs)).strip())


# --- Работа с шаблоном ---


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
            el = copy.deepcopy(ph._element)
            # id из макета может совпасть с id нарисованной фигуры — PowerPoint тогда предлагает «восстановить» файл
            el.nvSpPr.cNvPr.id = max((sh.shape_id for sh in slide.shapes), default=1) + 1
            slide.shapes._spTree.append(el)
            return


TITLE_SIZE = 44  # кегль заголовка в мастере шаблона (titleStyle)


def _fill_title(slide, text: str, fit: bool = False) -> None:
    """Заголовок в плейсхолдер макета. fit — уменьшить кегль, если текст не влезает в рамку
    (иначе длинный заголовок наезжает на содержимое: PowerPoint не пересчитывает автоподбор при открытии)."""
    ph = _ph(slide, 0)
    if ph is None:
        return
    ph.text_frame.text = text
    if fit and text:
        size = fit_size(text, ph.width - Cm(0.5), ph.height - Cm(0.26), TITLE_SIZE, min_size=24, line=1.0)
        if size < TITLE_SIZE:
            for r in ph.text_frame.paragraphs[0].runs:
                r.font.size = Pt(size)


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
        # Подбираем кегль, при котором все пункты помещаются в область (отступ маркера ~1 см, интервал между пунктами).
        w, h = ph.width - Cm(1.3), ph.height - Cm(0.3)
        while size > 14 and sum(text_lines(t, w, size) for t in lines) * size * 1.2 + len(lines) * size * 0.5 > Emu(h).pt:
            size -= 1
        for p in tf.paragraphs:
            for r in p.runs:
                r.font.size = Pt(size)


def _take_area(slide) -> tuple[int, int, int, int]:
    """Границы плейсхолдера содержимого; сам плейсхолдер убираем — вместо него рисуем фигуры."""
    body = _ph(slide, 1)
    if body is None:
        return AREA
    area = (body.left, body.top, body.width, body.height)
    _remove(body)
    return area


# --- Текст и фигуры ---


CHAR_W = 0.64  # средняя ширина знака Geologica в долях кегля (с запасом на полужирное начертание)
WORD_W = 0.68  # то же для одного длинного слова (по замерам рендера PowerPoint)


def text_lines(text: str, width: int, size: float) -> int:
    """Оценка числа строк при переносе по словам."""
    per_line = max(1.0, Emu(width).pt / (size * CHAR_W))
    lines = 0
    for part in text.split("\n"):
        n, used = 1, 0.0
        for word in part.replace(NBSP, " ").split():
            w = len(word)
            if used and used + 1 + w > per_line:
                n, used = n + 1, float(w)
            else:
                used += (1 if used else 0) + w
        lines += n
    return lines


def fit_size(text: str, width: int, height: int, size: float, min_size: float = 16, line: float = 1.2) -> float:
    """Кегль, при котором текст по оценке помещается в рамку и длинные слова не рвутся.

    PowerPoint не пересчитывает автоподбор при открытии файла, поэтому подбираем кегль сами.
    """
    w_pt, h_pt = Emu(width).pt, Emu(height).pt
    longest = max((len(w) for w in re.split(r"[ \t\n]+", text)), default=0)  # с предлогом через NBSP
    while size > min_size:
        if longest * size * WORD_W <= w_pt and text_lines(text, width, size) * size * line <= h_pt:
            break
        size -= 1
    return max(size, min_size)


def common_size(texts: list[str], width: int, height: int, size: float, min_size: float = 16) -> float:
    """Один кегль для однотипных подписей: по самой длинной, чтобы блоки выглядели ровно."""
    return min((fit_size(t, width, height, size, min_size) for t in texts if t), default=size)


def text_height(text: str, width: int, size: float, line: float = 1.2) -> int:
    return int(Pt(text_lines(text, width, size) * size * line))


def _no_margins(tf, x: int = 0, y: int = 0) -> None:
    tf.margin_left = tf.margin_right = x
    tf.margin_top = tf.margin_bottom = y


def _run(p, text: str, size: float, color: RGBColor = INK, bold: bool = False, heading: bool = False):
    r = p.add_run()
    r.text = text
    r.font.size = Pt(size)
    r.font.bold = bold
    r.font.color.rgb = color
    if heading:
        r.font.name = HEADING_FONT
    return r


def _textbox(slide, x, y, w, h, text: str, size: float, *, color=INK, bold=False, heading=False,
             align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP, min_size: float = 16):
    tb = slide.shapes.add_textbox(x, y, w, h)
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    _no_margins(tf)
    p = tf.paragraphs[0]
    p.alignment = align
    _run(p, text, fit_size(text, w, h, size, min_size), color, bold, heading)
    return tb


def _shape(slide, kind, x, y, w, h, fill: RGBColor | None = None, *, radius: int | None = RADIUS,
           gradient: tuple[RGBColor, RGBColor] | None = None, angle: float = 0, line: RGBColor | None = None,
           line_width: float = 0):
    shp = slide.shapes.add_shape(kind, x, y, w, h)
    if kind == MSO_SHAPE.ROUNDED_RECTANGLE and radius is not None:
        shp.adjustments[0] = min(0.5, radius / max(1, min(w, h)))
    if gradient:
        shp.fill.gradient()
        shp.fill.gradient_angle = angle
        stops = shp.fill.gradient_stops
        stops[0].color.rgb, stops[0].position = gradient[0], 0
        stops[1].color.rgb, stops[1].position = gradient[1], 1.0
    elif fill is not None:
        shp.fill.solid()
        shp.fill.fore_color.rgb = fill
    else:
        shp.fill.background()
    if line is not None:
        shp.line.color.rgb = line
        shp.line.width = Pt(line_width)
    else:
        shp.line.fill.background()
    shp.shadow.inherit = False
    return shp


def _block(slide, x, y, w, h, **kw):
    return _shape(slide, MSO_SHAPE.ROUNDED_RECTANGLE, x, y, w, h, **kw)


def _number(segs: list[Segment]) -> float | None:
    return parse_value(_text(segs))


# --- Виды слайдов ---


def _kpi_cards(slide, s: Slide) -> None:
    left, top, width, height = _take_area(slide)
    top += Cm(0.5)
    n = len(s.items)
    gap = Cm(0.8)
    card_w = int((width - gap * (n - 1)) / n)
    inner = card_w - Cm(1.0)
    values = [_text(i.value) for i in s.items]
    texts = [_text(i.text) for i in s.items]
    # Цифра и подпись делят высоту карточки; кегль общий для всех карточек, чтобы ряд выглядел ровно.
    long_value = any(len(v) > 8 for v in values)
    v_size = common_size(values, inner, Cm(2.6), (32 if n <= 3 else 26) if long_value else (44 if n <= 3 else 34), 20)
    room = height - Cm(0.5) - Cm(1.2) - Pt(v_size * 1.2 + 6)  # под подпись, если карточка займёт всю высоту
    t_size = common_size(texts, inner, room, 18 if n <= 3 else 16, 14)
    # Карточка 7,5 см, а с длинной подписью — выше, но в пределах области содержимого.
    need = Cm(1.4) + Pt(v_size * 1.2 + 6) + max((text_height(t, inner, t_size) for t in texts), default=0)
    card_h = max(Cm(7.5), min(height - Cm(0.5), need))
    y = top + max(0, int((height - card_h) / 2) - Cm(1))
    for i, item in enumerate(s.items):
        x = left + i * (card_w + gap)
        card = _block(slide, x, y, card_w, card_h, fill=CARD)
        tf = card.text_frame
        tf.word_wrap = True
        tf.vertical_anchor = MSO_ANCHOR.MIDDLE
        tf.margin_left = tf.margin_right = Cm(0.5)
        p = tf.paragraphs[0]
        p.alignment = PP_ALIGN.LEFT
        _run(p, values[i], v_size, BLUE, bold=True)
        p2 = tf.add_paragraph()
        p2.alignment = PP_ALIGN.LEFT
        p2.space_before = Pt(6)
        _run(p2, texts[i], t_size)


def number_format(raws: list[str]) -> str:
    """Числовой формат подписей диаграммы по записи чисел в источнике.

    Подписи привязаны к данным: поменяли число во встроенной таблице — подпись обновилась сама.
    Пробел между тысячами и единица — литералы, поэтому не зависят от языка PowerPoint;
    дробная часть отделяется разделителем из языковых настроек (в русских — запятой, как в источнике).
    """
    parts = [p for r in raws if (p := split_value(r))]
    units = {p[2] for p in parts}
    unit = units.pop() if len(units) == 1 else ""
    tail = f'" {unit}"' if unit else ""
    decimals = {p[1] for p in parts}
    if len(decimals) > 1:  # «72,6» и «64» рядом: «Общий» не допишет «64,0»
        return f"General{tail}"
    d = decimals.pop() if decimals else 0
    frac = "." + "0" * d if d else ""
    small = f"0{frac}{tail}"
    grouped = any(re.match(r"\d{1,3}[ \u00a0\u202f]\d{3}", p[0]) for p in parts)
    return f'[>=1000]#" "##0{frac}{tail};{small}' if grouped else small


def _chart(slide, s: Slide) -> None:
    """Нативная диаграмма: данные лежат во встроенной таблице и правятся в PowerPoint."""
    left, top, width, height = _take_area(slide)
    items = [(i, _number(i.value)) for i in s.items]
    items = [(i, v) for i, v in items if v is not None]
    labels = [_text(i.text) or _text(i.value) for i, _ in items]
    values = [v for _, v in items]
    horizontal = len(items) > 5 or max((len(lb) for lb in labels), default=0) > 16
    data = CategoryChartData(number_format=number_format([_text(i.value) for i, _ in items]))
    data.categories = labels
    data.add_series(_text(s.title) or "Значение", values)
    kind = XL_CHART_TYPE.BAR_CLUSTERED if horizontal else XL_CHART_TYPE.COLUMN_CLUSTERED
    frame = slide.shapes.add_chart(kind, left, top + Cm(0.3), width, height - Cm(0.3), data)
    chart = frame.chart
    chart.has_legend = False
    chart.has_title = False
    chart.font.size = Pt(16)
    chart.font.color.rgb = INK

    plot = chart.plots[0]
    plot.gap_width = 55 if horizontal else 70
    plot.vary_by_categories = False
    series = plot.series[0]
    fill = series.format.fill
    fill.gradient()
    fill.gradient_angle = 0 if horizontal else 90
    fill.gradient_stops[0].color.rgb = BLUE
    fill.gradient_stops[1].color.rgb = TEAL
    series.format.line.fill.background()

    # Подписи значений берутся из данных в формате источника («1,4 млрд», «72,6», «21 430»).
    plot.has_data_labels = True
    labels_fmt = plot.data_labels
    labels_fmt.number_format = data.number_format
    labels_fmt.number_format_is_linked = False
    labels_fmt.show_value = True
    labels_fmt.position = XL_LABEL_POSITION.OUTSIDE_END
    labels_fmt.font.size = Pt(20 if len(items) <= 5 else 16)
    labels_fmt.font.bold = True
    labels_fmt.font.color.rgb = DEEP

    value_axis = chart.value_axis
    value_axis.visible = False
    value_axis.has_major_gridlines = False
    value_axis.minimum_scale = min(0.0, min(values))
    value_axis.maximum_scale = max(values) * 1.18 if max(values) > 0 else 1.0

    cat = chart.category_axis
    cat.has_major_gridlines = False
    cat.major_tick_mark = XL_TICK_MARK.NONE
    cat.tick_label_position = XL_TICK_LABEL_POSITION.LOW
    cat.tick_labels.font.size = Pt(16 if horizontal or len(items) <= 4 else 14)
    cat.tick_labels.font.color.rgb = INK
    cat.format.line.color.rgb = SOFT_BLUE
    if horizontal:
        cat.reverse_order = True  # первая категория сверху, как в списке


def _share(item: Item, top_value: float) -> float:
    """Доля для полосы: проценты — от 100, остальные числа — от наибольшего."""
    v = _number(item.value) or 0.0
    raw = _text(item.value)
    if ("%" in raw or "процент" in raw) and top_value <= 100:
        return max(0.0, min(1.0, v / 100))
    return max(0.0, min(1.0, v / top_value)) if top_value > 0 else 0.0


def _progress(slide, s: Slide) -> None:
    left, top, width, height = _take_area(slide)
    n = len(s.items)
    row = min(Cm(3.0), int(height / n))
    y0 = top + int((height - row * n) / 2)
    value_w = Cm(5.0)
    track_w = width - value_w - Cm(0.6)
    bar_h = Cm(0.9)
    top_value = max((_number(i.value) or 0.0) for i in s.items)
    label_h = row - bar_h - Cm(0.55)
    label_size = common_size([_text(i.text) for i in s.items], track_w, label_h, 20)
    value_size = common_size([_text(i.value) for i in s.items], value_w, bar_h + Cm(1.1), 32, 20)
    for k, item in enumerate(s.items):
        y = y0 + k * row
        _textbox(slide, left, y, track_w, label_h, _text(item.text), label_size, anchor=MSO_ANCHOR.BOTTOM, min_size=14)
        bar_y = y + label_h + Cm(0.2)
        _block(slide, left, bar_y, track_w, bar_h, fill=CARD, radius=bar_h // 2)
        share = _share(item, top_value)
        if share > 0:
            _block(slide, left, bar_y, max(bar_h, int(track_w * share)), bar_h, radius=bar_h // 2,
                   gradient=(BLUE, TEAL), angle=0)
        _textbox(slide, left + track_w + Cm(0.6), bar_y - Cm(0.55), value_w, bar_h + Cm(1.1), _text(item.value),
                 value_size, color=DEEP, bold=True, heading=True, anchor=MSO_ANCHOR.MIDDLE, min_size=14)


def _compare(slide, s: Slide) -> None:
    left, top, width, height = _take_area(slide)
    arrow_gap = Cm(3.6)
    card_w = int((width - arrow_gap) / 2)
    card_h = min(height - Cm(1.0), Cm(9.0))
    y = top + int((height - card_h) / 2)
    pad = Cm(0.9)
    for k, item in enumerate(s.items[:2]):
        x = left + k * (card_w + arrow_gap)
        after = k == 1
        _block(slide, x, y, card_w, card_h, fill=None if after else CARD, gradient=(BLUE, TEAL) if after else None, angle=45)
        color = WHITE if after else DEEP
        value_h = Cm(3.6)
        text_y = y + int(card_h / 2) - Cm(0.2)
        _textbox(slide, x + pad, text_y - value_h, card_w - 2 * pad, value_h, _text(item.value), 60,
                 color=color, bold=True, heading=True, anchor=MSO_ANCHOR.BOTTOM, min_size=28)
        _textbox(slide, x + pad, text_y + Cm(0.4), card_w - 2 * pad, card_h / 2 - Cm(1.2), _text(item.text), 22,
                 color=WHITE if after else INK)
    aw, ah = Cm(2.2), Cm(1.8)
    _shape(slide, MSO_SHAPE.RIGHT_ARROW, left + card_w + int((arrow_gap - aw) / 2), y + int((card_h - ah) / 2), aw, ah,
           fill=SOFT_BLUE, radius=None)


def _timeline(slide, s: Slide) -> None:
    left, top, width, height = _take_area(slide)
    n = len(s.items)
    col = int(width / n)
    line_y = top + int(height * 0.42)
    line_h = Cm(0.16)
    _block(slide, left + int(col / 2), line_y - line_h // 2, col * (n - 1), line_h, fill=SOFT_BLUE, radius=line_h // 2)
    d = Cm(1.0)
    pad = Cm(0.25)
    date_h = line_y - d // 2 - Cm(0.4) - top
    text_y = line_y + d // 2 + Cm(0.5)
    date_size = common_size([_text(i.value) for i in s.items], col - 2 * pad, date_h, 28, 18)
    text_size = common_size([_text(i.text) for i in s.items], col - 2 * pad, top + height - text_y, 20, 14)
    for k, item in enumerate(s.items):
        cx = left + col * k + int(col / 2)
        last = k == n - 1
        _shape(slide, MSO_SHAPE.OVAL, cx - d // 2, line_y - d // 2, d, d, fill=BLUE if last else WHITE, radius=None,
               line=BLUE, line_width=4)
        _textbox(slide, left + col * k + pad, top, col - 2 * pad, date_h, _text(item.value), date_size,
                 color=DEEP, bold=True, heading=True, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.BOTTOM, min_size=14)
        _textbox(slide, left + col * k + pad, text_y, col - 2 * pad, top + height - text_y, _text(item.text),
                 text_size, align=PP_ALIGN.CENTER, min_size=14)


def _process(slide, s: Slide) -> None:
    left, top, width, height = _take_area(slide)
    n = len(s.items)
    gap = Cm(1.0)
    card_w = int((width - gap * (n - 1)) / n)
    card_h = min(height - Cm(0.6), Cm(9.5))
    y = top + int((height - card_h) / 2)
    colors = STEPS[-n:] if n <= len(STEPS) else STEPS
    pad = Cm(0.5)
    inner = card_w - 2 * pad
    heads = [_text(i.value) for i in s.items]
    head_size = common_size(heads, inner, Cm(2.4), 22, 16)
    head_h = max((text_height(h, inner, head_size) for h in heads if h), default=0)
    body_y = Cm(1.6) + (head_h + Cm(0.4) if head_h else 0)
    body_size = common_size([_text(i.text) for i in s.items], inner, card_h - 2 * pad - body_y, 18, 14)
    # Высота карточек — по самому длинному описанию, чтобы снизу не оставалось пустоты.
    body_h = max((text_height(_text(i.text), inner, body_size) for i in s.items), default=0)
    card_h = max(Cm(6.0), min(card_h, 2 * pad + body_y + body_h + Cm(0.6)))
    y = top + int((height - card_h) / 2)
    for k, item in enumerate(s.items):
        x = left + k * (card_w + gap)
        _block(slide, x, y, card_w, card_h, fill=colors[k % len(colors)])
        _textbox(slide, x + pad, y + pad, inner, Cm(1.3), f"{k + 1:02d}", 28, color=WHITE, bold=True, heading=True,
                 min_size=20)
        if heads[k]:
            _textbox(slide, x + pad, y + pad + Cm(1.6), inner, head_h, heads[k], head_size, color=WHITE, bold=True,
                     heading=True, min_size=14)
        cy = y + pad + body_y
        _textbox(slide, x + pad, cy, inner, y + card_h - pad - cy, _text(item.text), body_size, color=WHITE, min_size=14)
        if k < n - 1:
            aw, ah = Cm(0.7), Cm(1.2)
            _shape(slide, MSO_SHAPE.CHEVRON, x + card_w + int((gap - aw) / 2), y + int((card_h - ah) / 2), aw, ah,
                   fill=SOFT_BLUE, radius=None)


def _cards(slide, s: Slide) -> None:
    left, top, width, height = _take_area(slide)
    n = len(s.items)
    cols = n if n <= 3 else 2 if n == 4 else 3
    rows = math.ceil(n / cols)
    gap = Cm(0.8)
    card_w = int((width - gap * (cols - 1)) / cols)
    card_h = min(int((height - gap * (rows - 1)) / rows), Cm(8.0))
    y0 = top + int((height - card_h * rows - gap * (rows - 1)) / 2)
    pad = Cm(0.6)
    badge = Cm(1.3)
    head_w = card_w - 2 * pad - badge - Cm(0.4)
    body_h = card_h - 2 * pad - badge - Cm(0.4)
    has_heads = any(_text(i.value) for i in s.items)
    head_size = common_size([_text(i.value) for i in s.items], head_w, badge + Cm(0.2), 22, 16)
    body_size = common_size([_text(i.text) for i in s.items], card_w - 2 * pad, body_h, 18 if has_heads else 20, 14)
    if rows == 1:  # в один ряд — высота по содержимому
        need = max((text_height(_text(i.text), card_w - 2 * pad, body_size) for i in s.items), default=0)
        body_h = min(body_h, need + Cm(0.4))
        card_h = max(Cm(5.0), 2 * pad + badge + Cm(0.4) + body_h)
        y0 = top + int((height - card_h) / 2)
    for k, item in enumerate(s.items):
        r, c = divmod(k, cols)
        in_row = min(cols, n - r * cols)  # неполный последний ряд — по центру
        x = left + c * (card_w + gap) + int((cols - in_row) * (card_w + gap) / 2)
        y = y0 + r * (card_h + gap)
        _block(slide, x, y, card_w, card_h, fill=PALE)
        circle = _shape(slide, MSO_SHAPE.OVAL, x + pad, y + pad, badge, badge, fill=BLUE if k % 2 == 0 else TEAL,
                        radius=None)
        tf = circle.text_frame
        _no_margins(tf)
        tf.vertical_anchor = MSO_ANCHOR.MIDDLE
        tf.paragraphs[0].alignment = PP_ALIGN.CENTER
        _run(tf.paragraphs[0], str(k + 1), 20, WHITE, bold=True, heading=True)
        head, body = _text(item.value), _text(item.text)
        if head:
            _textbox(slide, x + pad + badge + Cm(0.4), y + pad - Cm(0.1), head_w, badge + Cm(0.2), head, head_size,
                     bold=True, heading=True, anchor=MSO_ANCHOR.MIDDLE, min_size=14)
        _textbox(slide, x + pad, y + pad + badge + Cm(0.4), card_w - 2 * pad, body_h, body, body_size, min_size=14)


def _focus(slide, s: Slide) -> None:
    left, top, width, height = _take_area(slide)
    main, points = s.items[0], s.items[1:5]
    big_w = Cm(11.5)
    _block(slide, left, top, big_w, height, gradient=(BLUE, TEAL), angle=45)
    pad = Cm(1.0)
    mid = top + int(height * 0.55)
    _textbox(slide, left + pad, top + pad, big_w - 2 * pad, mid - top - pad, _text(main.value), 72, color=WHITE,
             bold=True, heading=True, anchor=MSO_ANCHOR.BOTTOM, min_size=32)
    _textbox(slide, left + pad, mid + Cm(0.3), big_w - 2 * pad, top + height - mid - pad, _text(main.text), 22,
             color=WHITE, min_size=16)
    px = left + big_w + Cm(1.2)
    pw = left + width - px
    n = max(1, len(points))
    row = int(height / n)
    size = common_size([_text(i.text) for i in points], pw - Cm(0.9), row - Cm(0.3), 22)
    for k, item in enumerate(points):
        y = top + k * row
        mark_h = min(Cm(1.6), row - Cm(0.6))
        _block(slide, px, y + int((row - mark_h) / 2), Cm(0.28), mark_h, fill=TEAL if k % 2 else BLUE, radius=Cm(0.14))
        _textbox(slide, px + Cm(0.9), y + Cm(0.15), pw - Cm(0.9), row - Cm(0.3), _text(item.text), size,
                 anchor=MSO_ANCHOR.MIDDLE, min_size=14)


VISUALS = {
    "kpi": _kpi_cards,
    "chart": _chart,
    "progress": _progress,
    "compare": _compare,
    "timeline": _timeline,
    "process": _process,
    "cards": _cards,
    "focus": _focus,
}
MIN_ITEMS = {"chart": 2, "progress": 1, "compare": 2, "timeline": 2, "process": 2, "cards": 1, "focus": 1, "kpi": 1}


def _visual_ok(s: Slide) -> bool:
    """Хватает ли данных для рисунка; иначе слайд выводится списком."""
    items = [i for i in s.items if _text(i.value) or _text(i.text)]
    if len(items) < MIN_ITEMS[s.kind]:
        return False
    if s.kind in ("chart", "progress") and any(_number(i.value) is None for i in items):
        return False
    if s.kind == "chart" and len({unit_key(_text(i.value)) for i in items}) > 1:
        return False  # разные единицы на одной оси
    if s.kind == "focus" and not _text(items[0].value):
        return False  # главной цифры нет — показывать нечего
    return True


def _as_lines(s: Slide) -> list[str]:
    out = []
    for i in s.items:
        value, text = _text(i.value), _text(i.text)
        out.append(f"{value} — {text}" if value and text else value or text)
    return [line for line in out if line]


def _add(prs, s: Slide, number: bool) -> None:
    slide = prs.slides.add_slide(prs.slide_layouts[LAYOUT.get(s.kind, CONTENT_LAYOUT)])
    _fill_title(slide, _text(s.title), fit=LAYOUT.get(s.kind, CONTENT_LAYOUT) == CONTENT_LAYOUT)
    if s.kind in ("title", "closing", "section"):
        _fill_body(slide, 1, [_text(s.subtitle)] if _text(s.subtitle) else [])
    elif s.kind in VISUALS:
        visual = s.model_copy(update={"items": [i for i in s.items if _text(i.value) or _text(i.text)]})
        if _visual_ok(visual):
            VISUALS[s.kind](slide, visual)
        else:
            lines = _as_lines(s)
            _fill_body(slide, 1, lines, size=24 if len(lines) <= 3 else 20)
    elif s.kind == "bullets":
        lines = [_text(i.text) for i in s.items if _text(i.text)]
        _fill_body(slide, 1, lines, size=24 if len(lines) <= 3 else 20)
    if s.notes:
        slide.notes_slide.notes_text_frame.text = _clean(s.notes)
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
