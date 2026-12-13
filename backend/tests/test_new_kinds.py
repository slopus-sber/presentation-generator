"""Виды из образцов шаблона: таблица, график, галочки, шевроны, цифры с пояснением,
диаграмма с выводами и цитата."""

from typing import Any

from pg_core.models import Deck, Fact, Slide, SourceRef
from pg_generator import privacy
from pg_generator.composer import Checker, _slides_from, deck_to_llm


def _fact(fid: str, raw: str) -> Fact:
    ref = SourceRef(source="d", block=1)
    return Fact(id=fid, raw=raw, value=None, ref=ref, context="")


def _slides(
    kind: str, items: list[dict[str, str]], mode: str = "topic"
) -> tuple[Checker, list[Slide]]:
    facts = {"F-1": _fact("F-1", "62,3"), "F-2": _fact("F-2", "64,8")}
    ch = Checker(facts, privacy.PiiMap(), mode)  # type: ignore[arg-type]
    raw: dict[str, Any] = {
        "id": "",
        "kind": kind,
        "title": "Т",
        "subtitle": "",
        "notes": "",
    }
    _, slides = _slides_from(
        {"title": "Т", "slides": [raw | {"items": items}]}, ch, set()
    )
    return ch, slides


def test_table_cells_from_text() -> None:
    _, slides = _slides(
        "table",
        [
            {"value": "Предмет", "text": "Было | Стало"},
            {"value": "Математика", "text": "{F-1} | {F-2} | лишняя"},
            {"value": "Физика", "text": "{F-1}"},
        ],
        mode="grounded",
    )
    [slide] = slides
    assert slide.kind == "table"
    rows = [[seg.text for c in i.cells for seg in c] for i in slide.items]
    assert rows[0] == ["Было", "Стало"]
    # лишняя ячейка отброшена, ссылки на факты сохранены
    assert [c[0].fact for c in slide.items[1].cells] == ["F-1", "F-2"]
    assert len(slide.items[2].cells) == 2


def test_table_without_columns_becomes_list() -> None:
    ch, slides = _slides(
        "table",
        [
            {"value": "Шапка", "text": ""},
            {"value": "А", "text": ""},
            {"value": "Б", "text": ""},
        ],
    )
    assert slides[0].kind == "bullets"
    assert any("нет столбцов" in e for e in ch.errors)


def test_table_round_trip_to_llm() -> None:
    _, slides = _slides(
        "table",
        [
            {"value": "Год", "text": "А | Б"},
            {"value": "2024", "text": "1 | 2"},
            {"value": "2025", "text": "3 | 4"},
        ],
    )
    data = deck_to_llm(Deck(title="Т", slides=slides), privacy.PiiMap())
    assert data["slides"][0]["items"][1] == {"value": "2024", "text": "1 | 2"}


def test_blocks_put_numbers_first() -> None:
    _, slides = _slides(
        "blocks",
        [{"value": "", "text": "пояснение"}, {"value": "1 240", "text": "педагогов"}],
    )
    [slide] = slides
    assert slide.kind == "blocks"
    assert slide.items[0].value[0].text == "1 240"
    assert slide.items[1].text[0].text == "Пояснение"


def test_insights_without_conclusions_is_chart() -> None:
    _, slides = _slides(
        "insights",
        [
            {"value": "64,8", "text": "2024"},
            {"value": "68,3", "text": "2025"},
            {"value": "70", "text": "2026"},
        ],
    )
    assert slides[0].kind == "chart"


def test_line_needs_numbers() -> None:
    ch, slides = _slides(
        "line",
        [
            {"value": "много", "text": "2023"},
            {"value": "мало", "text": "2024"},
            {"value": "5", "text": "2025"},
        ],
    )
    assert slides[0].kind == "bullets"
    assert ch.errors


def test_quote_keeps_author() -> None:
    _, slides = _slides(
        "quote", [{"value": "Министр", "text": "Качество рядом с домом"}]
    )
    [slide] = slides
    assert slide.kind == "quote"
    assert slide.items[0].value[0].text == "Министр"


# Подписи на пределе длины из prompts/kinds_rules.txt: проверка генератора
# меряет слайд той же раскладкой, что и выгрузка (pptx_extra).
_WIDE = "Показатель 2025 | Показатель 2024 | Показатель 2023 | Изменение"


def _table(head: str, cell: str, rows: int) -> list[dict[str, str]]:
    n = head.count("|") + 1
    return [{"value": "Территория", "text": head}] + [
        {"value": f"Муниципальный округ {k}", "text": " | ".join([cell] * n)}
        for k in range(rows)
    ]


def test_wide_table_that_does_not_fit_goes_back_to_model() -> None:
    ch, slides = _slides("table", _table(_WIDE, "работа без доплаты", 7))
    [slide] = slides
    # строки не выброшены: замечание мягкое, модель переделывает слайд
    assert slide.kind == "table"
    assert len(slide.items) == 8
    assert any("таблица не помещается" in s for s in ch.soft)
    assert ch.bad == {1}


def test_tables_that_fit_pass() -> None:
    for items in (
        _table(_WIDE, "работа без доплаты", 5),
        _table("2023 | 2024 | 2025 | Итог", "есть", 7),
        _table("Было | Стало", "работа без доплаты", 7),
    ):
        ch, _ = _slides("table", items)
        assert not ch.soft, items


def _blocks(numbers: int) -> list[dict[str, str]]:
    caption = "педагогов прошли курсы повышения квалиф"  # 40 символов
    return [{"value": "1 240", "text": caption} for _ in range(numbers)] + [
        {"value": "", "text": "Курсы прошли все школы округа"}
    ]


def test_three_number_blocks_go_back_to_model() -> None:
    ch, slides = _slides("blocks", _blocks(3))
    assert slides[0].kind == "blocks"
    assert any("не помещаются в блоки" in s for s in ch.soft)


def test_two_number_blocks_fit() -> None:
    ch, slides = _slides("blocks", _blocks(2))
    assert slides[0].kind == "blocks"
    assert not ch.soft
