"""Автопроверка цифр, дат и фамилий на слайдах (извещение № 4.3/П-03).

Индекс доклада приходит от generator вместе с документом и хранится в
decks.check_index. После каждой правки (людей и ассистента) api сверяет
слайды с индексом и рассылает отчёт участникам: отметки «не подтверждено»
на слайдах и отчёт проверки строятся по нему. Сам индекс клиенту не уходит.

Проверку можно выключить (decks.check_enabled): тогда отчёт пустой и
помечен enabled=False. У презентации по теме она выключена сразу.
"""

from typing import Any

from pg_core.factcheck import CheckReport, check_deck
from pg_core.models import Deck
from pg_core.source_index import SourceIndex
from pydantic import ValidationError

from .db import DeckRow


def _index(row: DeckRow | None) -> SourceIndex | None:
    """Индекс доклада документа; None — его нет или он не читается."""
    if row is None or not row.check_index:
        return None
    try:
        return SourceIndex.model_validate(row.check_index)
    except ValidationError:
        return None


def available(row: DeckRow | None) -> bool:
    """Есть ли у документа индекс, по которому можно проверять."""
    return _index(row) is not None


def report(row: DeckRow | None, deck: Deck | None = None) -> dict[str, Any] | None:
    """Отчёт проверки текущей ревизии; None — проверять не по чему."""
    index = _index(row)
    if row is None or index is None:
        return None
    # У строки, ещё не записанной в базу, значения по умолчанию нет.
    if row.check_enabled is False:
        off = CheckReport(
            revision=row.revision, has_report=index.has_report, enabled=False
        )
        return off.model_dump(mode="json")
    current = deck or Deck.model_validate(row.document)
    return check_deck(current, index, row.revision).model_dump(mode="json")


def event(row: DeckRow | None, deck: Deck | None = None) -> dict[str, Any] | None:
    """Событие WebSocket с отчётом проверки или None."""
    data = report(row, deck)
    return None if data is None else {"t": "check", "report": data}
