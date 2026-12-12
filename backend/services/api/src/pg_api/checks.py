"""Автопроверка цифр, дат и фамилий на слайдах (извещение № 4.3/П-03).

Индекс доклада приходит от generator вместе с документом и хранится в
decks.check_index. После каждой правки (людей и ассистента) api сверяет
слайды с индексом и рассылает отчёт участникам: отметки «не подтверждено»
на слайдах и отчёт проверки строятся по нему. Сам индекс клиенту не уходит.
"""

from typing import Any

from pg_core.factcheck import check_deck
from pg_core.models import Deck
from pg_core.source_index import SourceIndex
from pydantic import ValidationError

from .db import DeckRow


def report(row: DeckRow | None, deck: Deck | None = None) -> dict[str, Any] | None:
    """Отчёт проверки текущей ревизии; None — проверять не по чему."""
    if row is None or not row.check_index:
        return None
    try:
        index = SourceIndex.model_validate(row.check_index)
    except ValidationError:
        return None
    current = deck or Deck.model_validate(row.document)
    return check_deck(current, index, row.revision).model_dump(mode="json")


def event(row: DeckRow | None, deck: Deck | None = None) -> dict[str, Any] | None:
    """Событие WebSocket с отчётом проверки или None."""
    data = report(row, deck)
    return None if data is None else {"t": "check", "report": data}
