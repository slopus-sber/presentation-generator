"""Отчёт о доступности PPTX: контраст текста по WCAG 2.1 AA и кегль текста.

Цвет текста берётся из разметки с учётом наследования (фрагмент → плейсхолдер
макета → мастер → тема). Фон — из пикселей: копию презентации без текста
LibreOffice рендерит в PDF, pypdfium2 — в картинку, и под каждой надписью
берётся почти худший пиксель. Так учитываются и фоновые картинки макетов,
и плашки под текстом.

Запуск: ``uv run a11y-report deck.pptx [ещё.pptx ...]``; код выхода 1 — есть нарушения.
"""

import asyncio
import colorsys
import contextlib
import io
import math
import os
import sys
import tempfile
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, cast

import pypdfium2 as pdfium  # type: ignore[import-untyped]
from pptx import Presentation
from pptx.chart.chart import Chart
from pptx.enum.dml import MSO_COLOR_TYPE
from pptx.enum.shapes import PP_PLACEHOLDER
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.oxml import parse_xml
from pptx.shapes.graphfrm import GraphicFrame
from pptx.text.text import Font

from pg_generator.convert import find_soffice, pptx_to_pdf

if TYPE_CHECKING:
    from PIL.Image import Image
    from pptx.oxml.xmlchemy import BaseOxmlElement as Element
    from pptx.presentation import Presentation as PresentationType
    from pptx.shapes.autoshape import Shape
    from pptx.shapes.base import BaseShape
    from pptx.slide import Slide as SlideType

RGB = tuple[int, int, int]

_NS = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main"}
_A = "{" + _NS["a"] + "}"
# Сопоставление цветов текста и фона со схемой темы (clrMap мастера по умолчанию).
_MAP = {"tx1": "dk1", "bg1": "lt1", "tx2": "dk2", "bg2": "lt2"}

# WCAG 2.1, 1.4.3: обычный текст — 4.5:1, крупный (от 18 pt или от 14 pt
# полужирным) — 3:1.
NORMAL_RATIO = 4.5
LARGE_RATIO = 3.0
LARGE_PT = 18
LARGE_BOLD_PT = 14
# Кегль основного текста слайдов.
MIN_BODY_PT = 18
# Служебные поля макета: номер слайда, дата, колонтитул — не основной текст.
_SERVICE = {PP_PLACEHOLDER.SLIDE_NUMBER, PP_PLACEHOLDER.DATE, PP_PLACEHOLDER.FOOTER}
# Доля самых неудачных пикселей фона, которую не учитываем: сглаживание краёв
# плашек и картинок, а не фон под буквами.
WORST_SHARE = 0.02
# Пикселей на пункт при рендере фона.
SCALE = 1.0
_PREVIEW = 40


# Константы формулы относительной яркости WCAG 2.x (перевод sRGB в линейный цвет).
_CHANNEL_MAX = 255
_LINEAR_LIMIT = 0.04045
_LINEAR_SLOPE = 12.92
_GAMMA_OFFSET = 0.055
_GAMMA_SCALE = 1.055
_GAMMA = 2.4


