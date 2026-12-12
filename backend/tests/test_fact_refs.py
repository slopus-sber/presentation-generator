"""Ссылки на факты в любой записи модели превращаются в числа, а не в текст «F-13»."""

from typing import Any

import pytest
from pg_core.models import Fact
from pg_generator import facts, ingest, privacy
from pg_generator.composer import Checker, _slides_from


def _registry() -> tuple[dict[str, Fact], str]:
    block = ingest.Block("доклад.txt", 1, "Охват вырос с 61 % до 78,4 % за год.")
    return facts.extract([(block, block.text)])


@pytest.mark.parametrize(
    "written",
    ["⟦F-2⟧", "[F-2]", "{{F-2}}", "{ F-2 }", "F-2", "F\u20112", "{F-2}"],
)
def test_any_ref_spelling_becomes_number(written: str) -> None:
    registry, text = _registry()
    assert "⟦F-2⟧" in text
    ch = Checker(registry, privacy.PiiMap(), "grounded", source=text)
    segs = ch.segments(f"стало {written}", "слайд 1")
    assert segs is not None, ch.errors
    assert [s.fact for s in segs] == [None, "F-2"]
    assert "".join(s.text for s in segs) == "стало 78,4 %"


def test_compare_slide_from_real_report() -> None:
    """Случай из реального проекта: на слайде «было → стало» остались «⟦F-13⟧»."""
    registry, text = _registry()
    data: dict[str, Any] = {
        "title": "Охват",
        "slides": [
            {
                "id": "",
                "kind": "compare",
                "title": "Охват за год",
                "subtitle": "",
                "notes": "",
                "items": [
                    {"value": "⟦F-1⟧", "text": "было"},
                    {"value": "⟦F-2⟧", "text": "стало"},
                ],
            }
        ],
    }
    ch = Checker(registry, privacy.PiiMap(), "grounded", source=text)
    _, slides = _slides_from(data, ch, set())
    values = ["".join(s.text for s in it.value) for it in slides[0].items]
    assert values == ["61 %", "78,4 %"]
    assert all(it.value[0].fact for it in slides[0].items)


def test_unknown_ref_is_error_not_text() -> None:
    registry, text = _registry()
    ch = Checker(registry, privacy.PiiMap(), "grounded", source=text)
    assert ch.segments("было ⟦F-99⟧", "слайд 1") is None
    assert ch.errors


def test_plain_words_with_f_are_untouched() -> None:
    assert facts.normalize_refs("класс AF-1 и (данные {F-3})") == (
        "класс AF-1 и (данные {F-3})"
    )
