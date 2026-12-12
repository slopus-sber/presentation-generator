"""Язык текста в экспорте PPTX: русский, чтобы PowerPoint не подчёркивал текст."""

import io
import re
import zipfile

from pg_core.models import Deck, Item, Segment, Slide, SlideKind
from pg_generator import render_pptx

_KINDS_WITH_ITEMS: list[tuple[SlideKind, list[tuple[str, str]]]] = [
    ("bullets", [("", "Первый пункт"), ("", "Второй пункт")]),
    ("kpi", [("21 430", "выпускников"), ("72,6", "средний балл")]),
    ("chart", [("214", "2025"), ("187", "2024")]),
    ("pie", [("60 %", "город"), ("40 %", "село")]),
    ("progress", [("98,7 %", "аттестат")]),
    ("timeline", [("2024", "старт"), ("2025", "итоги")]),
    ("process", [("Подготовка", "реестр"), ("Смены", "лето")]),
    ("cards", [("Медицина", "осмотры"), ("Территория", "охрана")]),
]


def _seg(text: str) -> list[Segment]:
    return [Segment(text=text)] if text else []


def _deck() -> Deck:
    slides = [
        Slide(kind="title", title=_seg("Итоги года"), subtitle=_seg("Докладчик")),
        *(
            Slide(
                kind=kind,
                title=_seg("Заголовок слайда"),
                items=[Item(value=_seg(v), text=_seg(t)) for v, t in items],
                notes="Заметки докладчика",
            )
            for kind, items in _KINDS_WITH_ITEMS
        ),
        Slide(kind="closing", title=_seg("Спасибо за внимание!")),
    ]
    return Deck(title="Итоги года", slides=slides)


def test_all_text_is_russian() -> None:
    data = render_pptx.render(_deck(), render_pptx.TEMPLATE)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        parts = {
            name: z.read(name).decode()
            for name in z.namelist()
            if name.endswith(".xml") and name.startswith("ppt/")
        }
    assert any("/charts/" in name for name in parts), "в тесте нет диаграмм"
    assert any("notesSlide" in name for name in parts), "в тесте нет заметок"
    for name, xml in parts.items():
        assert 'lang="en-US"' not in xml, name
        assert 'val="en-US"' not in xml, name
        # У каждого фрагмента текста язык задан явно.
        for run in re.findall(r"<a:r>.*?</a:r>", xml, flags=re.DOTALL):
            assert 'lang="ru-RU"' in run, (name, run[:200])
