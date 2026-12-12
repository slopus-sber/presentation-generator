import asyncio
import io

import pytest
from docx import Document
from pg_core.models import Deck, ExportJob, Item, JobResult, Segment, Slide
from pg_core.storage import EXPORT_MIME
from pg_generator import convert, pipeline, render_docx, render_pptx
from pptx import Presentation

TEMPLATE = render_pptx.TEMPLATE


def _deck() -> Deck:
    return Deck(
        title="Итоги года",
        slides=[Slide(id="s1", kind="title", title=[Segment(text="Итоги года")])],
    )


class _Storage:
    def __init__(self) -> None:
        self.saved: dict[str, tuple[bytes, str]] = {}

    async def put(self, key: str, data: bytes, content_type: str = "") -> None:
        self.saved[key] = (data, content_type)


async def _noop(stage: int, message: str) -> None:
    pass


def test_export_contract_defaults_to_pptx() -> None:
    job = ExportJob(run_id="r", project_id="p", deck=_deck(), revision=1)
    assert job.format == "pptx"
    assert (
        JobResult(kind="export", run_id="r", project_id="p", ok=True).export_format
        is None
    )
    assert set(EXPORT_MIME) == {"pptx", "pdf", "docx"}


def test_speech_matches_powerpoint_notes() -> None:
    deck = _deck()
    deck.slides.append(
        Slide(kind="closing", title=[Segment(text="Спасибо за внимание!")])
    )
    doc = Document(io.BytesIO(render_docx.render(deck)))
    ppt = Presentation(io.BytesIO(render_pptx.render(deck, TEMPLATE)))
    assert doc.paragraphs[2].text.startswith("Добрый день!")
    assert doc.paragraphs[4].text.startswith("Спасибо за внимание!")
    for i, slide in enumerate(deck.slides):
        speech = doc.paragraphs[2 * i + 2].text
        assert speech == slide.speaker_notes()
        assert speech == ppt.slides[i].notes_slide.notes_text_frame.text


def test_export_speech() -> None:
    deck = _deck()
    deck.slides[0].notes = "Добрый день!\nПодведём итоги."
    deck.slides.append(
        Slide(
            kind="bullets",
            title=[Segment(text="Результаты")],
            items=[Item(value=[Segment(text="Рост")], text=[Segment(text="10 %")])],
        )
    )
    deck.slides.append(Slide(kind="statement", title=[], notes="Спасибо!"))
    storage = _Storage()
    deps = pipeline.Deps(llm=None, storage=storage, template=TEMPLATE)  # type: ignore[arg-type]
    job = ExportJob(run_id="r", project_id="p", deck=deck, revision=1, format="docx")
    key = asyncio.run(pipeline.export(job, deps, _noop))
    assert key == "projects/p/exports/r.v2.docx"
    data, mime = storage.saved[key]
    assert mime.endswith("wordprocessingml.document")
    doc = Document(io.BytesIO(data))
    assert [p.text for p in doc.paragraphs] == [
        "Итоги года",
        "Слайд 1. Итоги года",
        "Добрый день!",
        "Подведём итоги.",
        "Слайд 2. Результаты",
        "Рассмотрим тему «Результаты». Рост — 10 %.",
        "Слайд 3",
        "Спасибо!",
    ]


def test_export_pdf_converts_rendered_pptx(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[bytes] = []

    async def fake_pdf(data: bytes) -> bytes:
        seen.append(data)
        return b"%PDF-fake"

    monkeypatch.setattr(convert, "pptx_to_pdf", fake_pdf)
    storage = _Storage()
    deps = pipeline.Deps(llm=None, storage=storage, template=TEMPLATE)  # type: ignore[arg-type]
    job = ExportJob(
        run_id="r1", project_id="p1", deck=_deck(), revision=3, format="pdf"
    )
    key = asyncio.run(pipeline.export(job, deps, _noop))
    assert key == "projects/p1/exports/r1.pdf"
    assert storage.saved[key] == (b"%PDF-fake", "application/pdf")
    # В конвертер ушёл собранный PPTX.
    assert seen
    assert seen[0][:2] == b"PK"


def test_pdf_without_libreoffice_is_clear_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(convert, "find_soffice", lambda: None)
    with pytest.raises(ValueError, match="PDF сейчас недоступен"):
        asyncio.run(convert.pptx_to_pdf(b"PK"))


@pytest.mark.skipif(convert.find_soffice() is None, reason="LibreOffice не установлен")
def test_pdf_real_conversion() -> None:
    pdf = asyncio.run(convert.pptx_to_pdf(render_pptx.render(_deck(), TEMPLATE)))
    assert pdf.startswith(b"%PDF")
