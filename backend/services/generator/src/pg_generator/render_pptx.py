"""Сборка нативного PPTX на макетах шаблона министерства.

Фон, логотип и стили текста наследуются из макетов. Генератор заполняет
плейсхолдеры и рисует визуальные блоки нативными объектами PowerPoint:
скруглённые фигуры, стрелки и диаграммы с данными во встроенной таблице.
Всё остаётся редактируемым.

Оформление — по брендбуку: сплошные цвета фирменной палитры без градиентов,
одинаковое скругление у всех смысловых блоков, текст не мельче 16 pt
(14 pt — только если иначе не помещается).
"""

import copy
import io
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple, cast

from pg_core.models import Deck, Item, Segment, Slide
from pg_core.numbers import parse_value, split_value, unit_key
from pptx import Presentation
from pptx.chart.chart import Chart
from pptx.chart.data import CategoryChartData, ChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import (
    XL_CHART_TYPE,
    XL_LABEL_POSITION,
    XL_LEGEND_POSITION,
    XL_MARKER_STYLE,
    XL_TICK_LABEL_POSITION,
    XL_TICK_MARK,
)
from pptx.enum.shapes import MSO_SHAPE, PP_PLACEHOLDER
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.oxml.xmlchemy import BaseOxmlElement, OxmlElement
from pptx.presentation import Presentation as PresentationType
from pptx.shapes.autoshape import Shape
from pptx.shapes.base import BaseShape
from pptx.shapes.placeholder import SlidePlaceholder
from pptx.slide import Slide as SlideType
from pptx.slide import SlideLayout
from pptx.text.text import TextFrame, _Paragraph
from pptx.util import Cm, Emu, Pt

if TYPE_CHECKING:
    from pptx.shapes.graphfrm import GraphicFrame
    from pptx.table import _Cell

# Шаблон министерства без слайдов: только мастер, макеты, тема и шрифты
# Geologica. Собран из «Шаблон презентации (стандарт).pptx»
# (см. .claude/docs/template.md).
TEMPLATE = Path(__file__).parent / "assets" / "template.pptx"

# Индексы макетов в шаблоне (см. .claude/docs/template.md):
# 9 — 1_Заголовок раздела (титул и финал в образцах), 10 — Заголовок раздела,
# 20 — 4_Только заголовок (крупная фраза на заливке).
LAYOUT = {
    "title": 9,
    "closing": 9,
    # 1_Только заголовок: синяя заливка, белый текст (образец 15).
    "quote": 17,
    "section": 10,
    "statement": 20,
}
# Заголовок и объект: все остальные виды.
CONTENT_LAYOUT = 5
TITLE_IDX = 0
BODY_IDX = 1

# Фирменная палитра (brandbook.md). В python-pptx у RGBColor нет аннотаций типов.
BLUE = RGBColor(0x00, 0x83, 0xC7)  # type: ignore[no-untyped-call]
DEEP = RGBColor(0x00, 0x6C, 0xA2)  # type: ignore[no-untyped-call]
TEAL_BLUE = RGBColor(0x17, 0x9D, 0xC1)  # type: ignore[no-untyped-call]
TEAL = RGBColor(0x2C, 0xB6, 0xB8)  # type: ignore[no-untyped-call]
SOFT_BLUE = RGBColor(0x81, 0xB2, 0xFC)  # type: ignore[no-untyped-call]
INK = RGBColor(0x38, 0x39, 0x4A)  # type: ignore[no-untyped-call]
CARD = RGBColor(0xE1, 0xED, 0xFF)  # type: ignore[no-untyped-call]
PALE = RGBColor(0xEF, 0xF6, 0xF8)  # type: ignore[no-untyped-call]
WHITE = RGBColor(0xFF, 0xFF, 0xFF)  # type: ignore[no-untyped-call]
NAVY = RGBColor(0x00, 0x5A, 0x89)  # type: ignore[no-untyped-call]
# Заливки под белым текстом: контраст не ниже 4,5:1 (WCAG AA для любого кегля).
# У BLUE (4,1:1) и TEAL (2,4:1) белый текст не проходит.
STEPS = [NAVY, DEEP]

# Одинаковое скругление у всех блоков.
RADIUS = Cm(0.45)
# Geologica Roman из темы шаблона.
HEADING_FONT = "+mj-lt"

