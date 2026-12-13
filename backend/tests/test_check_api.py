"""Отчёт проверки в api: индекс доклада в документе, события после правок."""

import uuid

from pg_api import checks
from pg_api.db import DeckRow
from pg_core.factcheck import build_index
from pg_core.models import Deck, Item, JobResult, Segment, Slide, UpdateSlide
from pg_core.ops import apply_op


def _deck(text: str) -> Deck:
    return Deck(
        title="Т",
        slides=[
            Slide(
                id="s1",
                kind="bullets",
                title=[Segment(text="Итоги")],
                items=[Item(id="i1", text=[Segment(text=text)])],
            )
        ],
    )


def _row(deck: Deck, *, index: bool = True) -> DeckRow:
    source = build_index(["В работе семинара приняли участие 65 педагогов."])
    return DeckRow(
        project_id=uuid.uuid4(),
        revision=7,
        document=deck.model_dump(mode="json"),
        check_index=source.model_dump(mode="json") if index else None,
    )


def test_report_marks_unconfirmed_values() -> None:
    report = checks.report(_row(_deck("Участники — 56 педагогов")))
    assert report is not None
    assert report["revision"] == 7
    [entry] = report["entries"]
    assert entry["text"] == "56"
    assert entry["ok"] is False
    assert entry["note"] == "В докладе указано 65"
    assert entry["slide_id"] == "s1"
    assert entry["item_id"] == "i1"


def test_report_follows_manual_edit() -> None:
    deck = _deck("Участники — 65 педагогов")
    row = _row(deck)
    report = checks.report(row)
    assert report is not None
    assert [e["ok"] for e in report["entries"]] == [True]
    # Пользователь поменял число на слайде: отчёт строится по новому документу.
    slide = deck.slides[0].model_copy(
        update={"items": [Item(id="i1", text=[Segment(text="Участники — 75")])]}
    )
    edited = apply_op(deck, UpdateSlide(slide=slide), trusted=False)
    event = checks.event(row, edited)
    assert event is not None
    assert event["t"] == "check"
    assert [(e["text"], e["ok"]) for e in event["report"]["entries"]] == [("75", False)]


def test_no_report_without_index() -> None:
    row = _row(_deck("56 педагогов"), index=False)
    assert checks.report(row) is None
    assert checks.event(row) is None
    assert checks.report(None) is None


def test_broken_index_gives_no_report() -> None:
    row = _row(_deck("56 педагогов"))
    row.check_index = {"numbers": "сломано"}
    assert checks.report(row) is None


def test_report_has_no_source_index() -> None:
    # Клиенту уходит только отчёт по слайдам, не словарь доклада.
    report = checks.report(_row(_deck("56 педагогов")))
    assert report is not None
    assert set(report) == {"revision", "has_report", "enabled", "entries"}


def test_job_result_carries_index_and_stays_compatible() -> None:
    index = build_index(["Пришли 65 педагогов."])
    result = JobResult(
        kind="generate", run_id="r", project_id="p", ok=True, check_index=index
    )
    again = JobResult.model_validate_json(result.model_dump_json())
    assert again.check_index == index
    # Итог от generator прежней версии — без индекса.
    old = JobResult.model_validate_json(
        '{"kind": "generate", "run_id": "r", "project_id": "p", "ok": true}'
    )
    assert old.check_index is None


def test_disabled_check_gives_empty_report() -> None:
    row = _row(_deck("Участники — 56 педагогов"))
    row.check_enabled = False
    report = checks.report(row)
    assert report is not None
    assert report["enabled"] is False
    assert report["entries"] == []
