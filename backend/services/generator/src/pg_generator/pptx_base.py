"""Основа сборки PPTX: шаблон министерства, палитра, кегли, текст и фигуры."""

import copy
import math
import re
from dataclasses import dataclass, replace
from pathlib import Path
from typing import NamedTuple, cast

from pg_core.models import Segment, Slide
from pg_core.numbers import parse_value
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE, PP_PLACEHOLDER
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.presentation import Presentation as PresentationType
from pptx.shapes.autoshape import Shape
from pptx.shapes.base import BaseShape
from pptx.shapes.placeholder import SlidePlaceholder
from pptx.slide import Slide as SlideType
from pptx.slide import SlideLayout
from pptx.text.text import TextFrame, _Paragraph
from pptx.util import Cm, Emu, Pt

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
