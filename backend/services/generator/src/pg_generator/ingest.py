"""Разбор входных файлов в блоки текста с привязкой к источнику."""

import re
from dataclasses import dataclass
from pathlib import Path

MAX_CHARS = 80_000  # ограничение объёма текста, уходящего дальше по пайплайну


@dataclass
class Block:
    source: str  # имя файла или «Текст запроса»
    index: int  # номер блока внутри источника, с 1
    text: str


def _split_text(text: str) -> list[str]:
    parts = [p.strip() for p in re.split(r"\n\s*\n|\r\n\s*\r\n", text)]
    out: list[str] = []
    for p in parts:
        if not p:
            continue
        if len(p) > 1500:  # длинные «простыни» без пустых строк режем по строкам
            out.extend(line.strip() for line in p.splitlines() if line.strip())
        else:
            out.append(p)
    return out


def _read_docx(path: Path) -> list[str]:
    from docx import Document

    doc = Document(str(path))
    parts = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
    for table in doc.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells]
            line = " | ".join(dict.fromkeys(c for c in cells if c))  # объединённые ячейки повторяются
            if line:
                parts.append(line)
    return parts


def _read_pdf(path: Path) -> list[str]:
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(str(path))
    parts: list[str] = []
    for page in pdf:
        text = page.get_textpage().get_text_range()
        parts.extend(_split_text(text.replace("\r", "")))
    return parts


def _read_pptx(path: Path) -> list[str]:
    from pptx import Presentation

    prs = Presentation(str(path))
    parts: list[str] = []
    for slide in prs.slides:
        for shape in slide.shapes:
            if shape.has_text_frame and shape.text_frame.text.strip():
                parts.append(shape.text_frame.text.strip())
    return parts


READERS = {
    ".docx": _read_docx,
    ".pdf": _read_pdf,
    ".pptx": _read_pptx,
}


def read_file(path: Path, name: str) -> list[Block]:
    ext = path.suffix.lower()
    if ext in READERS:
        parts = READERS[ext](path)
    elif ext in {".txt", ".md", ".csv"}:
        parts = _split_text(path.read_text(encoding="utf-8", errors="replace"))
    else:
        raise ValueError(f"Формат {ext or 'без расширения'} пока не поддерживается: загрузите DOCX, PDF, PPTX или TXT")
    return [Block(name, i, t) for i, t in enumerate(parts, 1)]


def collect(prompt: str, files: list[tuple[Path, str]]) -> list[Block]:
    """Все блоки запроса: сначала файлы, затем текст из поля ввода."""
    blocks: list[Block] = []
    for path, name in files:
        blocks.extend(read_file(path, name))
    if prompt.strip():
        blocks.extend(Block("Текст запроса", i, t) for i, t in enumerate(_split_text(prompt), 1))
    total, kept = 0, []
    for b in blocks:
        total += len(b.text)
        if total > MAX_CHARS:
            break
        kept.append(b)
    return kept
