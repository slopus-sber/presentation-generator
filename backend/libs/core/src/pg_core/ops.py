"""Применение операций к документу. Тот же набор операций реализован на фронтенде (src/editor/ops.ts)."""

from typing import Any

from pydantic import ValidationError

from .models import Deck, DeleteSlide, InsertSlide, MoveSlide, Op, OpEnvelope, ReplaceSlides, SetTitle, UpdateSlide


class OpError(ValueError):
    pass


def _index(deck: Deck, slide_id: str) -> int:
    for i, s in enumerate(deck.slides):
        if s.id == slide_id:
            return i
    raise OpError(f"Слайд {slide_id} не найден")


def apply_op(deck: Deck, op: Op) -> Deck:
    """Возвращает новый документ; исходный не меняется."""
    d = deck.model_copy(deep=True)
    match op:
        case UpdateSlide(slide=slide):
            d.slides[_index(d, slide.id)] = slide
        case InsertSlide(index=index, slide=slide):
            if any(s.id == slide.id for s in d.slides):
                raise OpError(f"Слайд {slide.id} уже есть")
            d.slides.insert(max(0, min(index, len(d.slides))), slide)
        case DeleteSlide(id=slide_id):
            if len(d.slides) <= 1:
                raise OpError("Нельзя удалить последний слайд")
            d.slides.pop(_index(d, slide_id))
        case MoveSlide(id=slide_id, index=index):
            s = d.slides.pop(_index(d, slide_id))
            d.slides.insert(max(0, min(index, len(d.slides))), s)
        case SetTitle(title=title):
            d.title = title.strip()[:200] or d.title
        case ReplaceSlides(slides=slides, facts=facts):
            if not slides:
                raise OpError("Пустой список слайдов")
            d.slides = slides
            d.facts = {**d.facts, **facts}
    return d


def replay(deck: Deck, ops: list[dict[str, Any]]) -> tuple[Deck, int]:
    """Накладывает записанные операции на другой документ; неприменимые пропускает и считает."""
    lost = 0
    for raw in ops:
        try:
            deck = apply_op(deck, OpEnvelope(op=raw).op)
        except (OpError, ValidationError):
            lost += 1
    return deck, lost
