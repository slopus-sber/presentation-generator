"""Вспомогательные расчёты рендера PPTX: переносы, кегли kpi, сетка карточек."""

import pytest
from pg_core.models import Item, Segment, Slide
from pg_generator.pptx_base import AREA, hyphenate
from pg_generator.pptx_kinds import _cards_grid, _kpi_sizes

SHY = "­"


@pytest.mark.parametrize(
    ("word", "parts"),
    [
        ("образование", ["об", "ра", "зо", "ва", "ние"]),
        ("подъезд", ["подъ", "езд"]),
        ("сайт", ["сайт"]),
        ("мы", ["мы"]),
        ("стройка", ["строй", "ка"]),
    ],
)
def test_hyphenate(word: str, parts: list[str]) -> None:
    assert hyphenate(word).split(SHY) == parts


def test_hyphenate_keeps_letters() -> None:
    for word in ("Министерство", "просвещения", "Свердловской", "области"):
        assert hyphenate(word).replace(SHY, "") == word


def _slide(n: int) -> Slide:
    items = [
        Item(value=[Segment(text="5")], text=[Segment(text="текст")]) for _ in range(n)
    ]
    return Slide(kind="cards", title=[Segment(text="Блоки")], items=items)


@pytest.mark.parametrize(("n", "cols"), [(1, 1), (3, 3), (4, 2), (5, 3), (6, 3)])
def test_cards_grid_columns(n: int, cols: int) -> None:
    assert _cards_grid(_slide(n), AREA).cols == cols


def test_kpi_start_size_depends_on_values_and_count() -> None:
    short = _kpi_sizes(2, ["5", "7"], ["a", "b"], AREA)
    long = _kpi_sizes(2, ["1 234 567 890", "7"], ["a", "b"], AREA)
    many = _kpi_sizes(4, ["5", "7", "8", "9"], ["a", "b", "c", "d"], AREA)
    assert short[0] > long[0]
    assert short[0] >= many[0]
