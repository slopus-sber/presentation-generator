"""Регрессии по найденным багам: цифры, ПДн, правка через чат, операции, файлы."""

import time
from pathlib import Path

import pytest
from pg_core.models import Deck, Fact, Item, ReplaceSlides, Segment, Slide, SourceRef
from pg_core.ops import apply_op, sanitize_facts
from pg_generator import ingest, privacy
from pg_generator.composer import Checker, _slides_from, deck_to_llm, manual_numbers
from pg_generator.pipeline import _keep_service_slides


def _fact(fid: str, raw: str, context: str) -> Fact:
    return Fact(
        id=fid, raw=raw, value=None, ref=SourceRef(source="d", block=1), context=context
    )


FACTS = {
    "F-1": _fact("F-1", "9", "Проект охватил 9 муниципалитетов"),
    "F-2": _fact("F-2", "15", "Число школ 15"),
    "F-3": _fact("F-3", "214", "Стобалльников 214"),
}


def _text(segs: list[Segment] | None) -> str:
    assert segs is not None
    return "".join(s.text for s in segs)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("в 9 {F-1} муниципалитетах", "в 9 муниципалитетах"),
        ("в {F-1} 9 муниципалитетах", "в 9 муниципалитетах"),
        ("в {F-1} {F-1} муниципалитетах", "в 9 муниципалитетах"),
    ],
)
def test_number_next_to_its_reference_is_not_doubled(raw: str, expected: str) -> None:
    segs = Checker(FACTS, privacy.PiiMap(), "grounded").segments(raw, "t")
    assert _text(segs) == expected


def test_small_number_linked_only_when_context_matches() -> None:
    ch = Checker(FACTS, privacy.PiiMap(), "grounded")
    # «15» в другом смысле не должно стать ссылкой на «число школ 15»
    assert ch.segments("Рост в 15 раз", "t") is None
    fixed = Checker(FACTS, privacy.PiiMap(), "grounded").segments("Школ 15", "t")
    assert fixed is not None
    assert any(s.fact == "F-2" for s in fixed)


@pytest.mark.parametrize(
    "text",
    [
        "Петровой Марии Ивановны",
        "Козлов Пётр Ильич",
        "ИВАНОВ ИВАН ИВАНОВИЧ",
        "Анна Петрова",
        "Петров И.",
        "Алиев Рашид Гейдар оглы",
        "тел. (343) 312-00-01",
        "СНИЛС 12345678901",
        "ИНН 667012345678",
    ],
)
def test_pii_forms_hidden(text: str) -> None:
    anon = privacy.anonymize(text, privacy.PiiMap())
    assert "[" in anon
    assert not any(ch.isdigit() for ch in anon.split("]")[-1])


def test_pii_does_not_merge_different_people_or_eat_numbers() -> None:
    pii = privacy.PiiMap()
    assert privacy.anonymize("Сидоров А.Б. и Сидорова А.Б.", pii) == "[ФИО_1] и [ФИО_2]"
    text = "в 2018 345 678 90 12 человек, 8 905 выпускников"
    assert privacy.anonymize(text, privacy.PiiMap()) == text


def test_edit_sends_manually_typed_pii_anonymized() -> None:
    deck = Deck(
        title="Отчёт",
        slides=[
            Slide(
                # id задан: случайный мог содержать «912».
                id="s1",
                kind="bullets",
                title=[Segment(text="Контакты")],
                items=[
                    Item(text=[Segment(text="Сидоров Пётр Петрович, +7 912 123-45-67")])
                ],
                notes="Позвонить Кузнецову П. А.",
            )
        ],
    )
    sent = str(deck_to_llm(deck, privacy.PiiMap()))
    assert "Сидоров" not in sent
    assert "912" not in sent
    assert "Кузнецову" not in sent


