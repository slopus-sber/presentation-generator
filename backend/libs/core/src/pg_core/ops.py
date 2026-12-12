"""Применение операций к документу.

Тот же набор операций реализован на фронтенде (src/editor/ops.ts).
"""

from .models import (
    Deck,
    DeleteSlide,
    InsertSlide,
    MoveSlide,
    Op,
    ReplaceSlides,
    SetTitle,
    UpdateSlide,
)


class OpError(ValueError):
    """Операцию нельзя применить к документу."""


def _index(deck: Deck, slide_id: str) -> int:
    for i, s in enumerate(deck.slides):
        if s.id == slide_id:
            return i
    msg = f"Слайд {slide_id} не найден"
    raise OpError(msg)


def apply_op(deck: Deck, op: Op) -> Deck:
    """Возвращает новый документ; исходный не меняется."""
    d = deck.model_copy(deep=True)
    match op:
        case UpdateSlide(slide=slide):
            d.slides[_index(d, slide.id)] = slide
        case InsertSlide(index=index, slide=slide):
            if any(s.id == slide.id for s in d.slides):
                msg = f"Слайд {slide.id} уже есть"
                raise OpError(msg)
            d.slides.insert(max(0, min(index, len(d.slides))), slide)
        case DeleteSlide(id=slide_id):
            if len(d.slides) <= 1:
                msg = "Нельзя удалить последний слайд"
                raise OpError(msg)
            d.slides.pop(_index(d, slide_id))
        case MoveSlide(id=slide_id, index=index):
            s = d.slides.pop(_index(d, slide_id))
            d.slides.insert(max(0, min(index, len(d.slides))), s)
        case SetTitle(title=title):
            d.title = title.strip()[:200] or d.title
        case ReplaceSlides(slides=slides, facts=facts):
            if not slides:
                msg = "Пустой список слайдов"
                raise OpError(msg)
            d.slides = slides
            d.facts = {**d.facts, **facts}
    return d
