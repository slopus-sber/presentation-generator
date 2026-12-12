"""Живые курсоры: событие о том, где участник на слайде."""

from pg_api.ws import cursor_event

PRESENCE = {"conn": "c1", "principal": "p1", "name": "Анна", "role": "editor"}


def test_cursor_keeps_valid_values() -> None:
    e = cursor_event(
        PRESENCE, {"slide": "s1", "x": 0.5, "y": 1, "field": 3, "sel": [2, 7]}
    )
    assert e == {
        "t": "cursor",
        "conn": "c1",
        "principal": "p1",
        "name": "Анна",
        "slide": "s1",
        "x": 0.5,
        "y": 1.0,
        "field": 3,
        "sel": [2, 7],
    }


def test_cursor_drops_bad_values() -> None:
    e = cursor_event(
        PRESENCE,
        {
            "slide": "x" * 100,
            "x": 2,
            "y": True,
            "field": -1,
            "sel": [1, 2],
            "name": "Чужое",
        },
    )
    assert e["name"] == "Анна"
    assert e["slide"] is None
    assert e["x"] is None
    assert e["y"] is None
    assert e["field"] is None
    assert e["sel"] is None


def test_selection_needs_field_and_two_offsets() -> None:
    assert cursor_event(PRESENCE, {"field": 0, "sel": [1]})["sel"] is None
    assert cursor_event(PRESENCE, {"field": 0, "sel": [1, "a"]})["sel"] is None
    assert cursor_event(PRESENCE, {"field": 0, "sel": None})["sel"] is None
