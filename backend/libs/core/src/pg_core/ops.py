"""Применение операций к документу.

Тот же набор операций реализован на фронтенде (frontend/src/lib/ops.ts).
"""

from typing import Any

from pydantic import ValidationError

from .models import (
    Deck,
    DeleteSlide,
    Fact,
    InsertSlide,
    MoveSlide,
    Op,
    OpEnvelope,
    ReplaceSlides,
    Segment,
    SetTitle,
    Slide,
    UpdateSlide,
)

MAX_TITLE = 200


class OpError(ValueError):
    """Операцию нельзя применить к документу."""


def _index(deck: Deck, slide_id: str) -> int:
    """Позиция слайда в документе; OpError, если слайда нет."""
    for i, s in enumerate(deck.slides):
        if s.id == slide_id:
            return i
    msg = f"Слайд {slide_id} не найден"
    raise OpError(msg)


def _clean(segs: list[Segment], facts: dict[str, Fact]) -> list[Segment]:
    """Снимает ссылку на факт с кусков, чей текст с фактом уже не совпадает."""
    return [
        s
        if s.fact is None or (s.fact in facts and facts[s.fact].raw == s.text)
        else s.model_copy(update={"fact": None})
        for s in segs
    ]


def sanitize_facts(slide: Slide, facts: dict[str, Fact]) -> Slide:
    """Ссылка на факт остаётся, только если факт есть и текст совпадает с ним.

    Иначе цифра выглядела бы подтверждённой источником, не будучи такой.
    """
    return slide.model_copy(
        update={
            "title": _clean(slide.title, facts),
            "subtitle": _clean(slide.subtitle, facts),
            "items": [
                i.model_copy(
                    update={
                        "text": _clean(i.text, facts),
                        "value": _clean(i.value, facts),
                        "cells": [_clean(c, facts) for c in i.cells],
                    }
                )
                for i in slide.items
            ],
        }
    )


def apply_op(deck: Deck, op: Op, *, trusted: bool = True) -> Deck:
    """Возвращает новый документ; исходный не меняется.

    trusted=False — правка пользователя: новые факты из неё не принимаются.
    """
    d = deck.model_copy(deep=True)
    match op:
        case UpdateSlide(slide=slide):
            d.slides[_index(d, slide.id)] = sanitize_facts(slide, d.facts)
        case InsertSlide(index=index, slide=slide):
            if any(s.id == slide.id for s in d.slides):
                msg = f"Слайд {slide.id} уже есть"
                raise OpError(msg)
            d.slides.insert(
                max(0, min(index, len(d.slides))), sanitize_facts(slide, d.facts)
            )
        case DeleteSlide(id=slide_id):
            if len(d.slides) <= 1:
                msg = "Нельзя удалить последний слайд"
                raise OpError(msg)
            d.slides.pop(_index(d, slide_id))
        case MoveSlide(id=slide_id, index=index):
            s = d.slides.pop(_index(d, slide_id))
            d.slides.insert(max(0, min(index, len(d.slides))), s)
        case SetTitle(title=title):
            d.title = title.strip()[:MAX_TITLE] or d.title
        case ReplaceSlides():
            _replace(d, op, trusted=trusted)
    return d


def replay(deck: Deck, ops: list[dict[str, Any]]) -> tuple[Deck, int]:
    """Накладывает записанные правки пользователя на другой документ.

    Returns:
        Документ и число операций, которые не удалось применить.
    """
    lost = 0
    for raw in ops:
        try:
            deck = apply_op(
                deck, OpEnvelope.model_validate({"op": raw}).op, trusted=False
            )
        except (OpError, ValidationError):
            lost += 1
    return deck, lost


def _replace(d: Deck, op: ReplaceSlides, *, trusted: bool) -> None:
    """Заменяет все слайды; факты берёт только из доверенной правки."""
    if not op.slides:
        msg = "Пустой список слайдов"
        raise OpError(msg)
    # Реестр фактов только пополняется: прежние записи не переписываются.
    if trusted:
        d.facts = {**op.facts, **d.facts}
    d.slides = [sanitize_facts(s, d.facts) for s in op.slides]
