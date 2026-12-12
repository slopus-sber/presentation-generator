"""Повтор неудавшейся генерации через чат."""

from pg_api.db import Message
from pg_api.routes import DEFAULT_SLIDES, _retry_settings


def test_retry_keeps_slides_and_speaker() -> None:
    first = Message(
        role="user",
        text="Итоги ЕГЭ",
        meta={"files": [], "slides": 8, "speaker": "Петров А. С., министр"},
    )
    prompt, slides, speaker = _retry_settings(first, "  Сделай для коллегии ")
    assert prompt == "Итоги ЕГЭ\n\nСделай для коллегии"
    assert slides == 8
    assert speaker == "Петров А. С., министр"


def test_retry_without_speaker_or_first_message() -> None:
    first = Message(role="user", text="", meta={"files": ["d.docx"], "slides": 6})
    assert _retry_settings(first, "Ещё раз") == ("Ещё раз", 6, "")
    assert _retry_settings(None, "Тема") == ("Тема", DEFAULT_SLIDES, "")
