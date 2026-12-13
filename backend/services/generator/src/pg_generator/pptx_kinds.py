"""Виды слайдов PPTX: список, карточки цифр, диаграммы, этапы и другие."""

import math
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, NamedTuple, cast

from pg_core.models import Item, Slide
from pg_core.numbers import parse_value, split_value
from pptx.chart.chart import Chart
from pptx.chart.data import CategoryChartData, ChartData
from pptx.enum.chart import (
    XL_CHART_TYPE,
    XL_LABEL_POSITION,
    XL_LEGEND_POSITION,
    XL_TICK_LABEL_POSITION,
    XL_TICK_MARK,
)
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.slide import Slide as SlideType
from pptx.util import Cm, Emu, Pt

from .pptx_base import (
    BLUE,
    CARD,
    CHAR_W,
    DEEP,
    FEW_ITEMS,
    INK,
    LAST_PT,
    LINE,
    LONG_VALUE_CHARS,
    MIN_PT,
    NAVY,
    PALE,
    SOFT_BLUE,
    STEPS,
    TEAL,
    TEAL_BLUE,
    WHITE,
    Box,
    Look,
    TextStyle,
    _block,
    _no_margins,
    _number,
    _run,
    _shape,
    _take_area,
    _text,
    _textbox,
    common_size,
    text_height,
)

if TYPE_CHECKING:
    from pptx.shapes.graphfrm import GraphicFrame


# --- Виды слайдов ---


# Начальный кегль цифры kpi: (длинные значения, мало карточек) → пт.
_KPI_START_PT = {
    (True, True): 32,
    (True, False): 26,
    (False, True): 44,
    (False, False): 34,
}


def _kpi_sizes(
    n: int, values: list[str], texts: list[str], area: Box
) -> tuple[float, float]:
    """Общие кегли цифры и подписи для ряда карточек kpi."""
    inner = int((area.w - Cm(0.8) * (n - 1)) / n) - Cm(1.0)
    few = n <= FEW_ITEMS
    long_value = any(len(v) > LONG_VALUE_CHARS for v in values)
    start = _KPI_START_PT[long_value, few]
    v_size = common_size(values, (inner, Cm(2.6)), start, 20)
    # Место под подпись, если карточка займёт всю высоту.
    room = area.h - Cm(0.5) - Cm(1.2) - Pt(v_size * LINE + 6)
    t_size = common_size(texts, (inner, room), 18 if few else MIN_PT, LAST_PT)
    return v_size, t_size


def _kpi_cards(slide: SlideType, s: Slide) -> None:
    """Слайд «Ключевые цифры»: карточки с крупной цифрой и подписью."""
    area = _take_area(slide)
    n = len(s.items)
    gap = Cm(0.8)
    card_w = int((area.w - gap * (n - 1)) / n)
    values = [_text(i.value) for i in s.items]
    texts = [_text(i.text) for i in s.items]
    # Цифра и подпись делят высоту карточки; кегль общий для всех карточек,
    # чтобы ряд выглядел ровно.
    sizes = _kpi_sizes(n, values, texts, area)
    card_h = _kpi_height(texts, card_w - Cm(1.0), sizes, area.h)
    y = area.y + Cm(0.5) + max(0, int((area.h - card_h) / 2) - Cm(1))
    for i in range(n):
        x = area.x + i * (card_w + gap)
        _kpi_card(slide, Box(x, y, card_w, card_h), (values[i], texts[i]), sizes)


def _kpi_height(
    texts: list[str], inner: int, sizes: tuple[float, float], height: int
) -> int:
    """Карточка 7,5 см, а с длинной подписью — выше, но в пределах области."""
    v_size, t_size = sizes
    tallest = max((text_height(t, inner, t_size) for t in texts), default=0)
    need = Cm(1.4) + Pt(v_size * LINE + 6) + tallest
    return max(Cm(7.5), min(height - Cm(0.5), need))


def _kpi_card(
    slide: SlideType, box: Box, content: tuple[str, str], sizes: tuple[float, float]
) -> None:
    """Карточка: крупная цифра и подпись под ней."""
    value, text = content
    v_size, t_size = sizes
    card = _block(slide, box, Look(fill=CARD))
    tf = card.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    tf.margin_left = tf.margin_right = Cm(0.5)
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.LEFT
    _run(p, value, TextStyle(v_size, DEEP, bold=True))
    p2 = tf.add_paragraph()
    p2.alignment = PP_ALIGN.LEFT
    p2.space_before = Pt(6)
    _run(p2, text, TextStyle(t_size))