# Кегль заголовка в мастере шаблона (titleStyle) и самый мелкий при подгонке.
TITLE_SIZE = 44
TITLE_MIN_SIZE = 24
# Макет титула задаёт 60 pt, а в образце титула шаблона — 32 pt
# (см. .claude/docs/template.md).
TITLE_SLIDE_PT = 32
TITLE_SLIDE_LONG_PT = 28
TITLE_SLIDE_LONG_CHARS = 70
STATEMENT_LONG_CHARS = 60
STATEMENT_LONG_PT = 36

# Кегли текста: обычный минимум и крайний, если иначе не влезает. Основной
# текст слайдов — не меньше 18 pt (доступность, см. .claude/docs/accessibility.md).
MIN_PT = 18
LAST_PT = 18
# Плотная раскладка: больше пунктов — мельче шрифт.
FEW_ITEMS = 3
LONG_VALUE_CHARS = 8
# Межстрочный интервал в долях кегля.
LINE = 1.2

NBSP = "\u00a0"
# Мягкий перенос: невидим, пока слово не разорвано; PowerPoint и LibreOffice
# переносят по нему с дефисом.
SHY = "\u00ad"
_LETTERS = re.compile(r"[^\W\d_]+")
_VOWELS = frozenset("аеёиоуыэюяaeiouy")
# После «й», «ь», «ъ» перенос можно, перед ними — нельзя.
_SIGNS = frozenset("йьъ")
_SHORT_WORD = re.compile(r"(?<![\w-])([\w«(]{1,2}) (?=\S)")
# Управляющие символы (вставка из Word, PDF) python-pptx записал бы как «_x0001_».
# Одиночные суррогаты и U+FFFE/U+FFFF недопустимы в XML и роняют сборку.
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff￾￿]")


class Box(NamedTuple):
    """Прямоугольник на слайде в EMU."""

    x: int
    y: int
    w: int
    h: int


@dataclass(frozen=True, slots=True)
class TextStyle:
    """Оформление текста в надписи."""

    size: float
    color: RGBColor = INK
    bold: bool = False
    heading: bool = False
    align: PP_ALIGN = PP_ALIGN.LEFT
    anchor: MSO_ANCHOR = MSO_ANCHOR.TOP
    min_size: float = MIN_PT

    def resized(self, size: float, min_size: float | None = None) -> "TextStyle":
        """Тот же стиль другим кеглем (и с другим нижним пределом кегля)."""
        if min_size is None:
            min_size = self.min_size
        return replace(self, size=size, min_size=min_size)


@dataclass(frozen=True, slots=True)
class Look:
    """Заливка, контур и скругление фигуры; без заливки фигура прозрачная."""

    fill: RGBColor | None = None
    radius: int | None = RADIUS
    line: RGBColor | None = None
    line_width: float = 0


# Область содержимого макета «Заголовок и объект» (плейсхолдер idx 1),
# если в макете его нет.
AREA = Box(Cm(2.3), Cm(5.1), Cm(29.2), Cm(12.1))


def _clean(text: str) -> str:
    """Текст без символов, недопустимых в XML."""
    return _CONTROL.sub("", text)


def _nbsp(m: re.Match[str]) -> str:
    """Неразрывный пробел после найденного короткого слова."""
    return m.group(1) + NBSP


def _text(segs: list[Segment]) -> str:
    """Текст поля.

    Короткие предлоги и союзы («в», «и», «по») не остаются висеть в конце строки.
    """
    return _SHORT_WORD.sub(_nbsp, _clean("".join(s.text for s in segs)).strip())


# --- Работа с шаблоном ---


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


def _add_slide_number(slide: SlideType, layout: SlideLayout) -> None:
    """Копирует плейсхолдер номера слайда из макета.

    python-pptx не переносит его сам, а в нём поле slidenum.
    """
    for ph in layout.shapes:
        if (
            ph.is_placeholder
            and ph.placeholder_format.type == PP_PLACEHOLDER.SLIDE_NUMBER
        ):
            el = copy.deepcopy(ph.element)
            # id из макета может совпасть с id нарисованной фигуры — PowerPoint
            # тогда предлагает «восстановить» файл.
            next_id = max((sh.shape_id for sh in slide.shapes), default=1) + 1
            el.nvSpPr.cNvPr.id = next_id
            slide.shapes.element.append(el)
            return


def _title_size(s: Slide) -> int | None:
    """Кегль заголовка служебного слайда по длине текста; None — как в макете."""
    n = len(_text(s.title))
    if s.kind in {"title", "closing"}:
        return TITLE_SLIDE_LONG_PT if n > TITLE_SLIDE_LONG_CHARS else TITLE_SLIDE_PT
    if s.kind == "statement" and n > STATEMENT_LONG_CHARS:
        return STATEMENT_LONG_PT
    return None


