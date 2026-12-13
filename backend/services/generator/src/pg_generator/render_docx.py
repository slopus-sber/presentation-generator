"""Речь докладчика в порядке показа слайдов."""

import io
import re

from docx import Document
from docx.shared import Mm, Pt
from pg_core.models import Deck, Segment, Slide


def _clean(text: str) -> str:
    """Текст без управляющих символов, которых не бывает в документе Word."""
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "", text).strip()


def _text(parts: list[Segment]) -> str:
    """Простой текст поля."""
    return _clean("".join(part.text for part in parts))


def _speech(slide: Slide, title: str) -> str:
    """Текст речи к слайду: заметки докладчика или пересказ слайда."""
    notes = _clean(slide.speaker_notes())
    if notes:
        return notes
    lines = [_text(slide.subtitle)]
    for item in slide.items:
        value, text = _text(item.value), _text(item.text)
        lines.append(" — ".join(filter(None, (value, text))))
    endings = (".", "!", "?", "…")
    sentences = [f"Рассмотрим тему «{title}»."] if title else []
    sentences.extend(s if s.endswith(endings) else f"{s}." for s in lines if s)
    return " ".join(sentences) or "[На слайде нет текста и заметок.]"


def render(deck: Deck) -> bytes:
    """Собирает DOCX с разделом для каждого слайда."""
    doc = Document()
    section = doc.sections[0]
    section.page_width = Mm(210)
    section.page_height = Mm(297)
    section.left_margin = section.right_margin = Mm(22)
    doc.add_heading(_clean(deck.title) or "Речь докладчика", level=0)
    for number, slide in enumerate(deck.slides, 1):
        title = " ".join(_text(slide.title).split())
        heading = f"Слайд {number}"
        doc.add_heading(f"{heading}. {title}" if title else heading, level=1)
        for line in _speech(slide, title).splitlines():
            if line.strip():
                paragraph = doc.add_paragraph()
                paragraph.paragraph_format.line_spacing = 1.25
                paragraph.paragraph_format.widow_control = True
                paragraph.add_run(line.strip()).font.size = Pt(14)
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()
