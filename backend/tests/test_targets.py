"""Выделение элементов слайда мышью для просьбы в чате.

Клиент присылает идентификаторы, api подписывает выделенное для чата,
генератор вставляет в просьбу к модели обезличенный текст выделенных элементов.
"""

import asyncio
from typing import Any

import pytest
from pg_core.models import CONTRACT_VERSION, Deck, EditJob, Item, Segment, Slide, Target
from pg_core.targets import MAX_TARGETS, resolve
from pg_generator import composer
from pg_generator.privacy import PiiMap
from pydantic import ValidationError


def _seg(text: str) -> list[Segment]:
    return [Segment(text=text)]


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
                items=[
                    Item(id="a", text=_seg("Открыла семинар Рощина Елена Викторовна")),
                    Item(id="b", text=_seg("Обсудили наставничество")),
                    Item(id="c", text=_seg("Подвели итоги")),
                ],
            ),
            Slide(
                id="s3",
                kind="table",
                title=_seg("Площадки"),
                items=[
                    Item(id="h", value=_seg("Город"), cells=[_seg("Школы")]),
                    Item(id="r1", value=_seg("Екатеринбург"), cells=[_seg("Пять")]),
                ],
            ),
            Slide(id="end", kind="closing", title=_seg("Спасибо за внимание")),
        ],
    )


def test_resolve_labels_in_slide_order() -> None:
    picked = resolve(
        _deck(),
        [
            Target(slide_id="s3", part="item", item_id="r1"),
            Target(slide_id="s2", part="item", item_id="b"),
            Target(slide_id="s2", part="title"),
            Target(slide_id="s3", part="item", item_id="h"),
        ],
    )
    assert [r.label() for r in picked] == [
        "Слайд 2 · заголовок",
        "Слайд 2 · пункт 2",
        "Слайд 3 · шапка таблицы",
        "Слайд 3 · строка 1",
    ]


def test_resolve_skips_deleted_and_repeated() -> None:
    picked = resolve(
        _deck(),
        [
            Target(slide_id="gone", part="title"),
            Target(slide_id="s2", part="item", item_id="gone"),
            Target(slide_id="s2", part="item"),
            Target(slide_id="s2", part="item", item_id="a"),
            Target(slide_id="s2", part="item", item_id="a"),
        ],
    )
    assert [r.label() for r in picked] == ["Слайд 2 · пункт 1"]
    assert picked[0].target == Target(slide_id="s2", part="item", item_id="a")


def test_whole_slide_absorbs_its_parts() -> None:
    picked = resolve(
        _deck(),
        [
            Target(slide_id="s2", part="item", item_id="a"),
            Target(slide_id="s2", part="title"),
            Target(slide_id="s2"),
            Target(slide_id="s3", part="title"),
        ],
    )
    assert [r.label() for r in picked] == [
        "Слайд 2 · весь слайд",
        "Слайд 3 · заголовок",
    ]


def test_target_ids_are_bounded() -> None:
    with pytest.raises(ValidationError):
        Target(slide_id="")
    with pytest.raises(ValidationError):
        Target(slide_id="x" * 65)
    with pytest.raises(ValidationError):
        Target.model_validate({"slide_id": "s2", "part": "notes"})
    many = [Target(slide_id="s2", part="item", item_id="a")] * (MAX_TARGETS + 5)
    assert len(resolve(_deck(), many)) == 1


def test_edit_job_carries_targets() -> None:
    job = EditJob(
        run_id="r",
        project_id="p",
        instruction="Сократи",
        deck=_deck(),
        revision=1,
        targets=[Target(slide_id="s2", part="title")],
    )
    assert job.contract_version == CONTRACT_VERSION
    again = EditJob.model_validate_json(job.model_dump_json())
    assert again.targets == job.targets
    # Старое задание без поля — без выделения.
    old = job.model_dump(mode="json")
    del old["targets"]
    assert EditJob.model_validate(old).targets == []


def test_prompt_lists_targets_anonymized() -> None:
    pii = PiiMap()
    text = composer.targets_prompt(
        _deck(),
        [
            Target(slide_id="s2", part="item", item_id="a"),
            Target(slide_id="s3", part="item", item_id="r1"),
            Target(slide_id="s3"),
        ],
        pii,
    )
    assert "Пользователь выделил" in text
    assert "Рощина" not in text
    assert "Елена" not in text
    assert "- слайд 2, пункт 1: «Открыла семинар [ФИО_1]»" in text
    # Слайд целиком поглощает строку таблицы этого слайда.
    assert "- слайд 3, весь слайд «Площадки»" in text
    assert "строка" not in text
    assert pii.by_label == {"[ФИО_1]": "Рощина Елена Викторовна"}


def test_prompt_empty_without_targets() -> None:
    assert not composer.targets_prompt(_deck(), [], PiiMap())
    assert not composer.targets_prompt(_deck(), [Target(slide_id="gone")], PiiMap())


def test_prompt_cuts_long_text() -> None:
    deck = _deck()
    deck.slides[1].items[1].text = _seg("слово " * 200)
    text = composer.targets_prompt(
        deck, [Target(slide_id="s2", part="item", item_id="b")], PiiMap()
    )
    line = text.splitlines()[1]
    assert line.endswith("…»")
    assert len(line) < composer.TARGET_TEXT_CHARS + 40


class _EchoLLM:
    """Модель, которая запоминает запрос и возвращает слайды без изменений."""

    def __init__(self, deck: Deck) -> None:
        self.deck = deck
        self.sent: list[str] = []

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int = 0,
        on_text: Any = None,
    ) -> dict[str, Any]:
        del schema, name, max_tokens, on_text
        self.sent.append("\n".join(m["content"] for m in messages))
        current = composer.deck_to_llm(self.deck, PiiMap())
        return {
            "title": current["title"],
            "missing": "",
            "slides": current["slides"],
            "reply": "Готово.",
        }


def _edit(focus: composer.Focus) -> str:
    deck = _deck()
    llm = _EchoLLM(deck)
    asyncio.run(
        composer.edit(
            llm,
            deck,
            "Сократи это",
            composer.Source("", {}, PiiMap()),
            focus,
        )
    )
    [sent] = llm.sent
    return sent


def test_edit_sends_targets_instead_of_open_slide() -> None:
    sent = _edit(composer.Focus(3, [Target(slide_id="s2", part="item", item_id="c")]))
    assert "- слайд 2, пункт 3: «Подвели итоги»" in sent
    assert "смотрит на слайд" not in sent
    assert "Рощина" not in sent
    assert sent.index("Пользователь выделил") < sent.index("Просьба пользователя")


def test_edit_without_targets_points_at_open_slide() -> None:
    sent = _edit(composer.Focus(3, [Target(slide_id="gone")]))
    assert "Пользователь сейчас смотрит на слайд 3" in sent
    assert "выделил" not in sent
