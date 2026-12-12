"""Правка словами сохраняет id пунктов.

Модель присылает слайды без id пунктов. Раньше каждый пункт получал новый id:
редактор считал изменёнными все слайды и показывал правку там, где её не было,
а выделенные для ассистента пункты терялись.
"""

import asyncio
from typing import Any

from pg_core.models import Deck, Item, Segment, Slide
from pg_generator import composer
from pg_generator.privacy import PiiMap


def _seg(text: str) -> list[Segment]:
    return [Segment(text=text)]


def _items(*texts: str) -> list[Item]:
    return [Item(id=f"id-{t}", text=_seg(t)) for t in texts]


def _deck() -> Deck:
    return Deck(
        title="Итоги семинара",
        mode="topic",
        slides=[
            Slide(id="t", kind="title", title=_seg("Итоги семинара")),
            Slide(
                id="s2",
                kind="bullets",
                title=_seg("Ход семинара"),
                items=_items(
                    "Открыли семинар", "Обсудили наставничество", "Подвели итоги"
                ),
            ),
            Slide(
                id="s3",
                kind="table",
                title=_seg("Площадки"),
                items=[
                    Item(id="h", value=_seg("Город"), cells=[_seg("Школы")]),
                    Item(id="r1", value=_seg("Екатеринбург"), cells=[_seg("Пять")]),
                    Item(id="r2", value=_seg("Нижний Тагил"), cells=[_seg("Три")]),
                ],
            ),
            Slide(
                id="s4",
                kind="bullets",
                title=_seg("Планы"),
                items=_items("Провести второй семинар", "Собрать отзывы"),
            ),
            Slide(id="end", kind="closing", title=_seg("Спасибо за внимание")),
        ],
    )


class _OneItemLLM:
    """Модель меняет один пункт слайда 2, остальное возвращает как есть."""

    def __init__(self, deck: Deck) -> None:
        self.deck = deck

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int = 0,
        on_text: Any = None,
    ) -> dict[str, Any]:
        del messages, schema, name, max_tokens, on_text
        current = composer.deck_to_llm(self.deck, PiiMap())
        for raw in current["slides"]:
            if raw.get("id") == "s2":
                raw["items"][1]["text"] = "Наставничество"
        return {
            "title": current["title"],
            "missing": "",
            "slides": current["slides"],
            "reply": "Готово.",
        }


def _ids(slide: Slide) -> list[str]:
    return [i.id for i in slide.items]


def test_edit_keeps_item_ids_on_every_slide() -> None:
    deck = _deck()
    _, slides, _, _ = asyncio.run(
        composer.edit(
            _OneItemLLM(deck),
            deck,
            "Сократи второй пункт",
            composer.Source("", {}, PiiMap()),
        )
    )
    old = {s.id: s for s in deck.slides}
    for slide in slides:
        assert _ids(slide) == _ids(old[slide.id]), slide.id
    changed = [
        (s.id, i.id)
        for s in slides
        for i, was in zip(s.items, old[s.id].items, strict=True)
        if i.parts() != was.parts()
    ]
    assert changed == [("s2", "id-Обсудили наставничество")]


def _rebuilt(*texts: str) -> list[Item]:
    """Пункты, как их собирает разбор ответа модели: с новыми id."""
    return [Item(text=_seg(t)) for t in texts]


def test_changed_item_keeps_its_place_id() -> None:
    items = _rebuilt("Открыли семинар", "Наставничество", "Подвели итоги")
    composer.keep_item_ids(
        items, _items("Открыли семинар", "Обсудили наставничество", "Подвели итоги")
    )
    assert [i.id for i in items] == [
        "id-Открыли семинар",
        "id-Обсудили наставничество",
        "id-Подвели итоги",
    ]


def test_removed_item_does_not_shift_others() -> None:
    items = _rebuilt("Обсудили наставничество", "Подвели итоги")
    composer.keep_item_ids(
        items, _items("Открыли семинар", "Обсудили наставничество", "Подвели итоги")
    )
    assert [i.id for i in items] == ["id-Обсудили наставничество", "id-Подвели итоги"]


def test_reordered_items_keep_ids_and_new_item_gets_new_id() -> None:
    prev = _items("Первый", "Второй")
    items = _rebuilt("Второй", "Совсем новый", "Первый", "Ещё один")
    composer.keep_item_ids(items, prev)
    assert items[0].id == "id-Второй"
    assert items[2].id == "id-Первый"
    known = {"id-Первый", "id-Второй"}
    assert items[1].id not in known
    assert items[3].id not in known
    assert len({i.id for i in items}) == len(items)