def luminance(rgb: RGB) -> float:
    """Относительная яркость цвета по WCAG."""

    def channel(c: int) -> float:
        """Линейная яркость одного канала sRGB."""
        s = c / _CHANNEL_MAX
        if s <= _LINEAR_LIMIT:
            return s / _LINEAR_SLOPE
        return math.pow((s + _GAMMA_OFFSET) / _GAMMA_SCALE, _GAMMA)

    r, g, b = (channel(c) for c in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a: RGB, b: RGB) -> float:
    """Коэффициент контраста двух цветов, от 1 до 21."""
    la, lb = sorted((luminance(a), luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def hex_rgb(value: str) -> RGB:
    """Цвет из записи RRGGBB."""
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)


@dataclass(frozen=True, slots=True)
class TextCheck:
    """Проверка одного фрагмента текста."""

    slide: int
    text: str
    size: float
    bold: bool
    color: RGB
    background: RGB
    ratio: float
    body: bool

    @property
    def need(self) -> float:
        """Нужный контраст: крупному тексту хватает 3:1."""
        large = self.size >= LARGE_PT or (self.bold and self.size >= LARGE_BOLD_PT)
        return LARGE_RATIO if large else NORMAL_RATIO

    @property
    def contrast_ok(self) -> bool:
        """Контраст не ниже нужного."""
        return self.ratio >= self.need

    @property
    def size_ok(self) -> bool:
        """Основной текст не мельче MIN_BODY_PT; служебные поля не считаются."""
        return not self.body or self.size >= MIN_BODY_PT

    @property
    def ok(self) -> bool:
        """Фрагмент проходит обе проверки."""
        return self.contrast_ok and self.size_ok


@dataclass(frozen=True, slots=True)
class _Run:
    """Фрагмент текста на слайде с итоговым оформлением."""

    slide: int
    box: tuple[int, int, int, int]
    text: str
    size: float
    bold: bool
    color: RGB
    body: bool


# --- Цвет и кегль с учётом наследования ---


def _theme(prs: "PresentationType") -> dict[str, RGB]:
    """Цвета темы шаблона по именам (dk1, lt1, accent1…)."""
    master = prs.slide_master
    theme = parse_xml(master.part.part_related_by(RT.THEME).blob)
    colors: dict[str, RGB] = {}
    scheme = theme.find(".//a:clrScheme", _NS)
    for el in scheme if scheme is not None else []:
        srgb = el.find("a:srgbClr", _NS)
        sys_clr = el.find("a:sysClr", _NS)
        val = srgb.get("val") if srgb is not None else None
        if val is None and sys_clr is not None:
            val = sys_clr.get("lastClr")
        if val:
            colors[_local(el)] = hex_rgb(val)
    return colors


def _local(el: "Element") -> str:
    """Имя тега без пространства имён."""
    return str(el.tag).rpartition("}")[2]


def _modify(rgb: RGB, clr: "Element") -> RGB:
    """Модификаторы цвета DrawingML: tint, shade, lumMod, lumOff."""
    r, g, b = rgb
    for mod in clr:
        name = _local(mod)
        k = int(mod.get("val", "100000")) / 100000
        if name == "tint":
            r, g, b = (round(c + (255 - c) * (1 - k)) for c in (r, g, b))
        elif name == "shade":
            r, g, b = (round(c * k) for c in (r, g, b))
        elif name in {"lumMod", "lumOff"}:
            h, lum, s = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
            lum = min(1.0, lum * k if name == "lumMod" else lum + k)
            r, g, b = (round(c * 255) for c in colorsys.hls_to_rgb(h, lum, s))
    return r, g, b


def _fill_color(fill: "Element | None", theme: dict[str, RGB]) -> RGB | None:
    """Цвет заливки: явный RGB или цвет темы с поправками; None — цвета нет."""
    srgb = fill.find("a:srgbClr", _NS) if fill is not None else None
    if srgb is not None:
        return _modify(hex_rgb(srgb.get("val", "000000")), srgb)
    scheme = fill.find("a:schemeClr", _NS) if fill is not None else None
    if scheme is None:
        return None
    name = scheme.get("val", "tx1")
    base = theme.get(_MAP.get(name, name))
    return _modify(base, scheme) if base else None


def _styles(shape: "BaseShape", level: int) -> Iterator["Element"]:
    """Свойства текста по умолчанию: от фигуры к мастеру."""
    lvl = f"a:lvl{level + 1}pPr/a:defRPr"
    chain: list[Element] = [shape.element]
    if shape.is_placeholder:
        fmt = shape.placeholder_format
        layout = cast("SlideType", shape.part.slide).slide_layout  # type: ignore[attr-defined]
        chain.extend(
            ph.element
            for ph in layout.shapes
            if ph.is_placeholder and ph.placeholder_format.idx == fmt.idx
        )
        chain.extend(
            ph.element
            for ph in layout.slide_master.shapes
            if ph.is_placeholder and ph.placeholder_format.type == fmt.type
        )
        title = fmt.type in {PP_PLACEHOLDER.TITLE, PP_PLACEHOLDER.CENTER_TITLE}
        style = "p:titleStyle" if title else "p:bodyStyle"
    else:
        layout = cast("SlideType", shape.part.slide).slide_layout  # type: ignore[attr-defined]
        style = "p:otherStyle"
    for el in chain:
        yield from el.findall(f".//a:lstStyle/{lvl}", _NS)
    yield from layout.slide_master.element.findall(
        f".//p:txStyles/{style}/{lvl}",
        {**_NS, "p": "http://schemas.openxmlformats.org/presentationml/2006/main"},
    )


def _is_oval(shape: "BaseShape") -> bool:
    """Фигура — эллипс (у неё фон текста меньше рамки)."""
    geom = shape.element.find(f".//{_A}prstGeom")
    return geom is not None and geom.get("prst") == "ellipse"


def _inscribed(box: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    """Прямоугольник, вписанный в эллипс: углы описанного — уже не фон текста."""
    x, y, w, h = box
    k = (1 - 1 / math.sqrt(2)) / 2
    return (
        round(x + w * k),
        round(y + h * k),
        round(w / math.sqrt(2)),
        round(h / math.sqrt(2)),
    )


def _font_color(font: Font, default: RGB) -> RGB:
    """Явный цвет шрифта или цвет по умолчанию."""
    if font.color.type == MSO_COLOR_TYPE.RGB and font.color.rgb is not None:
        return hex_rgb(str(font.color.rgb))
    return default


def _chart_runs(
    slide: int, box: tuple[int, int, int, int], chart: Chart, ink: RGB
) -> Iterator[_Run]:
    """Подписи диаграммы: общий шрифт, значения, оси, легенда.

    Текст подписей берётся из данных при показе, поэтому в отчёте — вид подписи.
    Фон — область диаграммы без самой диаграммы: подписи стоят снаружи столбцов
    и секторов.
    """
    base = chart.font
    color = _font_color(base, ink)
    size = base.size.pt if base.size is not None else MIN_BODY_PT
    fonts: list[tuple[str, Font]] = [("диаграмма: подписи", base)]
    plot = chart.plots[0] if len(chart.plots) else None
    if plot is not None and plot.has_data_labels:
        fonts.append(("диаграмма: значения", plot.data_labels.font))
    # У круговой диаграммы осей нет.
    with contextlib.suppress(ValueError):
        fonts.append(("диаграмма: ось категорий", chart.category_axis.tick_labels.font))
    if chart.has_legend and chart.legend is not None:
        fonts.append(("диаграмма: легенда", chart.legend.font))
    for name, font in fonts:
        yield _Run(
            slide,
            box,
            name,
            font.size.pt if font.size is not None else size,
            bool(font.bold),
            _font_color(font, color),
            body=True,
        )


def _run_style(
    props: list["Element"], theme: dict[str, RGB], ink: RGB
) -> tuple[RGB, float, bool]:
    """Цвет, кегль и жирность фрагмента: первое заданное значение по цепочке."""
    color = next(
        (c for x in props if (c := _fill_color(x.find("a:solidFill", _NS), theme))),
        ink,
    )
    sz = next((int(x.get("sz", "0")) for x in props if x.get("sz")), 1800)
    b = next((x.get("b") for x in props if x.get("b")), "0")
    return color, sz / 100, b == "1"


def _shape_runs(
    n: int, shape: "BaseShape", theme: dict[str, RGB], ink: RGB
) -> Iterator[_Run]:
    """Фрагменты текста фигуры: подписи диаграммы или абзацы надписи."""
    box = (shape.left or 0, shape.top or 0, shape.width or 0, shape.height or 0)
    if isinstance(shape, GraphicFrame) and shape.has_chart:
        yield from _chart_runs(n, box, shape.chart, ink)
    elif shape.has_text_frame:
        yield from _text_runs(n, shape, box, (theme, ink))


def _text_runs(
    n: int,
    shape: "BaseShape",
    box: tuple[int, int, int, int],
    colors: tuple[dict[str, RGB], RGB],
) -> Iterator[_Run]:
    """Фрагменты надписи с оформлением, унаследованным от макета и мастера."""
    theme, ink = colors
    if _is_oval(shape):
        box = _inscribed(box)
    service = shape.is_placeholder and shape.placeholder_format.type in _SERVICE
    for p in cast("Shape", shape).text_frame.paragraphs:
        defaults = list(_styles(shape, p.level))
        for r in p.runs:
            if not r.text.strip():
                continue
            rpr = r._r.find(f"{_A}rPr")  # noqa: SLF001 — у python-pptx нет API для наследования
            props = [x for x in [rpr, *defaults] if x is not None]
            color, size, bold = _run_style(props, theme, ink)
            yield _Run(n, box, r.text, size, bold, color, body=not service)


def _runs(prs: "PresentationType") -> Iterator[_Run]:
    """Все фрагменты текста презентации по слайдам."""
    theme = _theme(prs)
    ink = theme.get("dk1", (0, 0, 0))
    for n, slide in enumerate(prs.slides, start=1):
        for shape in slide.shapes:
            yield from _shape_runs(n, shape, theme, ink)


# --- Фон из рендера ---


def _strip_text(data: bytes) -> bytes:
    """Копия презентации без текста и диаграмм: под ними остаётся только фон."""
    prs = Presentation(io.BytesIO(data))
    for slide in prs.slides:
        for t in slide.element.iter(f"{_A}t"):
            t.text = ""
        for shape in list(slide.shapes):
            if isinstance(shape, GraphicFrame) and shape.has_chart:
                shape.element.getparent().remove(shape.element)
    out = io.BytesIO()
    prs.save(out)
    return out.getvalue()


def _background(
    img: "Image", box: tuple[int, int, int, int], slide_w: int
) -> list[RGB]:
    """Пиксели фона под рамкой текста на отрисованном слайде."""
    k = img.width / slide_w
    x, y, w, h = (round(v * k) for v in box)
    crop = img.crop((x, y, max(x + 1, x + w), max(y + 1, y + h)))
    return cast("list[RGB]", list(crop.get_flattened_data()))


def _worst(color: RGB, pixels: list[RGB]) -> tuple[RGB, float]:
    """Почти худший фон: отбрасываем WORST_SHARE самых неудачных пикселей."""
    weights = Counter(pixels)
    ranked = sorted(weights, key=lambda px: contrast(color, px))
    skip, seen = len(pixels) * WORST_SHARE, 0
    for px in ranked:
        seen += weights[px]
        if seen > skip:
            return px, contrast(color, px)
    return ranked[-1], contrast(color, ranked[-1])


# PowerPoint сохраняет PDF через COM; 32 — ppSaveAsPDF.
_PPT_PDF = (
    "$ErrorActionPreference = 'Stop'; "
    "$pp = New-Object -ComObject PowerPoint.Application; "
    "$p = $pp.Presentations.Open($env:PG_PPTX, $true, $false, $false); "
    "$p.SaveAs($env:PG_PDF, 32); $p.Close(); $pp.Quit()"
)
_PPT_TIMEOUT_S = 300


def _has_powerpoint() -> bool:
    """Установлен ли PowerPoint (только Windows)."""
    if sys.platform != "win32":
        return False
    import winreg  # noqa: PLC0415 — модуль есть только в Windows

    try:
        winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, "PowerPoint.Application").Close()
    except OSError:
        return False
    return True


def can_render() -> bool:
    """Есть чем отрисовать слайды: LibreOffice или PowerPoint (Windows)."""
    return find_soffice() is not None or _has_powerpoint()


async def _to_pdf(data: bytes) -> bytes:
    """PDF через LibreOffice, как в экспорте; без него на Windows — через PowerPoint."""
    if not _has_powerpoint() or find_soffice() is not None:
        return await pptx_to_pdf(data)
    with tempfile.TemporaryDirectory(prefix="pg-a11y-") as tmp:
        src, out = Path(tmp) / "deck.pptx", Path(tmp) / "deck.pdf"
        src.write_bytes(data)
        # Пути — через окружение, а не в текст команды: PowerShell их не разбирает.
        proc = await asyncio.create_subprocess_exec(
            "powershell",
            "-NoProfile",
            "-Command",
            _PPT_PDF,
            env={**os.environ, "PG_PPTX": str(src), "PG_PDF": str(out)},
        )
        try:
            async with asyncio.timeout(_PPT_TIMEOUT_S):
                await proc.wait()
        except TimeoutError:
            proc.kill()
            await proc.wait()
            raise
        if proc.returncode != 0:
            msg = f"PowerPoint завершился с кодом {proc.returncode}"
            raise RuntimeError(msg)
        return out.read_bytes()


async def check(data: bytes) -> list[TextCheck]:
    """Проверки всех фрагментов текста презентации."""
    prs = Presentation(io.BytesIO(data))
    pdf = pdfium.PdfDocument(await _to_pdf(_strip_text(data)))
    pages = [page.render(scale=SCALE).to_pil().convert("RGB") for page in pdf]
    slide_w = int(prs.slide_width or 1)
    result = []
    for run in _runs(prs):
        pixels = _background(pages[run.slide - 1], run.box, slide_w)
        bg, ratio = _worst(run.color, pixels)
        result.append(
            TextCheck(
                run.slide,
                run.text,
                run.size,
                run.bold,
                run.color,
                bg,
                round(ratio, 2),
                run.body,
            )
        )
    return result


def _hex(rgb: RGB) -> str:
    """Цвет в записи #RRGGBB."""
    r, g, b = rgb
    return f"#{r:02X}{g:02X}{b:02X}"


def _verdict(check: TextCheck) -> str:
    """Итог для строки отчёта."""
    if check.ok:
        return "OK"
    return "мелкий кегль" if check.contrast_ok else "контраст"


def report(name: str, checks: list[TextCheck]) -> str:
    """Отчёт в Markdown: сводка и таблица по всем фрагментам."""
    bad = [c for c in checks if not c.ok]
    slides = len({c.slide for c in checks})
    lines = [
        f"## {name}",
        "",
        (
            f"Слайдов с текстом: {slides}, фрагментов: {len(checks)}, "
            f"нарушений: {len(bad)}. Минимальный контраст: "
            f"{min((c.ratio for c in checks), default=0)}:1."
        ),
        "",
        "| Слайд | Текст | Кегль | Цвет | Фон | Контраст | Нужно | Итог |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for c in checks:
        text = c.text if len(c.text) <= _PREVIEW else c.text[:_PREVIEW] + "…"
        verdict = _verdict(c)
        lines.append(
            f"| {c.slide} | {text.replace('|', '/')} | {c.size:g}"
            f"{' b' if c.bold else ''} | {_hex(c.color)} | {_hex(c.background)} | "
            f"{c.ratio}:1 | {c.need}:1 | {verdict} |"
        )
    return "\n".join(lines)


def main() -> None:
    """CLI: отчёт по файлам PPTX в stdout."""
    paths = [Path(p) for p in sys.argv[1:]]
    if not paths:
        sys.exit("usage: a11y-report deck.pptx [...]")
    failed = False
    for path in paths:
        checks = asyncio.run(check(path.read_bytes()))
        failed |= any(not c.ok for c in checks)
        sys.stdout.write(report(path.name, checks) + "\n\n")
    sys.exit(1 if failed else 0)
