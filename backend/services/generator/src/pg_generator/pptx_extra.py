"""Виды слайдов PPTX: таблица, график, галочки и стрелки, выводы, цитата."""

from collections.abc import Callable
from typing import TYPE_CHECKING, cast

from pg_core.models import Item, Slide
from pg_core.numbers import parse_value
from pptx.chart.chart import Chart
from pptx.chart.data import CategoryChartData, ChartData
from pptx.chart.plot import LinePlot
from pptx.chart.series import LineSeries
from pptx.dml.color import RGBColor
from pptx.enum.chart import (
    XL_CHART_TYPE,
    XL_LABEL_POSITION,
    XL_MARKER_STYLE,
    XL_TICK_LABEL_POSITION,
    XL_TICK_MARK,
)
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.oxml.xmlchemy import OxmlElement
from pptx.slide import Slide as SlideType
from pptx.table import Table
from pptx.util import Cm, Emu, Pt

from .pptx_base import (
    AREA,
    BLUE,
    DEEP,
    INK,
    LAST_PT,
    LINE,
    MIN_PT,
    PALE,
    SOFT_BLUE,
    STEPS,
    TEAL,
    TITLE_IDX,
    WHITE,
    Box,
    Look,
    TextStyle,
    _block,
    _body_size,
    _no_margins,
    _number,
    _ph,
    _run,
    _shape,
    _take_area,
    _text,
    _textbox,
    common_size,
    fit_size,
    text_height,
)
from .pptx_kinds import _bar_chart, number_format

if TYPE_CHECKING:
    from pptx.shapes.graphfrm import GraphicFrame
    from pptx.table import _Cell


# --- Таблица ---

TABLE_HEAD_PT = 22
TABLE_BODY_PT = 22
# Строка не ниже этого: тонкие строки читаются хуже.
TABLE_ROW_MIN = Cm(1.25)
TABLE_ROW_ROOMY = Cm(1.7)
# Поля ячейки: по краям и сверху-снизу.
CELL_PAD_X = Cm(0.3)
CELL_PAD_Y = Cm(0.15)
TABLE_LINE_PT = 1
# Доля ширины первого столбца (названия строк) — по длине текста, в пределах.
FIRST_COL_MIN = 0.22
FIRST_COL_MAX = 0.4


def _table_widths(rows: list[list[str]], width: int) -> list[int]:
    """Ширины столбцов: первый — по длине названий строк, остальные поровну."""
    n = len(rows[0])
    if n == 1:
        return [width]
    longest = [max((len(r[c]) for r in rows), default=0) for c in range(n)]
    share = longest[0] / max(1, sum(longest))
    first = int(width * max(FIRST_COL_MIN, min(FIRST_COL_MAX, share)))
    rest = int((width - first) / (n - 1))
    return [first] + [rest] * (n - 1)


def _cell_line(cell: "_Cell", color: RGBColor) -> None:
    """Тонкая линия под ячейкой; границы идут в tcPr перед заливкой."""
    tc_pr = cell._tc.get_or_add_tcPr()  # noqa: SLF001 — у ячейки нет API границ
    for tag in ("a:lnL", "a:lnR", "a:lnT", "a:lnB"):
        ln = OxmlElement(tag)
        ln.set("w", str(int(Pt(TABLE_LINE_PT))))
        if tag == "a:lnB":
            fill = OxmlElement("a:solidFill")
            clr = OxmlElement("a:srgbClr")
            clr.set("val", str(color))
            fill.append(clr)
            ln.append(fill)
        else:
            ln.append(OxmlElement("a:noFill"))
        tc_pr.insert(len(tc_pr) - len(tc_pr.findall(qn("a:solidFill"))), ln)


def _table_cell(cell: "_Cell", text: str, style: TextStyle, fill: RGBColor) -> None:
    """Ячейка таблицы: текст, заливка, поля и линия снизу."""
    cell.fill.solid()  # type: ignore[no-untyped-call]  # в python-pptx без аннотаций
    cell.fill.fore_color.rgb = fill
    cell.margin_left = cell.margin_right = CELL_PAD_X
    cell.margin_top = cell.margin_bottom = CELL_PAD_Y
    cell.vertical_anchor = MSO_ANCHOR.MIDDLE
    tf = cell.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = style.align
    if text:
        _run(p, text, style)
    _cell_line(cell, SOFT_BLUE)


