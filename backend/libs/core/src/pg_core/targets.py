"""Элементы слайдов, выделенные пользователем для просьбы в чате.

Клиент присылает только идентификаторы слайда и пункта. Номер слайда и подпись
элемента строятся здесь по текущему документу, а текст элемента генератор
берёт сам и обезличивает перед отправкой в LLM.
"""

from dataclasses import dataclass

from .models import Deck, Item, Slide, Target, TargetPart

# Больше этого выделенных элементов в одной просьбе не принимаем.
MAX_TARGETS = 30

# Подписи частей слайда, которые не зависят от номера пункта.
_PART_LABELS: dict[str, str] = {"title": "заголовок", "subtitle": "подзаголовок"}


def _row_label(slide: Slide, index: int) -> str:
    """Подпись пункта: у таблицы — строка или шапка, у остальных — пункт по счёту."""
    if slide.kind != "table":
        return f"пункт {index + 1}"
    return "шапка таблицы" if index == 0 else f"строка {index}"


@dataclass(frozen=True, slots=True)
class Resolved:
    """Выделенный элемент, найденный в документе."""

    # Номер слайда так, как его видит пользователь (титульный — 1).
    number: int
    slide: Slide
    part: TargetPart
    # Индекс пункта в slide.items; None — не пункт.
    index: int | None = None

    @property
    def item(self) -> Item | None:
        """Выделенный пункт, если выделен пункт."""
        return None if self.index is None else self.slide.items[self.index]

    @property
    def target(self) -> Target:
        """Ссылка на элемент для задания генератору."""
        item = self.item
        return Target(
            slide_id=self.slide.id,
            part=self.part,
            item_id=item.id if item else None,
        )

    def what(self) -> str:
        """Что выделено на слайде: «заголовок», «пункт 2», «весь слайд»."""
        label = _PART_LABELS.get(self.part)
        if label is not None:
            return label
        if self.index is None:
            return "весь слайд"
        return _row_label(self.slide, self.index)

    def label(self) -> str:
        """Подпись для чата: «Слайд 3 · заголовок»."""
        return f"Слайд {self.number} · {self.what()}"


def resolve(deck: Deck, targets: list[Target]) -> list[Resolved]:
    """Выделенные элементы, которые есть в документе, в порядке слайдов.

    Слайд или пункт могли удалить, пока пользователь писал просьбу: такие
    элементы пропускаем. Повторы и элементы слайда, выделенного целиком,
    схлопываются.
    """
    numbers = {s.id: n for n, s in enumerate(deck.slides, 1)}
    slides = {s.id: s for s in deck.slides}
    whole = {t.slide_id for t in targets if t.part == "slide"}
    seen: set[tuple[str, str, int | None]] = set()
    out: list[Resolved] = []
    for t in targets[:MAX_TARGETS]:
        slide = slides.get(t.slide_id)
        if slide is None:
            continue
        part: TargetPart = "slide" if t.slide_id in whole else t.part
        index: int | None = None
        if part == "item":
            ids = [i.id for i in slide.items]
            if t.item_id not in ids:
                continue
            index = ids.index(t.item_id)
        key = (slide.id, part, index)
        if key in seen:
            continue
        seen.add(key)
        out.append(Resolved(numbers[slide.id], slide, part, index))
    order = {"slide": 0, "title": 1, "subtitle": 2, "item": 3}
    out.sort(key=lambda r: (r.number, order[r.part], r.index or 0))
    return out