def number_format(raws: list[str]) -> str:
    """Числовой формат подписей диаграммы по записи чисел в источнике.

    Подписи привязаны к данным: поменяли число во встроенной таблице — подпись
    обновилась сама. Пробел между тысячами и единица — литералы, поэтому не
    зависят от языка PowerPoint; дробная часть отделяется разделителем из
    языковых настроек (в русских — запятой, как в источнике).
    """
    parts = [p for r in raws if (p := split_value(r))]
    units = {p[2] for p in parts}
    unit = units.pop() if len(units) == 1 else ""
    tail = f'" {unit}"' if unit else ""
    decimals = {p[1] for p in parts}
    if len(decimals) > 1:
        # «72,6» и «64» рядом: «Общий» не допишет «64,0».
        return f"General{tail}"
    d = decimals.pop() if decimals else 0
    frac = "." + "0" * d if d else ""
    small = f"0{frac}{tail}"
    grouped = any(re.match(r"\d{1,3}[ \u00a0\u202f]\d{3}", p[0]) for p in parts)
    if not grouped:
        return small
    thousands = f'[>=1000]#" "##0{frac}{tail}'
    values = (parse_value(r) for r in raws)
    top = max((v for v in values if v is not None), default=0)
    # Одна группа «# ##0» давала «1547 919,55»: миллионы — второй группой.
    millions = f'[>=1000000]#" "###" "##0{frac}{tail};' if top >= MILLION else ""
    return f"{millions}{thousands};{small}"


MILLION = 1_000_000

# Больше столбцов или длиннее подписи — диаграмма становится горизонтальной.
CHART_MAX_COLUMNS = 5
CHART_MAX_LABEL = 16
# Подпись значения длиннее («1 147 919,55 тыс.») над вертикальным столбцом
# не помещается и переносится: такие числа рисуем полосами.
CHART_MAX_VALUE = 9
CHART_VALUE_PT = 20
# Доля ширины горизонтальной диаграммы под полосы (остальное — подписи осей)
# и наибольшая доля, которую можно отдать подписи значения.
CHART_PLOT_SHARE = 0.7
CHART_LABEL_SHARE_MAX = 0.6


def _chart(slide: SlideType, s: Slide) -> None:
    """Нативная диаграмма: данные лежат во встроенной таблице."""
    _bar_chart(slide, s, _take_area(slide))


def _bar_chart(slide: SlideType, s: Slide, area: Box) -> None:
    """Столбчатая диаграмма пунктов s в рамке area."""
    pairs = [(i, _number(i.value)) for i in s.items]
    items = [(i, v) for i, v in pairs if v is not None]
    labels = [_text(i.text) or _text(i.value) for i, _ in items]
    values = [v for _, v in items]
    many = len(items) > CHART_MAX_COLUMNS
    value_chars = max((len(_text(i.value)) for i, _ in items), default=0)
    horizontal = (
        many
        or max((len(lb) for lb in labels), default=0) > CHART_MAX_LABEL
        or value_chars > CHART_MAX_VALUE
    )
    # У CategoryChartData в python-pptx нет аннотаций типов.
    data = CategoryChartData(  # type: ignore[no-untyped-call]
        number_format=number_format([_text(i.value) for i, _ in items])
    )
    data.categories = labels
    data.add_series(  # type: ignore[no-untyped-call]
        _text(s.title) or "Значение", values
    )
    kind = XL_CHART_TYPE.BAR_CLUSTERED if horizontal else XL_CHART_TYPE.COLUMN_CLUSTERED
    frame = slide.shapes.add_chart(
        kind,
        Emu(area.x),
        Emu(area.y + Cm(0.3)),
        Emu(area.w),
        Emu(area.h - Cm(0.3)),
        cast("ChartData", data),
    )
    # Аннотация python-pptx неверна: add_chart возвращает рамку с диаграммой.
    chart = cast("GraphicFrame", frame).chart
    _style_chart(chart, data.number_format, values, horizontal=horizontal)
    if horizontal:
        _label_room(chart, values, value_chars, area.w)


def _label_room(chart: Chart, values: list[float], chars: int, width: int) -> None:
    """Запас справа от самой длинной полосы под подпись значения.

    Постоянный запас (18 %) не вмещал длинные числа: подпись наезжала на
    край слайда и переносилась на вторую строку.
    """
    size = chart.plots[0].data_labels.font.size
    pt = size.pt if size is not None else MIN_PT
    label_w = (chars + 1) * pt * CHAR_W
    share = min(label_w / (Emu(width).pt * CHART_PLOT_SHARE), CHART_LABEL_SHARE_MAX)
    top = max(values)
    if top > 0:
        chart.value_axis.maximum_scale = top / (1 - share)


