"""Разбор входных файлов в блоки текста с привязкой к источнику."""

import re
from dataclasses import dataclass
from pathlib import Path

# У pypdfium2 нет аннотаций типов.
import pypdfium2 as pdfium  # type: ignore[import-untyped]
from docx import Document
from pptx import Presentation

# Ограничение объёма текста, уходящего дальше по пайплайну.
MAX_CHARS = 80_000
# Длинные «простыни» без пустых строк режем по строкам.
MAX_PARAGRAPH_CHARS = 1500


@dataclass
class Block:
    """Абзац или строка таблицы с привязкой к источнику."""

    # Имя файла или «Текст запроса»
    source: str
    # Номер блока внутри источника, с 1.
    index: int
    text: str


def _split_text(text: str) -> list[str]:
    """Абзацы текста; длинные куски без пустых строк — по строкам."""
    parts = [p.strip() for p in re.split(r"\n\s*\n|\r\n\s*\r\n", text)]
    out: list[str] = []
    for p in parts:
        if not p:
            continue
        if len(p) > MAX_PARAGRAPH_CHARS:
            out.extend(line.strip() for line in p.splitlines() if line.strip())
        else:
            out.append(p)
    return out


def _read_docx(path: Path) -> list[str]:
    """Абзацы и строки таблиц DOCX."""
    doc = Document(str(path))
    parts = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
    for table in doc.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells]
            # Объединённые ячейки повторяются.
            line = " | ".join(dict.fromkeys(c for c in cells if c))
            if line:
                parts.append(line)
    return parts


def _read_pdf(path: Path) -> list[str]:
    """Текст страниц PDF по абзацам (сканы без текстового слоя дают пусто)."""
    pdf = pdfium.PdfDocument(str(path))
    parts: list[str] = []
    for page in pdf:
        text = page.get_textpage().get_text_range()
        parts.extend(_split_text(text.replace("\r", "")))
    return parts


def _read_pptx(path: Path) -> list[str]:
    """Текст фигур слайдов PPTX."""
    prs = Presentation(str(path))
    return [
        shape.text_frame.text.strip()
        for slide in prs.slides
        for shape in slide.shapes
        if shape.has_text_frame and shape.text_frame.text.strip()
    ]


READERS = {
    ".docx": _read_docx,
    ".pdf": _read_pdf,
    ".pptx": _read_pptx,
}


# Доля «битых» символов, после которой текст считается не текстом.
_MAX_JUNK_SHARE = 0.05


def _read_text(path: Path, name: str) -> str:
    """Текст файла в UTF-8 или Windows-1251 (так сохраняет Блокнот в Windows)."""
    data = path.read_bytes()
    for encoding in ("utf-8-sig", "cp1251"):
        try:
            text = data.decode(encoding)
        except UnicodeDecodeError:
            continue
        junk = sum(1 for ch in text if ch < " " and ch not in "\n\r\t")
        if junk <= len(text) * _MAX_JUNK_SHARE:
            return text
    msg = f"«{name}» не похож на текстовый файл. Сохраните доклад как DOCX или TXT"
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
            f"Формат {ext or 'без расширения'} пока не поддерживается: "
            "загрузите DOCX, PDF, PPTX или TXT"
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