def _fill_title(
    slide: SlideType,
    text: str,
    size: int | None = None,
    *,
    fit: bool = False,
    color: RGBColor | None = None,
) -> None:
    """Заголовок в плейсхолдер макета; size — кегль вместо кегля макета.

    fit — уменьшить кегль, если текст не влезает в рамку: иначе длинный
    заголовок наезжает на содержимое (PowerPoint не пересчитывает
    автоподбор при открытии).
    """
    ph = _ph(slide, TITLE_IDX)
    if ph is None:
        return
    if not text:
        # Пустой плейсхолдер PowerPoint покажет надписью «Заголовок слайда».
        _remove(ph)
        return
    ph.text_frame.text = text
    # Текст длиннее рамки PowerPoint и LibreOffice ужимают, а не выпускают.
    ph.text_frame.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE
    if fit:
        area = (ph.width - Cm(0.5), ph.height - Cm(0.26))
        fitted = fit_size(text, area, TITLE_SIZE, min_size=TITLE_MIN_SIZE, line=1.0)
        size = int(fitted) if fitted < TITLE_SIZE else size
    for r in ph.text_frame.paragraphs[0].runs:
        if size:
            r.font.size = Pt(size)
        if color is not None:
            r.font.color.rgb = color


def _body_size(lines: list[str], area: tuple[int, int], size: int) -> int:
    """Кегль, при котором все пункты помещаются в область.

    Учитывает интервал между пунктами (половина кегля).
    """
    h_pt = Emu(area[1]).pt
    while size > LAST_PT:
        rows = sum(text_lines(t, area[0], size) for t in lines)
        if rows * size * LINE + len(lines) * size * 0.5 <= h_pt:
            break
        size -= 1
    return size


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
        # Отступ маркера ~1 см.
        size = _body_size(lines, (ph.width - Cm(1.3), ph.height - Cm(0.3)), size)
        for p in tf.paragraphs:
            for r in p.runs:
                r.font.size = Pt(size)


def _bullets_size(lines: list[str]) -> int:
    """Исходный кегль списка до подгонки под область.

    Пункты короткие (тезисы, не пересказ речи): по шаблону — 24 pt,
    у трёх и меньше — крупнее.
    """
    return 28 if len(lines) <= FEW_ITEMS else 24


def _take_area(slide: SlideType) -> Box:
    """Границы плейсхолдера содержимого.

    Сам плейсхолдер убираем: вместо него рисуем фигуры.
    """
    body = _ph(slide, BODY_IDX)
    if body is None:
        return AREA
    area = Box(body.left, body.top, body.width, body.height)
    _remove(body)
    return area


# --- Текст и фигуры ---


# Средняя ширина знака Geologica в долях кегля (с запасом на полужирное
# начертание) и то же для одного длинного слова (по замерам рендера PowerPoint).
CHAR_W = 0.64
WORD_W = 0.68


def text_lines(text: str, width: int, size: float) -> int:
    """Оценка числа строк при переносе по словам."""
    per_line = max(1.0, Emu(width).pt / (size * CHAR_W))
    lines = 0
    for part in text.split("\n"):
        n, used = 1, 0.0
        # По неразрывному пробелу PowerPoint строку не переносит: предлог
        # со следующим словом («в государственных») — одно слово.
        for word in re.split(r"[ \t]+", part.strip()):
            w = len(word)
            if used and used + 1 + w > per_line:
                n, used = n + 1, 0.0
            if w > per_line:
                # Слово шире строки переносится по слогам (_hyphenate_long_words).
                extra = math.ceil(w / per_line) - 1
                n, used = n + extra, w - extra * per_line
            else:
                used += (1 if used else 0) + w
        lines += n
    return lines


# В каждой части переноса — не меньше двух букв.
_MIN_HYPHEN_PART = 2


def _can_break(low: str, i: int) -> bool:
    """Можно ли перенести слово между low[i - 1] и low[i].

    Упрощённые правила русского переноса: в каждой части не меньше двух букв
    и есть гласная; «гласная-согласная+гласная», «гласная+согласная-согласная+гласная»,
    после «й», «ь», «ъ».
    """
    left, right = low[:i], low[i:]
    if (
        len(left) < _MIN_HYPHEN_PART
        or len(right) < _MIN_HYPHEN_PART
        or right[0] in _SIGNS
        or not (_VOWELS & set(left) and _VOWELS & set(right))
    ):
        return False
    consonant_vowel = right[0] not in _VOWELS and right[1] in _VOWELS
    return left[-1] in _SIGNS or (
        consonant_vowel and (left[-1] in _VOWELS or left[-2] in _VOWELS)
    )


