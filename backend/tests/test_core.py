"""Ядро: операции над документом и разбор чисел."""

import pytest
from pg_core.models import (
    Deck,
    DeleteSlide,
    InsertSlide,
    MoveSlide,
    ReplaceSlides,
    Segment,
    SetTitle,
    Slide,
    UpdateSlide,
)
from pg_core.numbers import find_numbers, parse_value
from pg_core.ops import OpError, apply_op, replay
from pg_core.text import plural


def _deck() -> Deck:
    return Deck(
        title="Т",
        slides=[
            Slide(id=f"s{i}", kind="bullets", title=[Segment(text=f"Слайд {i}")])
            for i in range(3)
        ],
    )


def test_update_insert_delete_move() -> None:
    d = _deck()
    d = apply_op(
        d,
        UpdateSlide(
            slide=Slide(id="s1", kind="statement", title=[Segment(text="Новое")])
        ),
    )
    assert d.slides[1].kind == "statement"
    d = apply_op(
        d, InsertSlide(index=0, slide=Slide(id="new", kind="section", title=[]))
    )
    assert [s.id for s in d.slides] == ["new", "s0", "s1", "s2"]
    d = apply_op(d, MoveSlide(id="new", index=3))
    assert [s.id for s in d.slides] == ["s0", "s1", "s2", "new"]
    d = apply_op(d, DeleteSlide(id="s0"))
    assert [s.id for s in d.slides] == ["s1", "s2", "new"]
    d = apply_op(d, SetTitle(title="  Название  "))
    assert d.title == "Название"


def test_apply_does_not_mutate_and_validates() -> None:
    d = _deck()
    apply_op(d, DeleteSlide(id="s0"))
    assert len(d.slides) == 3
    with pytest.raises(OpError):
        apply_op(d, DeleteSlide(id="нет"))
    with pytest.raises(OpError):
        apply_op(d, ReplaceSlides(slides=[]))


def test_numbers() -> None:
    text = (
        "Балл 78,4, учеников 1 742 000, сдали 96,1 %, бюджет 1,7 млн,"
        " дата 12.05.2025, метка [ФИО_1]."
    )
    found = [m.group() for m in find_numbers(text)]
    assert found == ["78,4", "1 742 000", "96,1 %", "1,7 млн", "12.05.2025"]
    assert parse_value("1 742 000") == 1742000
    assert parse_value("78,4") == 78.4
    assert parse_value("12.05.2025") is None


def test_replay_user_ops_over_assistant_result() -> None:
    # Ассистент переписал слайды с s0 по s2 и удалил s2;
    # пользователь тем временем правил s1 и s2.
    assistant = Deck(
        title="Новое",
        slides=[
            Slide(id=i, kind="bullets", title=[Segment(text=f"ИИ {i}")])
            for i in ("s0", "s1")
        ],
    )
    user_ops = [
        UpdateSlide(
            slide=Slide(id="s1", kind="bullets", title=[Segment(text="Ручная")])
        ).model_dump(mode="json"),
        UpdateSlide(
            slide=Slide(id="s2", kind="bullets", title=[Segment(text="Пропадёт")])
        ).model_dump(mode="json"),
        SetTitle(title="Моё название").model_dump(mode="json"),
    ]
    d, lost = replay(assistant, user_ops)
    assert [s.title[0].text for s in d.slides] == ["ИИ s0", "Ручная"]
    assert d.title == "Моё название"
    assert lost == 1


def test_plural() -> None:
    forms = ("слайд", "слайда", "слайдов")
    expected = {1: "слайд", 21: "слайд", 2: "слайда", 24: "слайда", 5: "слайдов"}
    expected |= {11: "слайдов", 12: "слайдов", 14: "слайдов", 111: "слайдов"}
    for n, word in expected.items():
        assert plural(n, *forms) == word