def _style_chart(
    chart: Chart, number_fmt: str, values: list[float], *, horizontal: bool
) -> None:
    """Оформление диаграммы по брендбуку: фирменный синий, подписи значений, оси."""
    count = len(values)
    many = count > CHART_MAX_COLUMNS
    chart.has_legend = False
    chart.has_title = False
    chart.font.size = Pt(MIN_PT)
    chart.font.color.rgb = INK

    plot = chart.plots[0]
    plot.gap_width = 55 if horizontal else 70
    plot.vary_by_categories = False
    series = plot.series[0]
    fill = series.format.fill
    fill.solid()
    fill.fore_color.rgb = BLUE
    series.format.line.fill.background()

    # Подписи значений берутся из данных в формате источника
    # («1,4 млрд», «72,6», «21 430»).
    plot.has_data_labels = True
    labels_fmt = plot.data_labels
    labels_fmt.number_format = number_fmt
    labels_fmt.number_format_is_linked = False
    labels_fmt.show_value = True
    labels_fmt.position = XL_LABEL_POSITION.OUTSIDE_END
    labels_fmt.font.size = Pt(MIN_PT if many else CHART_VALUE_PT)
    labels_fmt.font.bold = True
    labels_fmt.font.color.rgb = DEEP
    # PowerPoint переносит длинную подпись («1 547 919,55 тыс.») на вторую
    # строку; место под неё оставляет _label_room. У DataLabels нет
    # публичного доступа к bodyPr.
    # У подписей данных в python-pptx нет API свойств надписи: берём XML напрямую.
    body = labels_fmt._element.get_or_add_txPr().find(qn("a:bodyPr"))  # noqa: SLF001
    if body is not None:
        body.set("wrap", "none")

    value_axis = chart.value_axis
    value_axis.visible = False
    value_axis.has_major_gridlines = False
    value_axis.minimum_scale = min(0.0, *values)
    value_axis.maximum_scale = max(values) * 1.18 if max(values) > 0 else 1.0

    cat = chart.category_axis
    cat.has_major_gridlines = False
    cat.major_tick_mark = XL_TICK_MARK.NONE
    cat.tick_label_position = XL_TICK_LABEL_POSITION.LOW
    roomy = horizontal or count <= FEW_ITEMS + 1
    cat.tick_labels.font.size = Pt(MIN_PT if roomy else LAST_PT)
    cat.tick_labels.font.color.rgb = INK
    cat.format.line.color.rgb = SOFT_BLUE
    if horizontal:
        # Первая категория сверху, как в списке.
        cat.reverse_order = True


# Цвета секторов круговой диаграммы: соседние заметно различаются,
# все из фирменной палитры.
PIE_COLORS = (BLUE, TEAL, NAVY, SOFT_BLUE, TEAL_BLUE, DEEP)
PIE_LINE_PT = 2
PIE_LEGEND_PT = 20


def _pie(slide: SlideType, s: Slide) -> None:
    """Круговая диаграмма: части одного целого, легенда справа.

    Нативная диаграмма: данные во встроенной таблице, подписи долей
    привязаны к ним так же, как у столбцов.
    """
    area = _take_area(slide)
    items = [(i, v) for i in s.items if (v := _number(i.value)) is not None]
    # У CategoryChartData в python-pptx нет аннотаций типов.
    data = CategoryChartData(  # type: ignore[no-untyped-call]
        number_format=number_format([_text(i.value) for i, _ in items])
    )
    data.categories = [_text(i.text) or _text(i.value) for i, _ in items]
    data.add_series(  # type: ignore[no-untyped-call]
        _text(s.title) or "Доля", [v for _, v in items]
    )
    frame = slide.shapes.add_chart(
        XL_CHART_TYPE.PIE,
        Emu(area.x),
        Emu(area.y),
        Emu(area.w),
        Emu(area.h),
        cast("ChartData", data),
    )
    # Аннотация python-pptx неверна: add_chart возвращает рамку с диаграммой.
    chart = cast("GraphicFrame", frame).chart
    chart.has_title = False
    chart.font.size = Pt(MIN_PT)
    chart.font.color.rgb = INK
    chart.has_legend = True
    chart.legend.position = XL_LEGEND_POSITION.RIGHT
    chart.legend.include_in_layout = False
    chart.legend.font.size = Pt(PIE_LEGEND_PT)

    plot = chart.plots[0]
    plot.vary_by_categories = True
    for k, point in enumerate(plot.series[0].points):
        if k >= len(items):
            break
        point.format.fill.solid()
        point.format.fill.fore_color.rgb = PIE_COLORS[k % len(PIE_COLORS)]
        point.format.line.color.rgb = WHITE
        point.format.line.width = Pt(PIE_LINE_PT)

    plot.has_data_labels = True
    labels_fmt = plot.data_labels
    labels_fmt.number_format = data.number_format
    labels_fmt.number_format_is_linked = False
    labels_fmt.show_value = True
    labels_fmt.position = XL_LABEL_POSITION.OUTSIDE_END
    labels_fmt.font.size = Pt(CHART_VALUE_PT)
    labels_fmt.font.bold = True
    labels_fmt.font.color.rgb = DEEP
    # Подпись доли не переносится на вторую строку (см. _style_chart).
    # У подписей данных в python-pptx нет API свойств надписи: берём XML напрямую.
    body = labels_fmt._element.get_or_add_txPr().find(qn("a:bodyPr"))  # noqa: SLF001
    if body is not None:
        body.set("wrap", "none")