def hyphenate(word: str) -> str:
    """Слово с мягкими переносами между слогами."""
    low = word.lower()
    return "".join(
        (SHY if i and _can_break(low, i) else "") + ch for i, ch in enumerate(word)
    )


def _hyphenate_long_words(slide: SlideType) -> None:
    """Мягкие переносы в словах, которые не помещаются в ширину надписи.

    Иначе PowerPoint рвёт такое слово на любой букве («общеобразовател/ьных»):
    кегль основного текста ниже 18 pt не опускаем, а узкие колонки бывают.
    """
    for shape in slide.shapes:
        if not shape.has_text_frame:
            continue
        tf = cast("Shape", shape).text_frame
        margins = (tf.margin_left or 0) + (tf.margin_right or 0)
        width = Emu((shape.width or 0) - margins).pt
        for r in (r for p in tf.paragraphs for r in p.runs):
            if r.font.size is not None:
                r.text = _hyphenate_over(r.text, width / (r.font.size.pt * WORD_W))


def _hyphenate_over(text: str, limit: float) -> str:
    """Мягкие переносы в словах длиннее limit букв."""

    def split(m: re.Match[str]) -> str:
        """Длинное слово — с мягкими переносами, короткое — как есть."""
        word = m.group()
        return hyphenate(word) if len(word) > limit else word

    return _LETTERS.sub(split, text)


def fit_size(
    text: str,
    area: tuple[int, int],
    size: float,
    *,
    min_size: float = MIN_PT,
    line: float = LINE,
) -> float:
    """Кегль, при котором текст помещается в рамку и длинные слова не рвутся.

    PowerPoint не пересчитывает автоподбор при открытии файла, поэтому
    подбираем кегль сами. area — ширина и высота рамки.
    """
    width, height = area
    w_pt, h_pt = Emu(width).pt, Emu(height).pt
    # Слово с предлогом через NBSP считается одним.
    longest = max((len(w) for w in re.split(r"[ \t\n]+", text)), default=0)
    while size > min_size:
        if (
            longest * size * WORD_W <= w_pt
            and text_lines(text, width, size) * size * line <= h_pt
        ):
            break
        size -= 1
    return max(size, min_size)


def common_size(
    texts: list[str], area: tuple[int, int], size: float, min_size: float = MIN_PT
) -> float:
    """Один кегль для однотипных подписей.

    Подбирается по самой длинной, чтобы блоки выглядели ровно.
    """
    sizes = (fit_size(t, area, size, min_size=min_size) for t in texts if t)
    return min(sizes, default=size)


def text_height(text: str, width: int, size: float) -> int:
    """Высота текста в EMU по оценке числа строк."""
    # Округление вниз на долю EMU заставляло _textbox повторно уменьшать
    # кегль только у самой высокой подписи в ряду.
    return math.ceil(text_lines(text, width, size) * size * LINE * Pt(1))


def _no_margins(tf: TextFrame) -> None:
    """Надпись без внутренних полей."""
    tf.margin_left = tf.margin_right = Emu(0)
    tf.margin_top = tf.margin_bottom = Emu(0)


def _run(p: _Paragraph, text: str, style: TextStyle) -> None:
    """Фрагмент текста в абзаце с оформлением style."""
    r = p.add_run()
    r.text = text
    r.font.size = Pt(style.size)
    r.font.bold = style.bold
    r.font.color.rgb = style.color
    if style.heading:
        r.font.name = HEADING_FONT


