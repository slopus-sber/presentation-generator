"""Правки по итогам прогона реальных докладов госорганов (декабрь 2026)."""

import asyncio
from typing import Any

from pg_core.models import Deck, Fact, Segment, Slide, SlideKind, SourceRef
from pg_generator import ingest, privacy, screen
from pg_generator.composer import (
    CaseFixer,
    Checker,
    _merge_answers,
    _slides_from,
    canon,
    describe_changes,
)


def _fact(fid: str, raw: str) -> Fact:
    ref = SourceRef(source="d", block=1)
    return Fact(id=fid, raw=raw, value=None, ref=ref, context="")


def _slide(kind: str, items: list[dict[str, str]], title: str = "Т") -> dict[str, Any]:
    return {
        "id": "",
        "kind": kind,
        "title": title,
        "subtitle": "",
        "notes": "",
        "items": items,
    }


def test_pdf_lines_joined_into_paragraphs() -> None:
    lines = [
        "В ГИА участвовало 4122 выпускника (887 выпускников 11-классов, 3235",
        "выпускников 9-х классов).",
        "СЛАЙД",
        "Для проведения ГИА на территории района были организованы 19 пунктов",
        "проведения экзаменов, в которых задействовано 1444 работника.",
        "Итоги года",
        "Таблица 1",
    ]
    assert ingest._join_lines(lines) == [
        (
            "В ГИА участвовало 4122 выпускника (887 выпускников 11-классов, 3235 "
            "выпускников 9-х классов)."
        ),
        (
            "Для проведения ГИА на территории района были организованы 19 пунктов "
            "проведения экзаменов, в которых задействовано 1444 работника."
        ),
        "Итоги года",
        "Таблица 1",
    ]


def test_case_restored_from_source() -> None:
    source = (
        "По оценке Рособрнадзора регион в тройке по ЕГЭ. Выпускники СПО. "
        "Проект «Педагоги и наставники» и детский сад. ДЕТСКИЙ САД — ПРЕДПРИЯТИЕ."
    )
    fix = CaseFixer(source).fix
    assert fix("по оценке рособрнадзора, егэ и спо") == (
        "по оценке Рособрнадзора, ЕГЭ и СПО"
    )
    assert fix("проект «педагоги и наставники»") == "проект «Педагоги и наставники»"
    # Набор капсом — не аббревиатура.
    assert fix("детский сад и предприятие") == "детский сад и предприятие"


def test_numbers_in_words_and_units_link_to_facts() -> None:
    assert canon("57 процентов") == canon("57 %")
    assert canon("88 миллиардов") == canon("88 млрд.")
    facts = {"F-1": _fact("F-1", "250 тыс."), "F-2": _fact("F-2", "57 %")}
    ch = Checker(facts, privacy.PiiMap(), "grounded")
    segs = ch.segments("почти {F-1} тыс. школьников, рост 57 процентов", "т")
    assert segs is not None
    assert "".join(s.text for s in segs) == "почти 250 тыс. школьников, рост 57 %"


def test_year_allowed_in_kpi_caption_but_not_amount_on_timeline() -> None:
    facts = {
        "F-1": _fact("F-1", "88 млрд"),
        "F-2": _fact("F-2", "2024"),
        "F-3": _fact("F-3", "8 млрд"),
        "F-4": _fact("F-4", "2015"),
        "F-5": _fact("F-5", "2027"),
    }
    data = {
        "title": "Т",
        "slides": [
            _slide(
                "kpi",
                [
                    {"value": "{F-1}", "text": "бюджет отрасли в {F-2} году"},
                    {"value": "{F-3}", "text": "на обновление базы"},
                ],
            ),
            _slide(
                "timeline",
                [
                    {"value": "{F-4}", "text": "старт"},
                    {"value": "{F-3}", "text": "средства"},
                    {"value": "{F-5}", "text": "план"},
                ],
            ),
        ],
    }
    ch = Checker(facts, privacy.PiiMap(), "grounded")
    _, slides = _slides_from(data, ch, set())
    assert slides[0].kind == "kpi"
    assert any("не дата" in e for e in ch.errors)
    assert ch.bad == {2}


