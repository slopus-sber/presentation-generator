"""Разбор входных файлов в блоки текста с привязкой к источнику."""

import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

# У pypdfium2 нет аннотаций типов.
import pypdfium2 as pdfium  # type: ignore[import-untyped]
from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph
from pptx import Presentation
from pptx.shapes.autoshape import Shape
from pptx.shapes.base import BaseShape
from pptx.shapes.graphfrm import GraphicFrame
from pptx.shapes.group import GroupShape

# Ограничение объёма текста, уходящего дальше по пайплайну.
MAX_CHARS = 80_000
# Длинные «простыни» без пустых строк режем по строкам.
MAX_PARAGRAPH_CHARS = 1500


@dataclass(slots=True)
class Block:
    """Абзац или строка таблицы с привязкой к источнику."""

    # Имя файла или «Текст запроса»
    source: str
    # Номер блока внутри источника, с 1.
    index: int
    text: str


def _split_long(p: str) -> list[str]:
    """Длинный кусок без переносов строк — по предложениям, сплошной текст — по длине.

    Иначе такой кусок либо раздувал бы один блок, либо терялся при обрезке целиком.
    """
    if len(p) <= MAX_PARAGRAPH_CHARS:
        return [p]
    out: list[str] = []
    cur = ""
    for sentence in re.split(r"(?<=[.!?\u2026])\s+", p):
        rest = sentence
        while len(rest) > MAX_PARAGRAPH_CHARS:
            # «Предложение» без точек: режем по пробелу ближе к пределу.
            cut = rest.rfind(" ", 0, MAX_PARAGRAPH_CHARS)
            cut = cut if cut > MAX_PARAGRAPH_CHARS // 2 else MAX_PARAGRAPH_CHARS
            if cur:
                out.append(cur)
                cur = ""
            out.append(rest[:cut].strip())
            rest = rest[cut:].strip()
        if cur and len(cur) + 1 + len(rest) > MAX_PARAGRAPH_CHARS:
            out.append(cur)
            cur = rest
        else:
            cur = f"{cur} {rest}".strip()
    if cur:
        out.append(cur)
    return [x for x in out if x]