def _textbox(slide: SlideType, box: Box, text: str, style: TextStyle) -> Shape:
    """Надпись без полей; кегль уменьшается, пока текст не поместится."""
    tb = slide.shapes.add_textbox(Emu(box.x), Emu(box.y), Emu(box.w), Emu(box.h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = style.anchor
    _no_margins(tf)
    p = tf.paragraphs[0]
    p.alignment = style.align
    size = fit_size(text, (box.w, box.h), style.size, min_size=style.min_size)
    _run(p, text, style.resized(size))
    return tb


def _shape(slide: SlideType, kind: MSO_SHAPE, box: Box, look: Look) -> Shape:
    """Фигура со сплошной заливкой и без тени."""
    shp = slide.shapes.add_shape(kind, Emu(box.x), Emu(box.y), Emu(box.w), Emu(box.h))
    if kind == MSO_SHAPE.ROUNDED_RECTANGLE and look.radius is not None:
        shp.adjustments[0] = min(0.5, look.radius / max(1, min(box.w, box.h)))
    if look.fill is not None:
        shp.fill.solid()
        shp.fill.fore_color.rgb = look.fill
    else:
        shp.fill.background()
    if look.line is not None:
        shp.line.color.rgb = look.line
        shp.line.width = Pt(look.line_width)
    else:
        shp.line.fill.background()
    shp.shadow.inherit = False
    return shp


def _block(slide: SlideType, box: Box, look: Look) -> Shape:
    """Скруглённый смысловой блок."""
    return _shape(slide, MSO_SHAPE.ROUNDED_RECTANGLE, box, look)


def _number(segs: list[Segment]) -> float | None:
    """Число из текста поля; None — текст не число."""
    return parse_value(_text(segs))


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
    left, top, width, height = area.x, area.y + Cm(0.5), area.w, area.h
    n = len(s.items)
    gap = Cm(0.8)
    card_w = int((width - gap * (n - 1)) / n)
    inner = card_w - Cm(1.0)
    values = [_text(i.value) for i in s.items]
    texts = [_text(i.text) for i in s.items]
    # Цифра и подпись делят высоту карточки; кегль общий для всех карточек,
    # чтобы ряд выглядел ровно.
    v_size, t_size = _kpi_sizes(n, values, texts, area)
    # Карточка 7,5 см, а с длинной подписью — выше, но в пределах области.
    tallest = max((text_height(t, inner, t_size) for t in texts), default=0)
    need = Cm(1.4) + Pt(v_size * LINE + 6) + tallest
    card_h = max(Cm(7.5), min(height - Cm(0.5), need))
    y = top + max(0, int((height - card_h) / 2) - Cm(1))
    for i in range(n):
        x = left + i * (card_w + gap)
        card = _block(slide, Box(x, y, card_w, card_h), Look(fill=CARD))
        tf = card.text_frame
        tf.word_wrap = True
        tf.vertical_anchor = MSO_ANCHOR.MIDDLE
        tf.margin_left = tf.margin_right = Cm(0.5)
        p = tf.paragraphs[0]
        p.alignment = PP_ALIGN.LEFT
        _run(p, values[i], TextStyle(v_size, DEEP, bold=True))
        p2 = tf.add_paragraph()
        p2.alignment = PP_ALIGN.LEFT
        p2.space_before = Pt(6)
        _run(p2, texts[i], TextStyle(t_size))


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


def _progress(slide: SlideType, s: Slide) -> None:
    """Слайд «Доли в процентах»: полосы с заполнением по значению."""
    left, top, width, height = _take_area(slide)
    n = len(s.items)
    row = min(Cm(3.0), int(height / n))
    y0 = top + int((height - row * n) / 2)
    value_w = Cm(5.0)
    track_w = width - value_w - Cm(0.6)
    bar_h = Cm(0.9)
    top_value = max((_number(i.value) or 0.0) for i in s.items)
    label_h = row - bar_h - Cm(0.55)
    label_size = common_size([_text(i.text) for i in s.items], (track_w, label_h), 20)
    value_box_h = bar_h + Cm(1.1)
    value_size = common_size(
        [_text(i.value) for i in s.items], (value_w, value_box_h), 32, 20
    )
    bar_look = Look(fill=BLUE, radius=bar_h // 2)
    for k, item in enumerate(s.items):
        y = y0 + k * row
        _textbox(
            slide,
            Box(left, y, track_w, label_h),
            _text(item.text),
            TextStyle(label_size, anchor=MSO_ANCHOR.BOTTOM, min_size=LAST_PT),
        )
        bar_y = y + label_h + Cm(0.2)
        _block(
            slide, Box(left, bar_y, track_w, bar_h), Look(fill=CARD, radius=bar_h // 2)
        )
        share = _share(item, top_value)
        if share > 0:
            bar_w = max(bar_h, int(track_w * share))
            _block(slide, Box(left, bar_y, bar_w, bar_h), bar_look)
        _textbox(
            slide,
            Box(left + track_w + Cm(0.6), bar_y - Cm(0.55), value_w, value_box_h),
            _text(item.value),
            TextStyle(
                value_size,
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
    pad = Cm(0.9)
    value_h = Cm(3.6)
    text_y = y + int(card_h / 2) - Cm(0.2)
    for k, item in enumerate(s.items[:2]):
        x = left + k * (card_w + arrow_gap)
        after = k == 1
        look = Look(fill=DEEP) if after else Look(fill=CARD)
        _block(slide, Box(x, y, card_w, card_h), look)
        _textbox(
            slide,
            Box(x + pad, text_y - value_h, card_w - 2 * pad, value_h),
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
            Box(x + pad, text_y + Cm(0.4), card_w - 2 * pad, card_h // 2 - Cm(1.2)),
            _text(item.text),
            TextStyle(22, WHITE if after else INK),
        )
    aw, ah = Cm(2.2), Cm(1.8)
    arrow = Box(
        left + card_w + int((arrow_gap - aw) / 2), y + int((card_h - ah) / 2), aw, ah
    )
    _shape(slide, MSO_SHAPE.RIGHT_ARROW, arrow, Look(fill=SOFT_BLUE, radius=None))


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
    d = Cm(1.0)
    pad = Cm(0.25)
    date_h = line_y - d // 2 - Cm(0.4) - top
    text_y = line_y + d // 2 + Cm(0.5)
    text_h = top + height - text_y
    inner = col - 2 * pad
    date_size = common_size([_text(i.value) for i in s.items], (inner, date_h), 28, 18)
    text_size = common_size(
        [_text(i.text) for i in s.items], (inner, text_h), 20, LAST_PT
    )
    for k, item in enumerate(s.items):
        cx = left + col * k + col // 2
        dot = Look(
            fill=BLUE if k == n - 1 else WHITE, radius=None, line=BLUE, line_width=4
        )
        _shape(slide, MSO_SHAPE.OVAL, Box(cx - d // 2, line_y - d // 2, d, d), dot)
        x = left + col * k + pad
        _textbox(
            slide,
            Box(x, top, inner, date_h),
            _text(item.value),
            TextStyle(
                date_size,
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
            Box(x, text_y, inner, text_h),
            _text(item.text),
            TextStyle(text_size, align=PP_ALIGN.CENTER, min_size=LAST_PT),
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


def _process_layout(s: Slide, area: Box, heads: list[str]) -> _StepLayout:
    """Размер карточек схемы этапов и кегли их текста."""
    n = len(s.items)
    gap = Cm(1.0)
    card_w = int((area.w - gap * (n - 1)) / n)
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
    gap = Cm(1.0)
    heads = [_text(i.value) for i in s.items]
    lay = _process_layout(s, area, heads)
    card_w, card_h, y, pad = lay.card.w, lay.card.h, lay.card.y, lay.pad
    inner = card_w - 2 * pad
    white_head = TextStyle(28, WHITE, bold=True, heading=True, min_size=20)
    for k, item in enumerate(s.items):
        x = area.x + k * (card_w + gap)
        _block(slide, Box(x, y, card_w, card_h), Look(fill=STEPS[k % len(STEPS)]))
        _textbox(
            slide, Box(x + pad, y + pad, inner, Cm(1.3)), f"{k + 1:02d}", white_head
        )
        if heads[k]:
            _textbox(
                slide,
                Box(x + pad, y + pad + Cm(1.6), inner, lay.head_h),
                heads[k],
                white_head.resized(lay.head_size, LAST_PT),
            )
        cy = y + pad + lay.body_y
        _textbox(
            slide,
            Box(x + pad, cy, inner, y + card_h - pad - cy),
            _text(item.text),
            TextStyle(lay.body_size, WHITE, min_size=LAST_PT),
        )
        if k < n - 1:
            aw, ah = Cm(0.7), Cm(1.2)
            chevron = Box(
                x + card_w + int((gap - aw) / 2), y + int((card_h - ah) / 2), aw, ah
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
    n = len(s.items)
    cols = min(n, CARDS_PER_ROW)
    if n == CARDS_SQUARE:
        # Четыре карточки — квадратом два на два, а не 3 + 1.
        cols = 2
    rows = math.ceil(n / cols)
    pad, gap, badge_gap = (
        (PAD_CARD, CARD_GAP, BADGE_GAP)
        if rows == 1
        else (PAD_CARD_TIGHT, CARD_GAP_TIGHT, BADGE_GAP_TIGHT)
    )
    card_w = int((area.w - gap * (cols - 1)) / cols)
    card_h = min(int((area.h - gap * (rows - 1)) / rows), Cm(8.0))
    y0 = area.y + int((area.h - card_h * rows - gap * (rows - 1)) / 2)
    head_w = card_w - 2 * pad - BADGE - badge_gap
    body_w = card_w - 2 * pad
    body_h = card_h - 2 * pad - BADGE - badge_gap
    heads = [_text(i.value) for i in s.items]
    texts = [_text(i.text) for i in s.items]
    head_size = common_size(heads, (head_w, BADGE + Cm(0.2)), 22, MIN_PT)
    body_size = common_size(texts, (body_w, body_h), 18 if any(heads) else 20, LAST_PT)
    if rows == 1:
        # В один ряд — высота по содержимому.
        need = max((text_height(t, body_w, body_size) for t in texts), default=0)
        body_h = min(body_h, need + Cm(0.4))
        card_h = max(Cm(5.0), 2 * pad + BADGE + badge_gap + body_h)
        y0 = area.y + int((area.h - card_h) / 2)
    sizes = (head_size, body_size)
    return _Grid(cols, rows, card_w, card_h, y0, body_h, *sizes, pad, gap, badge_gap)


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
    n = len(s.items)
    g = _cards_grid(s, area)
    pad = g.pad
    head_w = g.card_w - 2 * pad - BADGE - g.badge_gap
    head_style = TextStyle(
        g.head_size,
        bold=True,
        heading=True,
        anchor=MSO_ANCHOR.MIDDLE,
        min_size=LAST_PT,
    )
    for k, item in enumerate(s.items):
        r, c = divmod(k, g.cols)
        # Неполный последний ряд — по центру.
        in_row = min(g.cols, n - r * g.cols)
        shift = int((g.cols - in_row) * (g.card_w + g.gap) / 2)
        x = area.x + c * (g.card_w + g.gap) + shift
        y = g.y0 + r * (g.card_h + g.gap)
        _block(slide, Box(x, y, g.card_w, g.card_h), Look(fill=PALE))
        _badge(slide, x + pad, y + pad, k)
        head = _text(item.value)
        if head:
            head_x = x + pad + BADGE + g.badge_gap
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
    _block(slide, Box(left, top, big_w, height), Look(fill=DEEP))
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
    px = left + big_w + Cm(1.2)
    pw = left + width - px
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
    wide = n < COLUMNS_MAX
    head_size = common_size(heads, (col_w, Cm(2.8)), 26 if wide else 24, MIN_PT)
    head_h = max((text_height(h, col_w, head_size) for h in heads if h), default=0)
    head_off = COLUMN_MARK.h + Cm(0.6)
    body_off = head_off + (head_h + Cm(0.5) if head_h else 0)
    body_size = common_size(texts, (col_w, area.h - body_off), 24 if wide else 22)
    # Блок колонок — по центру области, как сетка карточек.
    need = max((text_height(t, col_w, body_size) for t in texts), default=0)
    top = area.y + max(0, int((area.h - body_off - need - Cm(0.4)) / 2))
    head_y, body_y = top + head_off, top + body_off
    body_h = area.y + area.h - body_y
    for k in range(n):
        x = area.x + k * (col_w + COLUMN_GAP)
        mark = Box(x, top, COLUMN_MARK.w, COLUMN_MARK.h)
        _block(slide, mark, Look(fill=TEAL if k % 2 else BLUE, radius=mark.h // 2))
        if heads[k]:
            _textbox(
                slide,
                Box(x, head_y, col_w, head_h),
                heads[k],
                TextStyle(head_size, DEEP, bold=True, heading=True, min_size=LAST_PT),
            )
        _textbox(
            slide,
            Box(x, body_y, col_w, body_h),
            texts[k],
            TextStyle(body_size, min_size=LAST_PT),
        )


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
    n = max(1, len(s.items[0].cells))
    rows = [
        [_text(i.value), *(_text(c) for c in i.cells[:n]), *[""] * (n - len(i.cells))]
        for i in s.items
    ]
    widths = _table_widths(rows, area.w)
    inner = [w - 2 * CELL_PAD_X for w in widths]
    size = _table_size(rows, inner, area.h)
    # Немного строк — выше строки, чтобы таблица не выглядела полоской.
    row_min = max(TABLE_ROW_MIN, min(TABLE_ROW_ROOMY, int(area.h / len(rows))))
    heights = [max(row_min, _row_height(r, inner, size)) for r in rows]
    top = area.y + max(0, int((area.h - sum(heights)) / 2))
    frame = slide.shapes.add_table(
        len(rows), len(widths), Emu(area.x), Emu(top), Emu(area.w), Emu(sum(heights))
    )
    table = frame.table
    # Своё оформление вместо стиля таблицы по умолчанию.
    table.first_row = True
    table.horz_banding = False
    for c, w in enumerate(widths):
        table.columns[c].width = Emu(w)
    for r, (row, h) in enumerate(zip(rows, heights, strict=True)):
        table.rows[r].height = Emu(h)
        head = r == 0
        fill = PALE if r % 2 == 0 else WHITE
        if head:
            fill = DEEP
        for c, text in enumerate(row):
            _table_cell(table.cell(r, c), text, _cell_style(r, c, text, size), fill)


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
    plot = chart.plots[0]
    series = plot.series[0]
    series.smooth = False
    series.format.line.color.rgb = TEAL
    series.format.line.width = Pt(LINE_WIDTH_PT)
    marker = series.marker
    marker.style = XL_MARKER_STYLE.CIRCLE
    marker.size = LINE_MARKER
    marker.format.fill.solid()
    marker.format.fill.fore_color.rgb = TEAL
    marker.format.line.color.rgb = WHITE

    plot.has_data_labels = True
    labels_fmt = plot.data_labels
    labels_fmt.number_format = data.number_format
    labels_fmt.number_format_is_linked = False
    labels_fmt.show_value = True
    labels_fmt.position = XL_LABEL_POSITION.ABOVE
    labels_fmt.font.size = Pt(MIN_PT)
    labels_fmt.font.bold = True
    labels_fmt.font.color.rgb = DEEP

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
    both = any(heads) and any(texts)
    head_h = int(row * 0.45) if both else row - Cm(0.2)
    head_size = common_size(heads, (text_w, head_h), 24, LAST_PT)
    text_size = common_size(
        texts, (text_w, row - (head_h if any(heads) else 0) - Cm(0.2)), 20, LAST_PT
    )
    for k in range(n):
        y = y0 + k * row
        mark(slide, area.x, y + Cm(0.1), MARK, k)
        _marked_row(
            slide,
            Box(text_x, y, text_w, row),
            (heads[k], texts[k]),
            (head_h, head_size, text_size),
        )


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


def _split_mixed(s: Slide) -> tuple[list[Item], list[Item]]:
    """Пункты с цифрой и пункты-пояснения."""
    numbers = [i for i in s.items if _text(i.value)]
    texts = [i for i in s.items if not _text(i.value) and _text(i.text)]
    return numbers, texts


def _blocks(slide: SlideType, s: Slide) -> None:
    """Цифры в блоках слева и пояснения одним блоком справа (образцы 7 и 11)."""
    area = _take_area(slide)
    numbers, texts = _split_mixed(s)
    gap = Cm(0.8)
    left_w = int(area.w * 0.38) if texts else area.w
    n = len(numbers)
    block_h = int((area.h - gap * (n - 1)) / max(1, n))
    pad = Cm(0.6)
    inner = left_w - 2 * pad
    value_size = common_size(
        [_text(i.value) for i in numbers], (inner, int(block_h * 0.5)), 40, 24
    )
    cap_h = block_h - 2 * pad - Pt(value_size * LINE)
    cap_size = common_size(
        [_text(i.text) for i in numbers], (inner, cap_h), 20, LAST_PT
    )
    look = Look(fill=WHITE, line=BLUE, line_width=BLOCK_LINE_PT)
    for k, item in enumerate(numbers):
        y = area.y + k * (block_h + gap)
        _block(slide, Box(area.x, y, left_w, block_h), look)
        value_h = Pt(value_size * LINE)
        _textbox(
            slide,
            Box(area.x + pad, y + pad, inner, value_h),
            _text(item.value),
            TextStyle(value_size, DEEP, bold=True, heading=True, min_size=24),
        )
        _textbox(
            slide,
            Box(area.x + pad, y + pad + value_h, inner, cap_h),
            _text(item.text),
            TextStyle(cap_size, min_size=LAST_PT),
        )
    if not texts:
        return
    x = area.x + left_w + gap
    w = area.x + area.w - x
    _block(slide, Box(x, area.y, w, area.h), look)
    lines = [_text(i.text) for i in texts]
    if len(lines) > 1:
        # Брендбук: из маркеров — только цифры с точкой.
        lines = [f"{k}. {t}" for k, t in enumerate(lines, 1)]
    pad = Cm(0.8)
    box = Box(x + pad, area.y + pad, w - 2 * pad, area.h - 2 * pad)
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
    numbers, texts = _split_mixed(s)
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


def _quote(slide: SlideType, s: Slide) -> None:
    """Цитата крупным белым текстом на синей заливке (образцы 15 и 20)."""
    item = s.items[0]
    ph = _ph(slide, TITLE_IDX)
    if ph is not None:
        ph.left, ph.top, ph.width, ph.height = (Emu(v) for v in QUOTE_TITLE)
        ph.text_frame.vertical_anchor = MSO_ANCHOR.MIDDLE
        text = ph.text_frame.text
        size = fit_size(text, (QUOTE_TITLE.w, QUOTE_TITLE.h), QUOTE_TITLE_PT, line=1.0)
        for r in ph.text_frame.paragraphs[0].runs:
            r.font.size = Pt(size)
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