def test_retry_replaces_only_broken_slides() -> None:
    first = {"title": "А", "slides": [{"n": 1}, {"n": 2}, {"n": 3}]}
    second = {"title": "Б", "slides": [{"n": 10}, {"n": 20}, {"n": 30}]}
    merged = _merge_answers(first, second, {2})
    assert merged["slides"] == [{"n": 1}, {"n": 20}, {"n": 3}]
    assert merged["title"] == "А"
    # Число слайдов изменилось — сопоставить нельзя, берём повтор.
    assert _merge_answers(first, {"slides": [{"n": 1}]}, {2}) == {"slides": [{"n": 1}]}


def test_long_text_and_repeated_numbers_are_soft_errors() -> None:
    facts = {"F-1": _fact("F-1", "90"), "F-2": _fact("F-2", "135")}
    data = {
        "title": "Т",
        "slides": [
            _slide(
                "kpi",
                [
                    {"value": "{F-1}", "text": "объектов"},
                    {"value": "{F-2}", "text": "школ"},
                ],
            ),
            _slide(
                "chart",
                [
                    {"value": "{F-1}", "text": "объекты"},
                    {"value": "{F-2}", "text": "я" * 60},
                ],
            ),
        ],
    }
    ch = Checker(facts, privacy.PiiMap(), "grounded")
    _, slides = _slides_from(data, ch, set())
    assert not ch.errors
    assert len(ch.soft) == 3  # две повторённые цифры и длинная подпись
    assert [s.kind for s in slides] == ["kpi", "chart"]  # содержание не теряется


class _FilterLLM:
    """LLM, которая отказывается от текста со словом «запрет»."""

    async def complete_json(self, *_: object, **__: object) -> dict[str, Any]:
        return {}

    async def blocked(self, text: str) -> bool:
        return "запрет" in text


def test_blocked_paragraphs_dropped_before_generation() -> None:
    blocks = [ingest.Block("d", i, f"абзац {i}") for i in range(1, 9)]
    pairs = [(b, b.text) for b in blocks]
    pairs[5] = (blocks[5], "абзац про запрет")
    kept, dropped = asyncio.run(screen.drop_blocked(_FilterLLM(), pairs))
    assert dropped == ["абзац про запрет"]
    assert len(kept) == 7


def test_edit_reply_described_when_model_left_it_empty() -> None:
    def slide(kind: SlideKind, title: str) -> Slide:
        return Slide(kind=kind, title=[Segment(text=title)])

    title, conclusions, closing = (
        slide("title", "Доклад"),
        slide("bullets", "Выводы"),
        slide("closing", "Спасибо"),
    )
    other = slide("statement", "Главное")
    deck = Deck(
        title="Доклад", mode="grounded", slides=[title, other, conclusions, closing]
    )
    shorter = conclusions.model_copy(update={"title": [Segment(text="Итоги")]})
    added = slide("chart", "Построено школ")
    reply = describe_changes(deck, "Доклад", [other, shorter, added])
    assert reply == "Готово: изменил слайд 3; добавил слайд «Построено школ» (4)."
    assert "не потребовалось" in describe_changes(deck, "Доклад", [other, conclusions])


def test_empty_content_retried_without_changing_slide_numbers() -> None:
    intro = {"kind": "section", "title": "Введение"}
    empty = {"kind": "columns", "title": "Проблема", "items": []}
    end = {"kind": "statement", "title": "Вывод"}
    first = {"slides": [intro, empty, end]}
    ch = Checker({}, privacy.PiiMap(), "grounded")
    _, slides = _slides_from(first, ch, set())
    assert [s.kind for s in slides] == ["section", "statement"]
    assert ch.bad == {2}
    assert ch.errors
    fixed = {**empty, "items": [{"text": "Поиск событий разбросан по чатам"}]}
    second = {"slides": [empty, fixed, empty]}
    merged = _merge_answers(first, second, ch.bad)
    _, slides = _slides_from(merged, Checker({}, privacy.PiiMap(), "grounded"), set())
    assert [s.kind for s in slides] == ["section", "bullets", "statement"]
    assert slides[1].items[0].text[0].text == "Поиск событий разбросан по чатам"


def test_rejected_items_do_not_erase_a_slide() -> None:
    old = Slide(id="old", kind="statement", title=[Segment(text="Прежняя идея")])
    data = {
        "slides": [
            {
                "id": old.id,
                "kind": "bullets",
                "title": "Идея",
                "items": [{"text": "{F-999} участников"}],
            }
        ]
    }
    ch = Checker({}, privacy.PiiMap(), "grounded")
    _, slides = _slides_from(data, ch, {old.id}, old={old.id: old})
    assert slides == [old]
    assert ch.bad == {1}