def test_edit_keeps_old_title_and_notes_on_errors() -> None:
    old = Slide(
        id="s1", kind="bullets", title=[Segment(text="А")], notes="Заметка 2023"
    )
    data = {
        "title": "Итоги 777",
        "slides": [
            {"id": "s1", "kind": "bullets", "title": "А", "items": [], "notes": "999"}
        ],
    }
    ch = Checker({}, privacy.PiiMap(), "grounded", {"2023"})
    title, slides = _slides_from(data, ch, {"s1"}, "Прежнее название", {"s1": old})
    assert title == "Прежнее название"
    assert slides[0].notes == "Заметка 2023"


def test_manual_numbers_include_notes_and_title() -> None:
    deck = Deck(
        title="План на 2030", slides=[Slide(kind="bullets", title=[], notes="Было 45")]
    )
    assert {"2030", "45"} <= manual_numbers(deck)


def test_service_slides_stay_where_they_were() -> None:
    def s(i: str, kind: str) -> Slide:
        return Slide(id=i, kind=kind, title=[])  # type: ignore[arg-type]  # kind — SlideKind

    old = [s("c1", "bullets"), s("t", "title"), s("c2", "bullets"), s("end", "closing")]
    new = [s("c1", "bullets"), s("c2", "bullets"), s("c3", "bullets")]
    out = [x.id for x in _keep_service_slides(old, new)]
    assert out == ["c1", "t", "c2", "c3", "end"]


def test_user_cannot_forge_fact_links() -> None:
    deck = Deck(
        title="T",
        slides=[Slide(id="a", kind="bullets", title=[])],
        facts={"F-1": _fact("F-1", "72,6", "балл")},
    )
    forged = Slide(
        id="a",
        kind="bullets",
        title=[],
        items=[
            Item(
                text=[Segment(text="999", fact="F-1"), Segment(text="72,6", fact="F-1")]
            )
        ],
    )
    clean = sanitize_facts(forged, deck.facts)
    assert [seg.fact for seg in clean.items[0].text] == [None, "F-1"]
    fake = {"F-1": _fact("F-1", "777", "подделка")}
    out = apply_op(deck, ReplaceSlides(slides=[forged], facts=fake), trusted=False)
    assert out.facts["F-1"].raw == "72,6"


def test_long_text_cut_with_flag_and_prompt_kept(tmp_path: Path) -> None:
    big = tmp_path / "a.txt"
    big.write_text("x" * (ingest.MAX_CHARS + 10), encoding="utf-8")
    blocks, truncated = ingest.collect("Моя просьба " * 60, [(big, "a.txt")])
    assert truncated
    assert blocks[0].source == "Текст запроса"
    assert sum(len(b.text) for b in blocks) == ingest.MAX_CHARS


def test_cp1251_and_binary_text_files(tmp_path: Path) -> None:
    win = tmp_path / "w.txt"
    win.write_bytes("Средний балл 72,6".encode("cp1251"))
    assert ingest.read_file(win, "w.txt")[0].text == "Средний балл 72,6"
    junk = tmp_path / "j.txt"
    junk.write_bytes(bytes(range(32)) * 50)
    with pytest.raises(ValueError, match="не похож на текстовый"):
        ingest.read_file(junk, "j.txt")


def test_broken_docx_gives_clear_error(tmp_path: Path) -> None:
    bad = tmp_path / "b.docx"
    bad.write_bytes(b"not a zip")
    with pytest.raises(ValueError, match="повреждён"):
        ingest.read_file(bad, "b.docx")


def test_slide_marks_dropped_and_long_spaces_fast() -> None:
    marks = ["СЛАЙД", "Слайд 3", "(слайд № 12).", "слайд№4:"]
    assert ingest._join_lines([*marks, "Итоги года"]) == ["Итоги года"]
    # Строка «слайд» с длинным хвостом пробелов разбиралась секунды.
    line = "слайд" + " " * 1000 + "x"
    start = time.perf_counter()
    assert ingest._join_lines([line]) == [line]
    assert time.perf_counter() - start < 1
