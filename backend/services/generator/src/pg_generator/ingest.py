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


MAX_BLOCK = 1500


def _split_long(p: str) -> list[str]:
    """Длинный кусок без переносов режем по предложениям (а сплошной текст — по длине), чтобы не потерять его целиком."""
    if len(p) <= MAX_BLOCK:
        return [p]
    out: list[str] = []
    cur = ""
    for sent in re.split(r"(?<=[.!?…])\s+", p):
        while len(sent) > MAX_BLOCK:  # «предложение» без точек
            cut = sent.rfind(" ", 0, MAX_BLOCK)
            cut = cut if cut > MAX_BLOCK // 2 else MAX_BLOCK
            if cur:
                out.append(cur)
                cur = ""
            out.append(sent[:cut].strip())
            sent = sent[cut:].strip()
        if cur and len(cur) + 1 + len(sent) > MAX_BLOCK:
            out.append(cur)
            cur = sent
        else:
            cur = f"{cur} {sent}".strip()
    if cur:
        out.append(cur)
    return [x for x in out if x]


def _split_text(text: str) -> list[str]:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    out: list[str] = []
    for p in (p.strip() for p in re.split(r"\n\s*\n", text)):
        if not p:
            continue
        if len(p) > MAX_BLOCK:  # длинные «простыни» без пустых строк режем по строкам, а длинные строки — по предложениям
            for line in p.splitlines():
                if line.strip():
                    out.extend(_split_long(line.strip()))
        else:
            out.append(p)
    return out


def _decode(data: bytes) -> str:
    """Текстовый файл в любой из распространённых кодировок: UTF-8 (с BOM и без), UTF-16, Windows-1251."""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    try:
        return data.decode("cp1251")
    except UnicodeDecodeError:
        return data.decode("utf-8", errors="replace")


def _read_docx(path: Path) -> list[str]:
    from docx import Document

    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc = Document(str(path))
    parts: list[str] = []
    # Абзацы и таблицы — в том порядке, в каком они стоят в документе: цифры таблицы остаются рядом с пояснением.
    for el in doc.element.body.iterchildren():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "p":
            text = Paragraph(el, doc).text.strip()
            if text:
                parts.extend(_split_long(text))
        elif tag == "tbl":
            for row in Table(el, doc).rows:
                seen, cells = set(), []
                for c in row.cells:
                    if id(c._tc) in seen:  # объединённая ячейка повторяется в каждой колонке, которую занимает
                        continue
                    seen.add(id(c._tc))
                    if c.text.strip():
                        cells.append(c.text.strip())
                if cells:
                    parts.append(" | ".join(cells))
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

    from pptx.enum.shapes import MSO_SHAPE_TYPE

    def shapes_text(shapes) -> list[str]:
        out: list[str] = []
        for shape in shapes:
            if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
                out.extend(shapes_text(shape.shapes))
            elif getattr(shape, "has_table", False) and shape.has_table:
                for row in shape.table.rows:
                    cells = [c.text.strip() for c in row.cells if c.text.strip()]
                    if cells:
                        out.append(" | ".join(dict.fromkeys(cells)))
            elif shape.has_text_frame and shape.text_frame.text.strip():
                out.append(shape.text_frame.text.strip())
        return out

    prs = Presentation(str(path))
    parts: list[str] = []
    for slide in prs.slides:
        parts.extend(shapes_text(slide.shapes))
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                parts.append(notes)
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
        parts = _split_text(_decode(path.read_bytes()))
    else:
        raise ValueError(f"Формат {ext or 'без расширения'} пока не поддерживается: загрузите DOCX, PDF, PPTX или TXT")
    return [Block(name, i, t) for i, t in enumerate(parts, 1)]


def collect(prompt: str, files: list[tuple[Path, str]]) -> tuple[list[Block], bool]:
    """Все блоки запроса: сначала файлы, затем текст из поля ввода. Второе значение — текст обрезан по MAX_CHARS."""
    blocks: list[Block] = []
    for path, name in files:
        blocks.extend(read_file(path, name))
    if prompt.strip():
        blocks.extend(Block("Текст запроса", i, t) for i, t in enumerate(_split_text(prompt), 1))
    total, kept = 0, []
    for b in blocks:
        if total + len(b.text) > MAX_CHARS:
            rest = MAX_CHARS - total
            if rest > 200:  # хвост последнего блока, а не весь блок
                kept.append(Block(b.source, b.index, b.text[:rest].rsplit(" ", 1)[0]))
            return kept, True
        total += len(b.text)
        kept.append(b)
    return kept, False