def _table(slide: SlideType, s: Slide) -> None:
    """Нативная таблица: шапка на синей заливке, строки через одну с подложкой.

    Остаётся таблицей PowerPoint: строки и столбцы правятся штатно.
    """
    area = _take_area(slide)
    rows = _table_rows(s.items)
    widths, inner, size = _table_fit(rows, area)
    # Немного строк — выше строки, чтобы таблица не выглядела полоской.
    row_min = max(TABLE_ROW_MIN, min(TABLE_ROW_ROOMY, int(area.h / len(rows))))
    heights = [max(row_min, _row_height(r, inner, size)) for r in rows]
    top = area.y + max(0, int((area.h - sum(heights)) / 2))
    frame = slide.shapes.add_table(
        len(rows), len(widths), Emu(area.x), Emu(top), Emu(area.w), Emu(sum(heights))
    )
    _fill_table(frame.table, rows, (widths, heights), size)


def _table_rows(items: list[Item]) -> list[list[str]]:
    """Текст ячеек: первый столбец из value, недостающие ячейки — пустые."""
    n = max(1, len(items[0].cells))
    return [
        [_text(i.value), *(_text(c) for c in i.cells[:n]), *[""] * (n - len(i.cells))]
        for i in items
    ]


def _table_fit(rows: list[list[str]], area: Box) -> tuple[list[int], list[int], float]:
    """Ширины столбцов, ширины текста в ячейках и общий кегль таблицы."""
    widths = _table_widths(rows, area.w)
    inner = [w - 2 * CELL_PAD_X for w in widths]
    return widths, inner, _table_size(rows, inner, area.h)


def table_fits(items: list[Item]) -> bool:
    """Помещается ли таблица в область слайда хотя бы при самом мелком кегле."""
    rows = _table_rows(items)
    _, inner, size = _table_fit(rows, AREA)
    return sum(_row_height(r, inner, size) for r in rows) <= AREA.h


def _fill_table(
    table: Table,
    rows: list[list[str]],
    sizes: tuple[list[int], list[int]],
    size: float,
) -> None:
    """Ширины, высоты и оформление ячеек: шапка на синем, строки через одну."""
    widths, heights = sizes
    # Своё оформление вместо стиля таблицы по умолчанию.
    table.first_row = True
    table.horz_banding = False
    for c, w in enumerate(widths):
        table.columns[c].width = Emu(w)
    for r, (row, h) in enumerate(zip(rows, heights, strict=True)):
        table.rows[r].height = Emu(h)
        fill = _row_fill(r)
        for c, text in enumerate(row):
            _table_cell(table.cell(r, c), text, _cell_style(r, c, text, size), fill)


def _row_fill(r: int) -> RGBColor:
    """Заливка строки: шапка на синем, дальше строки через одну с подложкой."""
    if r == 0:
        return DEEP
    return PALE if r % 2 == 0 else WHITE


def _table_size(rows: list[list[str]], inner: list[int], height: int) -> float:
    """Один кегль на всю таблицу: самый тесный столбец задаёт его."""
    size: float = TABLE_BODY_PT
    while size > LAST_PT:
        if sum(_row_height(r, inner, size) for r in rows) <= height:
            break
        size -= 1
    return size


def _cell_style(r: int, c: int, text: str, size: float) -> TextStyle:
    """Шапка — белым на синем, первый столбец — синим, числа — по центру."""
    if r == 0:
        return TextStyle(
            max(size, min(TABLE_HEAD_PT, size + 1)),
            WHITE,
            bold=True,
            heading=True,
            align=PP_ALIGN.CENTER if c else PP_ALIGN.LEFT,
        )
    numeric = c > 0 and parse_value(text) is not None
    return TextStyle(
        size,
        DEEP if c == 0 else INK,
        bold=c == 0 or numeric,
        heading=False,
        align=PP_ALIGN.CENTER if numeric else PP_ALIGN.LEFT,
    )