def _split_text(text: str) -> list[str]:
    """Абзацы текста; длинные куски без пустых строк — по строкам и предложениям."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    out: list[str] = []
    for p in (p.strip() for p in re.split(r"\n\s*\n", text)):
        if not p:
            continue
        if len(p) > MAX_PARAGRAPH_CHARS:
            for line in p.splitlines():
                if line.strip():
                    out.extend(_split_long(line.strip()))
        else:
            out.append(p)
    return out


def _read_docx(path: Path) -> list[str]:
    """Абзацы и строки таблиц DOCX в порядке документа.

    Цифры таблицы остаются рядом с абзацем, который их поясняет.
    """
    doc = Document(str(path))
    parts: list[str] = []
    for el in doc.element.body.iterchildren():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "p":
            text = Paragraph(el, doc).text.strip()
            if text:
                parts.extend(_split_long(text))
        elif tag == "tbl":
            parts.extend(_table_rows(Table(el, doc)))
    return parts


def _table_rows(table: Table) -> list[str]:
    """Строки таблицы DOCX; объединённая ячейка входит в строку один раз."""
    rows: list[str] = []
    for row in table.rows:
        seen: set[int] = set()
        cells: list[str] = []
        for c in row.cells:
            # Объединённая ячейка повторяется в каждой колонке, которую
            # занимает: склеиваем по XML-элементу, а не по тексту, чтобы не
            # терять равные значения в соседних ячейках.
            tc = id(c._tc)  # noqa: SLF001 — у python-docx нет публичного id ячейки
            if tc in seen:
                continue
            seen.add(tc)
            if c.text.strip():
                cells.append(c.text.strip())
        if cells:
            rows.append(" | ".join(cells))
    return rows


# Номер страницы отдельной строкой в начале или конце страницы: «3», «- 3 -».
_PAGE_NUMBER_RE = re.compile(r"^[-\u2013\u2014 ]*\d{1,3}[-\u2013\u2014 ]*$")
# Пометка докладчика «Слайд», «СЛАЙД 3», «(Слайд)» отдельной строкой.
# Каждый \s* стоит после обязательного символа: соседние \s* давали
# кубический перебор на длинных пробелах.
_SLIDE_MARK_RE = re.compile(
    r"^\(?\s*слайд\s*(?:№\s*)?(?:\d+\s*)?\)?[.:]?$", re.IGNORECASE
)
_TERMINAL = ".!?:;"
# Строка короче этой доли обычной ширины строки — конец абзаца, заголовок
# или ячейка таблицы, а не перенос внутри фразы.
_WRAP_SHARE = 0.7
_LINE_WIDTH_PERCENTILE = 0.8


def _pdf_lines(path: Path) -> list[str]:
    """Строки текста всех страниц без номеров страниц; пустая строка — разрыв."""
    pdf = pdfium.PdfDocument(str(path))
    lines: list[str] = []
    for page in pdf:
        text = page.get_textpage().get_text_range()
        # pdfium отдаёт дефис на переносе строки символом U+FFFE.
        text = text.replace("\r", "").replace("￾", "-").replace("­", "")
        page_lines = [ln.strip() for ln in text.split("\n")]
        while page_lines and not page_lines[-1]:
            page_lines.pop()
        while page_lines and not page_lines[0]:
            page_lines.pop(0)
        for edge in (0, -1):
            if page_lines and _PAGE_NUMBER_RE.match(page_lines[edge]):
                page_lines.pop(edge)
        lines.extend(page_lines)
    return lines


def _join_lines(lines: list[str]) -> list[str]:
    """Абзацы из строк вёрстки PDF.

    PDF хранит текст строками: фраза рвётся посреди предложения, и без
    склейки контекст числа обрывается на краю строки. Строка продолжает
    абзац, если следующая начинается со строчной или если строка почти во
    всю ширину и не кончается точкой. Короткие строки (заголовки, ячейки
    таблиц) остаются отдельными.
    """
    widths = sorted(len(ln) for ln in lines if ln)
    if not widths:
        return []
    typical = widths[int(len(widths) * _LINE_WIDTH_PERCENTILE) - 1 or 0]
    out: list[str] = []
    # Пустая prev — граница абзаца; иначе out[-1] — текущий абзац.
    prev = ""
    for line in lines:
        if not line or _SLIDE_MARK_RE.match(line):
            prev = ""
            continue
        if prev and _continues(line, prev, typical):
            out[-1] = f"{out[-1]} {line}"
        else:
            out.append(line)
        prev = line
    return out


def _continues(line: str, prev: str, typical: int) -> bool:
    """Строка продолжает абзац: начата со строчной или prev перенесена."""
    wrapped = len(prev) >= typical * _WRAP_SHARE and prev[-1] not in _TERMINAL
    return line[0].islower() or wrapped


def _read_pdf(path: Path) -> list[str]:
    """Текст PDF по абзацам (сканы без текстового слоя дают пусто)."""
    parts: list[str] = []
    for p in _join_lines(_pdf_lines(path)):
        parts.extend(_split_long(p))
    return parts


def _read_pptx(path: Path) -> list[str]:
    """Текст фигур, таблиц и заметок слайдов PPTX, включая сгруппированные фигуры."""
    prs = Presentation(str(path))
    parts: list[str] = []
    for slide in prs.slides:
        parts.extend(_shapes_text(slide.shapes))
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                parts.append(notes)
    return parts


def _shapes_text(shapes: Iterable[BaseShape]) -> list[str]:
    """Текст фигур; группы разбираются рекурсивно."""
    out: list[str] = []
    for shape in shapes:
        if isinstance(shape, GroupShape):
            out.extend(_shapes_text(shape.shapes))
        elif isinstance(shape, GraphicFrame) and shape.has_table:
            for row in shape.table.rows:
                cells = [c.text.strip() for c in row.cells if c.text.strip()]
                if cells:
                    out.append(" | ".join(dict.fromkeys(cells)))
        elif isinstance(shape, Shape) and shape.text_frame.text.strip():
            out.append(shape.text_frame.text.strip())
    return out


READERS = {
    ".docx": _read_docx,
    ".pdf": _read_pdf,
    ".pptx": _read_pptx,
}


# Доля «битых» символов, после которой текст считается не текстом.
_MAX_JUNK_SHARE = 0.05


def _read_text(path: Path, name: str) -> str:
    """Текст файла в UTF-8, UTF-16 или Windows-1251.

    Последние две кодировки — так сохраняет Блокнот в Windows.
    """
    data = path.read_bytes()
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        # UTF-16 с BOM: так сохраняет «Юникод» в Блокноте Windows.
        return data.decode("utf-16")
    for encoding in ("utf-8-sig", "cp1251"):
        try:
            text = data.decode(encoding)
        except UnicodeDecodeError:
            continue
        junk = sum(1 for ch in text if ch < " " and ch not in "\n\r\t")
        if junk <= len(text) * _MAX_JUNK_SHARE:
            return text
    msg = (
        f"«{name}» не похож на текстовый файл. "
        "Сохраните доклад как документ Word или текстовый файл"
    )
    raise ValueError(msg)


def read_file(path: Path, name: str) -> list[Block]:
    """Блоки текста файла; неподдерживаемый формат — ValueError для пользователя."""
    ext = path.suffix.lower()
    if ext in READERS:
        try:
            parts = READERS[ext](path)
        except Exception as e:
            # Битый или защищённый паролем файл: библиотеки бросают что угодно.
            msg = f"Файл «{name}» повреждён или не открывается. Сохраните его заново"
            raise ValueError(msg) from e
    elif ext in {".txt", ".md", ".csv"}:
        parts = _split_text(_read_text(path, name))
    else:
        msg = (
            f"Файл «{name}» пока не открывается: прикрепите документ Word, "
            "PDF, презентацию PowerPoint или текстовый файл"
        )
        raise ValueError(msg)
    return [Block(name, i, t) for i, t in enumerate(parts, 1)]


def collect(prompt: str, files: list[tuple[Path, str]]) -> tuple[list[Block], bool]:
    """Все блоки запроса и признак, что текст обрезан по MAX_CHARS.

    Текст из поля ввода идёт первым: при обрезке теряется хвост файлов,
    а не то, что пользователь написал сам.
    """
    blocks: list[Block] = []
    if prompt.strip():
        blocks.extend(
            Block("Текст запроса", i, t) for i, t in enumerate(_split_text(prompt), 1)
        )
    for path, name in files:
        blocks.extend(read_file(path, name))
    total = 0
    kept: list[Block] = []
    for b in blocks:
        room = MAX_CHARS - total
        if room <= 0:
            return kept, True
        if len(b.text) > room:
            # Длинный блок без переводов строк режем, а не выбрасываем целиком.
            kept.append(Block(b.source, b.index, b.text[:room]))
            return kept, True
        kept.append(b)
        total += len(b.text)
    return kept, False