PERCENT_MAX = 100


def _share(item: Item, top_value: float) -> float:
    """Доля для полосы: проценты — от 100, остальные числа — от наибольшего."""
    v = _number(item.value) or 0.0
    raw = _text(item.value)
    if ("%" in raw or "процент" in raw) and top_value <= PERCENT_MAX:
        return max(0.0, min(1.0, v / PERCENT_MAX))
    return max(0.0, min(1.0, v / top_value)) if top_value > 0 else 0.0


# Полосы «Доли в процентах»: колонка значения справа и толщина полосы.
_VALUE_W = Cm(5.0)
_BAR_H = Cm(0.9)


@dataclass(frozen=True, slots=True)
class _Bars:
    """Раскладка полос: ширина дорожки, высота подписи, кегли, наибольшее значение."""

    track_w: int
    label_h: int
    label_size: float
    value_size: float
    top_value: float


def _progress(slide: SlideType, s: Slide) -> None:
    """Слайд «Доли в процентах»: полосы с заполнением по значению."""
    left, top, width, height = _take_area(slide)
    n = len(s.items)
    row = min(Cm(3.0), int(height / n))
    y0 = top + int((height - row * n) / 2)
    bars = _progress_layout(s, width, row)
    for k, item in enumerate(s.items):
        _progress_row(slide, item, (left, y0 + k * row), bars)


def _progress_layout(s: Slide, width: int, row: int) -> _Bars:
    """Общая раскладка полос: кегли подписей и значений одни на всех."""
    track_w = width - _VALUE_W - Cm(0.6)
    label_h = row - _BAR_H - Cm(0.55)
    return _Bars(
        track_w=track_w,
        label_h=label_h,
        label_size=common_size(
            [_text(i.text) for i in s.items], (track_w, label_h), 20
        ),
        value_size=common_size(
            [_text(i.value) for i in s.items], (_VALUE_W, _BAR_H + Cm(1.1)), 32, 20
        ),
        top_value=max((_number(i.value) or 0.0) for i in s.items),
    )