def _row_height(row: list[str], inner: list[int], size: float) -> int:
    """Высота строки таблицы по самой высокой ячейке."""
    tallest = max(
        text_height(t or " ", w, size) for t, w in zip(row, inner, strict=True)
    )
    return max(TABLE_ROW_MIN, tallest + 2 * CELL_PAD_Y + Cm(0.1))


# --- Линейный график ---

LINE_WIDTH_PT = 3
LINE_MARKER = 9
# Запас по вертикали над и под линией в долях размаха значений.
LINE_PAD = 0.25


def _line(slide: SlideType, s: Slide) -> None:
    """Линейный график динамики: нативная диаграмма с подписями значений."""
    area = _take_area(slide)
    data, values = _line_data(s)
    frame = slide.shapes.add_chart(
        XL_CHART_TYPE.LINE_MARKERS,
        Emu(area.x),
        Emu(area.y + Cm(0.3)),
        Emu(area.w),
        Emu(area.h - Cm(0.3)),
        cast("ChartData", data),
    )
    chart = cast("GraphicFrame", frame).chart
    chart.has_legend = False
    chart.has_title = False
    chart.font.size = Pt(MIN_PT)
    chart.font.color.rgb = INK
    plot = cast("LinePlot", chart.plots[0])
    _style_line(cast("LineSeries", plot.series[0]))
    _line_labels(plot, data.number_format)
    _line_axes(chart, values)


def _line_data(s: Slide) -> tuple[CategoryChartData, list[float]]:
    """Точки графика: подписи по оси и значения пунктов, где есть число."""
    items = [(i, v) for i in s.items if (v := _number(i.value)) is not None]
    values = [v for _, v in items]
    # У CategoryChartData в python-pptx нет аннотаций типов.
    data = CategoryChartData(  # type: ignore[no-untyped-call]
        number_format=number_format([_text(i.value) for i, _ in items])
    )
    data.categories = [_text(i.text) or str(k + 1) for k, (i, _) in enumerate(items)]
    data.add_series(  # type: ignore[no-untyped-call]
        _text(s.title) or "Значение", values
    )
    return data, values


def _style_line(series: LineSeries) -> None:
    """Линия и круглые маркеры фирменного бирюзового цвета."""
    series.smooth = False
    series.format.line.color.rgb = TEAL
    series.format.line.width = Pt(LINE_WIDTH_PT)
    marker = series.marker
    marker.style = XL_MARKER_STYLE.CIRCLE
    marker.size = LINE_MARKER
    marker.format.fill.solid()
    marker.format.fill.fore_color.rgb = TEAL
    marker.format.line.color.rgb = WHITE


def _line_labels(plot: LinePlot, fmt: str) -> None:
    """Подписи значений над точками."""
    plot.has_data_labels = True
    labels_fmt = plot.data_labels
    labels_fmt.number_format = fmt
    labels_fmt.number_format_is_linked = False
    labels_fmt.show_value = True
    labels_fmt.position = XL_LABEL_POSITION.ABOVE
    labels_fmt.font.size = Pt(MIN_PT)
    labels_fmt.font.bold = True
    labels_fmt.font.color.rgb = DEEP


def _line_axes(chart: Chart, values: list[float]) -> None:
    """Ось значений скрыта с запасом сверху и снизу; ось подписей — снизу."""
    lo, hi = min(values), max(values)
    pad = (hi - lo) * LINE_PAD or abs(hi) * LINE_PAD or 1.0
    value_axis = chart.value_axis
    value_axis.visible = False
    value_axis.has_major_gridlines = False
    value_axis.minimum_scale = 0.0 if lo - pad < 0 <= lo else lo - pad
    value_axis.maximum_scale = hi + pad
    cat = chart.category_axis
    cat.has_major_gridlines = False
    cat.major_tick_mark = XL_TICK_MARK.NONE
    cat.tick_label_position = XL_TICK_LABEL_POSITION.LOW
    cat.tick_labels.font.size = Pt(MIN_PT)
    cat.tick_labels.font.color.rgb = INK
    cat.format.line.color.rgb = SOFT_BLUE


# --- Пункты с галочками и со стрелками ---

MARK = Cm(1.3)
MARK_GAP = Cm(0.7)
LIST_ROW_MAX = Cm(3.2)
CHECK_LINE_PT = 3


def _check_mark(slide: SlideType, x: int, y: int, size: int) -> None:
    """Галочка в квадрате со скруглением, как в образце шаблона."""
    _block(
        slide,
        Box(x, y, size, size),
        Look(line=TEAL, line_width=CHECK_LINE_PT, radius=size // 6),
    )
    pts = [(0.24, 0.52), (0.43, 0.7), (0.78, 0.3)]
    builder = slide.shapes.build_freeform(
        x + int(size * pts[0][0]), y + int(size * pts[0][1])
    )
    builder.add_line_segments(
        [(x + int(size * px), y + int(size * py)) for px, py in pts[1:]], close=False
    )
    tick = builder.convert_to_shape()
    tick.fill.background()
    tick.line.color.rgb = BLUE
    tick.line.width = Pt(CHECK_LINE_PT + 1)
    tick.shadow.inherit = False


def _chevron_mark(slide: SlideType, x: int, y: int, size: int, k: int) -> None:
    """Шеврон-маркер пункта; цвета чередуются."""
    box = Box(x + size // 6, y + size // 8, size * 2 // 3, size * 3 // 4)
    _shape(slide, MSO_SHAPE.CHEVRON, box, Look(fill=STEPS[k % 2], radius=None))


def _marked_rows(
    slide: SlideType,
    items: list[Item],
    area: Box,
    mark: Callable[[SlideType, int, int, int, int], None],
) -> None:
    """Пункты строками: маркер слева, заголовок и пояснение справа."""
    n = len(items)
    row = min(LIST_ROW_MAX, int(area.h / max(1, n)))
    y0 = area.y + int((area.h - row * n) / 2)
    text_x = area.x + MARK + MARK_GAP
    text_w = area.x + area.w - text_x
    heads = [_text(i.value) for i in items]
    texts = [_text(i.text) for i in items]
    sizes = _marked_sizes(heads, texts, text_w, row)
    for k in range(n):
        y = y0 + k * row
        mark(slide, area.x, y + Cm(0.1), MARK, k)
        _marked_row(
            slide,
            Box(text_x, y, text_w, row),
            (heads[k], texts[k]),
            sizes,
        )


def _marked_sizes(
    heads: list[str], texts: list[str], text_w: int, row: int
) -> tuple[int, float, float]:
    """Высота заголовка строки и общие кегли заголовков и пояснений."""
    both = any(heads) and any(texts)
    head_h = int(row * 0.45) if both else row - Cm(0.2)
    head_size = common_size(heads, (text_w, head_h), 24, LAST_PT)
    text_size = common_size(
        texts, (text_w, row - (head_h if any(heads) else 0) - Cm(0.2)), 20, LAST_PT
    )
    return head_h, head_size, text_size


def _marked_row(
    slide: SlideType,
    row: Box,
    texts: tuple[str, str],
    fit: tuple[int, float, float],
) -> None:
    """Строка пункта справа от маркера: заголовок, под ним пояснение."""
    head, text = texts
    head_h, head_size, text_size = fit
    cy = row.y
    if head:
        h = head_h if text else row.h - Cm(0.2)
        _textbox(
            slide,
            Box(row.x, cy, row.w, h if text else MARK + Cm(0.2)),
            head,
            TextStyle(
                head_size,
                DEEP,
                bold=True,
                heading=True,
                anchor=MSO_ANCHOR.BOTTOM if text else MSO_ANCHOR.MIDDLE,
                min_size=LAST_PT,
            ),
        )
        cy += h + Cm(0.1)
    if text:
        _textbox(
            slide,
            Box(row.x, cy, row.w, row.y + row.h - cy - Cm(0.1)),
            text,
            TextStyle(text_size, min_size=LAST_PT),
        )


def _checklist(slide: SlideType, s: Slide) -> None:
    """Пункты с галочками (образец 9)."""
    _marked_rows(
        slide,
        s.items,
        _take_area(slide),
        lambda sl, x, y, size, _k: _check_mark(sl, x, y, size),
    )


def _chevrons(slide: SlideType, s: Slide) -> None:
    """Пункты со стрелками-шевронами (образец 10)."""
    _marked_rows(slide, s.items, _take_area(slide), _chevron_mark)


# --- Цифры и пояснения, диаграмма с выводами ---

BLOCK_LINE_PT = 1.5


BLOCK_GAP = Cm(0.8)
BLOCK_PAD = Cm(0.6)


def _split_mixed(items: list[Item]) -> tuple[list[Item], list[Item]]:
    """Пункты с цифрой и пункты-пояснения."""
    numbers = [i for i in items if _text(i.value)]
    texts = [i for i in items if not _text(i.value) and _text(i.text)]
    return numbers, texts


def _blocks_grid(area: Box, n: int, *, has_texts: bool) -> tuple[int, int]:
    """Ширина колонки цифр и высота одного блока: блоки делят высоту поровну."""
    left_w = int(area.w * 0.38) if has_texts else area.w
    return left_w, int((area.h - BLOCK_GAP * (n - 1)) / max(1, n))


def blocks_fit(items: list[Item]) -> bool:
    """Помещаются ли подписи цифр в свои блоки при самом мелком кегле."""
    numbers, texts = _split_mixed(items)
    left_w, block_h = _blocks_grid(AREA, len(numbers), has_texts=bool(texts))
    value_size, cap_size = _block_sizes(numbers, left_w, block_h)
    cap_h = block_h - 2 * BLOCK_PAD - Pt(value_size * LINE)
    inner = left_w - 2 * BLOCK_PAD
    return all(text_height(_text(i.text), inner, cap_size) <= cap_h for i in numbers)


def _blocks(slide: SlideType, s: Slide) -> None:
    """Цифры в блоках слева и пояснения одним блоком справа (образцы 7 и 11)."""
    area = _take_area(slide)
    numbers, texts = _split_mixed(s.items)
    gap = BLOCK_GAP
    left_w, block_h = _blocks_grid(area, len(numbers), has_texts=bool(texts))
    value_size, cap_size = _block_sizes(numbers, left_w, block_h)
    look = Look(fill=WHITE, line=BLUE, line_width=BLOCK_LINE_PT)
    _number_blocks(
        slide,
        numbers,
        Box(area.x, area.y, left_w, block_h),
        (gap, value_size, cap_size),
        look,
    )
    if texts:
        x = area.x + left_w + gap
        _texts_block(slide, texts, Box(x, area.y, area.x + area.w - x, area.h), look)


def _block_sizes(numbers: list[Item], width: int, height: int) -> tuple[float, float]:
    """Общие кегли цифр и подписей в блоках заданного размера."""
    pad = BLOCK_PAD
    inner = width - 2 * pad
    value_size = common_size(
        [_text(i.value) for i in numbers], (inner, int(height * 0.5)), 40, 24
    )
    cap_h = height - 2 * pad - Pt(value_size * LINE)
    cap_size = common_size(
        [_text(i.text) for i in numbers], (inner, cap_h), 20, LAST_PT
    )
    return value_size, cap_size


def _number_blocks(
    slide: SlideType,
    numbers: list[Item],
    first: Box,
    sizes: tuple[int, float, float],
    look: Look,
) -> None:
    """Цифры в блоках друг под другом; first — место первого блока."""
    gap, value_size, cap_size = sizes
    pad = BLOCK_PAD
    inner = first.w - 2 * pad
    value_h = Pt(value_size * LINE)
    cap_h = first.h - 2 * pad - value_h
    for k, item in enumerate(numbers):
        y = first.y + k * (first.h + gap)
        _block(slide, Box(first.x, y, first.w, first.h), look)
        _textbox(
            slide,
            Box(first.x + pad, y + pad, inner, value_h),
            _text(item.value),
            TextStyle(value_size, DEEP, bold=True, heading=True, min_size=24),
        )
        _textbox(
            slide,
            Box(first.x + pad, y + pad + value_h, inner, cap_h),
            _text(item.text),
            TextStyle(cap_size, min_size=LAST_PT),
        )


def _texts_block(slide: SlideType, texts: list[Item], place: Box, look: Look) -> None:
    """Пояснения одним блоком справа от цифр."""
    _block(slide, place, look)
    lines = [_text(i.text) for i in texts]
    if len(lines) > 1:
        # Брендбук: из маркеров — только цифры с точкой.
        lines = [f"{k}. {t}" for k, t in enumerate(lines, 1)]
    pad = Cm(0.8)
    box = Box(place.x + pad, place.y + pad, place.w - 2 * pad, place.h - 2 * pad)
    size = _body_size(lines, (box.w, box.h), 24)
    tb = slide.shapes.add_textbox(Emu(box.x), Emu(box.y), Emu(box.w), Emu(box.h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    _no_margins(tf)
    for k, line in enumerate(lines):
        p = tf.paragraphs[0] if k == 0 else tf.add_paragraph()
        if k:
            p.space_before = Pt(size * 0.6)
        _run(p, line, TextStyle(size))


def _insights(slide: SlideType, s: Slide) -> None:
    """Диаграмма слева, выводы с галочками справа (образец 6)."""
    area = _take_area(slide)
    numbers, texts = _split_mixed(s.items)
    chart_w = int(area.w * 0.58)
    gap = Cm(1.0)
    chart = s.model_copy(update={"items": numbers})
    _bar_chart(slide, chart, Box(area.x, area.y, chart_w, area.h))
    x = area.x + chart_w + gap
    points = [Item(id=i.id, text=i.text) for i in texts]
    _marked_rows(
        slide,
        points,
        Box(x, area.y, area.x + area.w - x, area.h),
        lambda sl, mx, my, size, _k: _check_mark(sl, mx, my, size),
    )


# --- Цитата ---

QUOTE_PT = 36
QUOTE_AUTHOR_PT = 20
# Заголовок цитаты — сверху, как у содержательных слайдов, а не в середине
# макета: середину занимает сама цитата.
QUOTE_TITLE = Box(Cm(2.3), Cm(1.0), Cm(26.1), Cm(3.0))
QUOTE_TITLE_PT = 32


def _quote_title(slide: SlideType) -> None:
    """Заголовок цитаты — в полосе над ней, кегль по длине."""
    ph = _ph(slide, TITLE_IDX)
    if ph is None:
        return
    ph.left, ph.top, ph.width, ph.height = (Emu(v) for v in QUOTE_TITLE)
    ph.text_frame.vertical_anchor = MSO_ANCHOR.MIDDLE
    text = ph.text_frame.text
    size = fit_size(text, (QUOTE_TITLE.w, QUOTE_TITLE.h), QUOTE_TITLE_PT, line=1.0)
    for r in ph.text_frame.paragraphs[0].runs:
        r.font.size = Pt(size)


def _quote(slide: SlideType, s: Slide) -> None:
    """Цитата крупным белым текстом на синей заливке (образцы 15 и 20)."""
    item = s.items[0]
    _quote_title(slide)
    top = QUOTE_TITLE.y + QUOTE_TITLE.h + Cm(1.0)
    left = QUOTE_TITLE.x
    width = Cm(27.5)
    bottom = Cm(16.8)
    author = _text(item.value)
    quote = f"«{_text(item.text).strip('«»"„“ ')}»"
    author_h = text_height(author, width, QUOTE_AUTHOR_PT) if author else 0
    room = bottom - top - Cm(0.7) - (author_h + Cm(0.8) if author else 0)
    size = fit_size(quote, (width, room), QUOTE_PT, min_size=24)
    quote_h = min(room, text_height(quote, width, size))
    # Метка, цитата и автор одной группой по центру свободного места.
    y = top + max(0, int((room - quote_h) / 2))
    _block(slide, Box(left, y, Cm(2.4), Cm(0.22)), Look(fill=WHITE, radius=Cm(0.11)))
    y += Cm(0.7)
    _textbox(
        slide,
        Box(left, y, width, quote_h),
        quote,
        TextStyle(size, WHITE, heading=True, min_size=24),
    )
    if author:
        _textbox(
            slide,
            Box(left, y + quote_h + Cm(0.8), width, author_h),
            author,
            TextStyle(QUOTE_AUTHOR_PT, WHITE, bold=True, min_size=LAST_PT),
        )