def _progress_row(
    slide: SlideType, item: Item, at: tuple[int, int], bars: _Bars
) -> None:
    """Подпись, дорожка с заполнением по значению и само значение справа."""
    left, y = at
    _textbox(
        slide,
        Box(left, y, bars.track_w, bars.label_h),
        _text(item.text),
        TextStyle(bars.label_size, anchor=MSO_ANCHOR.BOTTOM, min_size=LAST_PT),
    )
    bar_y = y + bars.label_h + Cm(0.2)
    _block(
        slide,
        Box(left, bar_y, bars.track_w, _BAR_H),
        Look(fill=CARD, radius=_BAR_H // 2),
    )
    share = _share(item, bars.top_value)
    if share > 0:
        bar_w = max(_BAR_H, int(bars.track_w * share))
        _block(
            slide, Box(left, bar_y, bar_w, _BAR_H), Look(fill=BLUE, radius=_BAR_H // 2)
        )
    _textbox(
        slide,
        Box(
            left + bars.track_w + Cm(0.6), bar_y - Cm(0.55), _VALUE_W, _BAR_H + Cm(1.1)
        ),
        _text(item.value),
        TextStyle(
            bars.value_size,
            DEEP,
            bold=True,
            heading=True,
            anchor=MSO_ANCHOR.MIDDLE,
            min_size=LAST_PT,
        ),
    )


def _compare(slide: SlideType, s: Slide) -> None:
    """Слайд «Было → стало»: два значения со стрелкой между ними."""
    left, top, width, height = _take_area(slide)
    arrow_gap = Cm(3.6)
    card_w = int((width - arrow_gap) / 2)
    card_h = min(height - Cm(1.0), Cm(9.0))
    y = top + int((height - card_h) / 2)
    for k, item in enumerate(s.items[:2]):
        x = left + k * (card_w + arrow_gap)
        _compare_card(slide, item, Box(x, y, card_w, card_h), after=k == 1)
    _compare_arrow(slide, Box(left + card_w, y, arrow_gap, card_h))


def _compare_arrow(slide: SlideType, gap: Box) -> None:
    """Стрелка «было → стало» по центру зазора между карточками."""
    aw, ah = Cm(2.2), Cm(1.8)
    arrow = Box(gap.x + int((gap.w - aw) / 2), gap.y + int((gap.h - ah) / 2), aw, ah)
    _shape(slide, MSO_SHAPE.RIGHT_ARROW, arrow, Look(fill=SOFT_BLUE, radius=None))


def _compare_card(slide: SlideType, item: Item, box: Box, *, after: bool) -> None:
    """Карточка «было» на светлом или «стало» на тёмном: значение и подпись."""
    pad = Cm(0.9)
    value_h = Cm(3.6)
    text_y = box.y + int(box.h / 2) - Cm(0.2)
    look = Look(fill=DEEP) if after else Look(fill=CARD)
    _block(slide, box, look)
    _textbox(
        slide,
        Box(box.x + pad, text_y - value_h, box.w - 2 * pad, value_h),
        _text(item.value),
        TextStyle(
            60,
            WHITE if after else DEEP,
            bold=True,
            heading=True,
            anchor=MSO_ANCHOR.BOTTOM,
            min_size=28,
        ),
    )
    _textbox(
        slide,
        Box(box.x + pad, text_y + Cm(0.4), box.w - 2 * pad, box.h // 2 - Cm(1.2)),
        _text(item.text),
        TextStyle(22, WHITE if after else INK),
    )


def _timeline(slide: SlideType, s: Slide) -> None:
    """Слайд «Шкала времени»: события на горизонтальной оси."""
    left, top, width, height = _take_area(slide)
    n = len(s.items)
    col = int(width / n)
    line_y = top + int(height * 0.42)
    line_h = Cm(0.16)
    _block(
        slide,
        Box(left + col // 2, line_y - line_h // 2, col * (n - 1), line_h),
        Look(fill=SOFT_BLUE, radius=line_h // 2),
    )
    axis = _timeline_axis(s, Box(left, top, col, height), line_y)
    for k, item in enumerate(s.items):
        column = Box(left + col * k, top, col, height)
        _timeline_event(slide, item, column, axis, last=k == n - 1)


# Точка события на оси и поля колонки события.
_DOT = Cm(1.0)
_EVENT_PAD = Cm(0.25)


@dataclass(frozen=True, slots=True)
class _Axis:
    """Ось шкалы времени: где линия, место под даты и тексты, их кегли."""

    line_y: int
    date_h: int
    text_y: int
    text_h: int
    date_size: float
    text_size: float


def _timeline_axis(s: Slide, column: Box, line_y: int) -> _Axis:
    """Раскладка колонок событий; кегли дат и текстов общие на все события."""
    date_h = line_y - _DOT // 2 - Cm(0.4) - column.y
    text_y = line_y + _DOT // 2 + Cm(0.5)
    text_h = column.y + column.h - text_y
    inner = column.w - 2 * _EVENT_PAD
    return _Axis(
        line_y=line_y,
        date_h=date_h,
        text_y=text_y,
        text_h=text_h,
        date_size=common_size(
            [_text(i.value) for i in s.items], (inner, date_h), 28, 18
        ),
        text_size=common_size(
            [_text(i.text) for i in s.items], (inner, text_h), 20, LAST_PT
        ),
    )


def _timeline_event(
    slide: SlideType, item: Item, column: Box, axis: _Axis, *, last: bool
) -> None:
    """Точка на оси, дата над ней и текст под ней; последняя точка залита."""
    cx = column.x + column.w // 2
    dot = Look(fill=BLUE if last else WHITE, radius=None, line=BLUE, line_width=4)
    _shape(
        slide,
        MSO_SHAPE.OVAL,
        Box(cx - _DOT // 2, axis.line_y - _DOT // 2, _DOT, _DOT),
        dot,
    )
    x = column.x + _EVENT_PAD
    inner = column.w - 2 * _EVENT_PAD
    _textbox(
        slide,
        Box(x, column.y, inner, axis.date_h),
        _text(item.value),
        TextStyle(
            axis.date_size,
            DEEP,
            bold=True,
            heading=True,
            align=PP_ALIGN.CENTER,
            anchor=MSO_ANCHOR.BOTTOM,
            min_size=LAST_PT,
        ),
    )
    _textbox(
        slide,
        Box(x, axis.text_y, inner, axis.text_h),
        _text(item.text),
        TextStyle(axis.text_size, align=PP_ALIGN.CENTER, min_size=LAST_PT),
    )


@dataclass(frozen=True, slots=True)
class _StepLayout:
    """Раскладка карточки этапа: рамка, поля, высота заголовка и кегли."""

    card: Box
    pad: int
    head_h: int
    body_y: int
    head_size: float
    body_size: float


# Расстояние между карточками этапов: в нём стоит стрелка.
_STEP_GAP = Cm(1.0)


def _process_layout(s: Slide, area: Box, heads: list[str]) -> _StepLayout:
    """Размер карточек схемы этапов и кегли их текста."""
    card_w = int((area.w - _STEP_GAP * (len(s.items) - 1)) / len(s.items))
    card_h = min(area.h - Cm(0.6), Cm(9.5))
    pad = Cm(0.5)
    inner = card_w - 2 * pad
    head_size = common_size(heads, (inner, Cm(2.4)), 22, MIN_PT)
    head_h = max((text_height(h, inner, head_size) for h in heads if h), default=0)
    body_y = Cm(1.6) + (head_h + Cm(0.4) if head_h else 0)
    texts = [_text(i.text) for i in s.items]
    body_size = common_size(texts, (inner, card_h - 2 * pad - body_y), 18, LAST_PT)
    # Высота карточек — по самому длинному описанию, чтобы снизу не оставалось
    # пустоты.
    body_h = max((text_height(t, inner, body_size) for t in texts), default=0)
    card_h = max(Cm(6.0), min(card_h, 2 * pad + body_y + body_h + Cm(0.6)))
    y = area.y + int((area.h - card_h) / 2)
    card = Box(area.x, y, card_w, card_h)
    return _StepLayout(card, pad, head_h, body_y, head_size, body_size)


def _process(slide: SlideType, s: Slide) -> None:
    """Слайд «Схема этапов»: шаги по порядку со стрелками."""
    area = _take_area(slide)
    n = len(s.items)
    heads = [_text(i.value) for i in s.items]
    lay = _process_layout(s, area, heads)
    for k, item in enumerate(s.items):
        x = area.x + k * (lay.card.w + _STEP_GAP)
        box = Box(x, lay.card.y, lay.card.w, lay.card.h)
        _process_step(slide, box, (k, heads[k], _text(item.text)), lay)
        if k < n - 1:
            _step_chevron(slide, box)


def _process_step(
    slide: SlideType, box: Box, content: tuple[int, str, str], lay: _StepLayout
) -> None:
    """Карточка этапа: номер, заголовок (если есть) и описание."""
    k, head, text = content
    pad = lay.pad
    inner = box.w - 2 * pad
    white_head = TextStyle(28, WHITE, bold=True, heading=True, min_size=20)
    _block(slide, box, Look(fill=STEPS[k % len(STEPS)]))
    _textbox(
        slide, Box(box.x + pad, box.y + pad, inner, Cm(1.3)), f"{k + 1:02d}", white_head
    )
    if head:
        _textbox(
            slide,
            Box(box.x + pad, box.y + pad + Cm(1.6), inner, lay.head_h),
            head,
            white_head.resized(lay.head_size, LAST_PT),
        )
    cy = box.y + pad + lay.body_y
    _textbox(
        slide,
        Box(box.x + pad, cy, inner, box.y + box.h - pad - cy),
        text,
        TextStyle(lay.body_size, WHITE, min_size=LAST_PT),
    )


def _step_chevron(slide: SlideType, box: Box) -> None:
    """Стрелка к следующему этапу в зазоре справа от карточки."""
    aw, ah = Cm(0.7), Cm(1.2)
    chevron = Box(
        box.x + box.w + int((_STEP_GAP - aw) / 2), box.y + int((box.h - ah) / 2), aw, ah
    )
    _shape(slide, MSO_SHAPE.CHEVRON, chevron, Look(fill=SOFT_BLUE, radius=None))


# Сетка карточек: до 3 в ряд, 4 — квадратом 2 на 2.
CARDS_PER_ROW = 3
CARDS_SQUARE = 4


@dataclass(frozen=True, slots=True)
class _Grid:
    """Сетка карточек: колонки, ряды, размер карточки, поля и кегли."""

    cols: int
    rows: int
    card_w: int
    card_h: int
    y0: int
    body_h: int
    head_size: float
    body_size: float
    pad: int
    gap: int
    badge_gap: int


PAD_CARD = Cm(0.6)
BADGE = Cm(1.3)
BADGE_GAP = Cm(0.4)
CARD_GAP = Cm(0.8)
# В два ряда места под текст вдвое меньше: поля и зазоры уже, иначе пункт
# в 100 символов не помещался даже при наименьшем кегле.
PAD_CARD_TIGHT = Cm(0.45)
BADGE_GAP_TIGHT = Cm(0.2)
CARD_GAP_TIGHT = Cm(0.5)


def _cards_grid(s: Slide, area: Box) -> _Grid:
    """Раскладка карточек по области и общие кегли."""
    cols, rows = _grid_shape(len(s.items))
    pad, gap, badge_gap = (
        (PAD_CARD, CARD_GAP, BADGE_GAP)
        if rows == 1
        else (PAD_CARD_TIGHT, CARD_GAP_TIGHT, BADGE_GAP_TIGHT)
    )
    card_w = int((area.w - gap * (cols - 1)) / cols)
    card_h = min(int((area.h - gap * (rows - 1)) / rows), Cm(8.0))
    y0 = area.y + int((area.h - card_h * rows - gap * (rows - 1)) / 2)
    body_w = card_w - 2 * pad
    body_h = card_h - 2 * pad - BADGE - badge_gap
    head_size, body_size = _grid_fonts(
        s, (card_w - 2 * pad - BADGE - badge_gap, body_w, body_h)
    )
    if rows == 1:
        # В один ряд — высота по содержимому.
        body_h = _one_row_body(s, (body_w, body_h), body_size)
        card_h = max(Cm(5.0), 2 * pad + BADGE + badge_gap + body_h)
        y0 = area.y + int((area.h - card_h) / 2)
    sizes = (head_size, body_size)
    return _Grid(cols, rows, card_w, card_h, y0, body_h, *sizes, pad, gap, badge_gap)


def _grid_shape(n: int) -> tuple[int, int]:
    """Колонки и ряды сетки; четыре карточки — квадратом два на два, а не 3 + 1."""
    cols = 2 if n == CARDS_SQUARE else min(n, CARDS_PER_ROW)
    return cols, math.ceil(n / cols)


def _grid_fonts(s: Slide, room: tuple[int, int, int]) -> tuple[float, float]:
    """Общие кегли заголовков и текстов карточек; room — ширины и высота текста."""
    head_w, body_w, body_h = room
    heads = [_text(i.value) for i in s.items]
    texts = [_text(i.text) for i in s.items]
    head_size = common_size(heads, (head_w, BADGE + Cm(0.2)), 22, MIN_PT)
    body_size = common_size(texts, (body_w, body_h), 18 if any(heads) else 20, LAST_PT)
    return head_size, body_size


def _one_row_body(s: Slide, room: tuple[int, int], body_size: float) -> int:
    """Высота текста карточек в один ряд: по самому длинному, не больше места."""
    body_w, body_h = room
    texts = [_text(i.text) for i in s.items]
    need = max((text_height(t, body_w, body_size) for t in texts), default=0)
    return min(body_h, need + Cm(0.4))


def _badge(slide: SlideType, x: int, y: int, k: int) -> None:
    """Кружок с номером карточки."""
    look = Look(fill=STEPS[k % len(STEPS)], radius=None)
    circle = _shape(slide, MSO_SHAPE.OVAL, Box(x, y, BADGE, BADGE), look)
    tf = circle.text_frame
    _no_margins(tf)
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    tf.paragraphs[0].alignment = PP_ALIGN.CENTER
    style = TextStyle(20, WHITE, bold=True, heading=True)
    _run(tf.paragraphs[0], str(k + 1), style)


def _cards(slide: SlideType, s: Slide) -> None:
    """Слайд «Смысловые блоки»: карточки с номером, заголовком и текстом."""
    area = _take_area(slide)
    g = _cards_grid(s, area)
    for k, item in enumerate(s.items):
        _card(slide, item, k, _card_place(g, k, len(s.items), area), g)


def _card_place(g: _Grid, k: int, n: int, area: Box) -> tuple[int, int]:
    """Левый верхний угол карточки k; неполный последний ряд — по центру."""
    r, c = divmod(k, g.cols)
    in_row = min(g.cols, n - r * g.cols)
    shift = int((g.cols - in_row) * (g.card_w + g.gap) / 2)
    x = area.x + c * (g.card_w + g.gap) + shift
    return x, g.y0 + r * (g.card_h + g.gap)


def _card(slide: SlideType, item: Item, k: int, at: tuple[int, int], g: _Grid) -> None:
    """Карточка: подложка, номер, заголовок (если есть) и текст."""
    x, y = at
    pad = g.pad
    _block(slide, Box(x, y, g.card_w, g.card_h), Look(fill=PALE))
    _badge(slide, x + pad, y + pad, k)
    head = _text(item.value)
    if head:
        head_x = x + pad + BADGE + g.badge_gap
        head_w = g.card_w - 2 * pad - BADGE - g.badge_gap
        head_style = TextStyle(
            g.head_size,
            bold=True,
            heading=True,
            anchor=MSO_ANCHOR.MIDDLE,
            min_size=LAST_PT,
        )
        head_box = Box(head_x, y + pad - Cm(0.1), head_w, BADGE + Cm(0.2))
        _textbox(slide, head_box, head, head_style)
    body_y = y + pad + BADGE + g.badge_gap
    _textbox(
        slide,
        Box(x + pad, body_y, g.card_w - 2 * pad, g.body_h),
        _text(item.text),
        TextStyle(g.body_size, min_size=LAST_PT),
    )


# Главная цифра и не больше 4 пояснений.
FOCUS_POINTS = 4


def _focus(slide: SlideType, s: Slide) -> None:
    """Слайд «Главная цифра»: крупное значение и пояснения рядом."""
    left, top, width, height = _take_area(slide)
    main, points = s.items[0], s.items[1 : 1 + FOCUS_POINTS]
    big_w = Cm(11.5)
    _focus_main(slide, main, Box(left, top, big_w, height))
    px = left + big_w + Cm(1.2)
    _focus_points(slide, points, Box(px, top, left + width - px, height))


def _focus_main(slide: SlideType, main: Item, box: Box) -> None:
    """Главная цифра на тёмном блоке и подпись под ней."""
    left, top, big_w, height = box
    _block(slide, box, Look(fill=DEEP))
    pad = Cm(1.0)
    mid = top + int(height * 0.55)
    _textbox(
        slide,
        Box(left + pad, top + pad, big_w - 2 * pad, mid - top - pad),
        _text(main.value),
        TextStyle(
            72,
            WHITE,
            bold=True,
            heading=True,
            anchor=MSO_ANCHOR.BOTTOM,
            min_size=32,
        ),
    )
    _textbox(
        slide,
        Box(left + pad, mid + Cm(0.3), big_w - 2 * pad, top + height - mid - pad),
        _text(main.text),
        TextStyle(22, WHITE),
    )


def _focus_points(slide: SlideType, points: list[Item], box: Box) -> None:
    """Пояснения к главной цифре строками с цветной меткой слева."""
    px, top, pw, height = box
    row = int(height / max(1, len(points)))
    size = common_size(
        [_text(i.text) for i in points], (pw - Cm(0.9), row - Cm(0.3)), 22
    )
    for k, item in enumerate(points):
        y = top + k * row
        mark_h = min(Cm(1.6), row - Cm(0.6))
        _block(
            slide,
            Box(px, y + int((row - mark_h) / 2), Cm(0.28), mark_h),
            Look(fill=TEAL if k % 2 else BLUE, radius=Cm(0.14)),
        )
        _textbox(
            slide,
            Box(px + Cm(0.9), y + Cm(0.15), pw - Cm(0.9), row - Cm(0.3)),
            _text(item.text),
            TextStyle(size, anchor=MSO_ANCHOR.MIDDLE, min_size=LAST_PT),
        )


# Связный текст: не больше 3 колонок.
COLUMNS_MAX = 3
COLUMN_GAP = Cm(1.4)
COLUMN_MARK = Box(0, 0, Cm(2.4), Cm(0.22))


def _columns(slide: SlideType, s: Slide) -> None:
    """Текст в колонках: цветная метка, подзаголовок и абзац.

    Без подложек, чтобы вид читался как текст, а не как набор карточек.
    """
    area = _take_area(slide)
    items = s.items[:COLUMNS_MAX]
    n = len(items)
    col_w = int((area.w - COLUMN_GAP * (n - 1)) / n)
    heads = [_text(i.value) for i in items]
    texts = [_text(i.text) for i in items]
    fonts = _column_fonts((heads, texts), (col_w, area.h), wide=n < COLUMNS_MAX)
    # Блок колонок — по центру области, как сетка карточек.
    need = max((text_height(t, col_w, fonts.body_size) for t in texts), default=0)
    top = area.y + max(0, int((area.h - fonts.body_off - need - Cm(0.4)) / 2))
    for k in range(n):
        x = area.x + k * (col_w + COLUMN_GAP)
        box = Box(x, top, col_w, area.y + area.h - top)
        _column(slide, k, box, (heads[k], texts[k]), fonts)


class _ColumnFonts(NamedTuple):
    """Кегли колонок, высота подзаголовков и отступ абзаца от метки."""

    head_size: float
    head_h: int
    body_off: int
    body_size: float


# Подзаголовок колонки — под цветной меткой.
_HEAD_OFF = COLUMN_MARK.h + Cm(0.6)


def _column_fonts(
    content: tuple[list[str], list[str]], room: tuple[int, int], *, wide: bool
) -> _ColumnFonts:
    """Общие кегли подзаголовков и абзацев для колонок шириной col_w."""
    heads, texts = content
    col_w, height = room
    head_size = common_size(heads, (col_w, Cm(2.8)), 26 if wide else 24, MIN_PT)
    head_h = max((text_height(h, col_w, head_size) for h in heads if h), default=0)
    body_off = _HEAD_OFF + (head_h + Cm(0.5) if head_h else 0)
    body_size = common_size(texts, (col_w, height - body_off), 24 if wide else 22)
    return _ColumnFonts(head_size, head_h, body_off, body_size)


def _column(
    slide: SlideType,
    k: int,
    box: Box,
    content: tuple[str, str],
    fonts: _ColumnFonts,
) -> None:
    """Колонка: цветная метка, подзаголовок (если есть) и абзац до низа области."""
    head, text = content
    mark = Box(box.x, box.y, COLUMN_MARK.w, COLUMN_MARK.h)
    _block(slide, mark, Look(fill=TEAL if k % 2 else BLUE, radius=mark.h // 2))
    if head:
        _textbox(
            slide,
            Box(box.x, box.y + _HEAD_OFF, box.w, fonts.head_h),
            head,
            TextStyle(fonts.head_size, DEEP, bold=True, heading=True, min_size=LAST_PT),
        )
    body_y = box.y + fonts.body_off
    _textbox(
        slide,
        Box(box.x, body_y, box.w, box.y + box.h - body_y),
        text,
        TextStyle(fonts.body_size, min_size=LAST_PT),
    )
