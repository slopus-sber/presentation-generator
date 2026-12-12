"""Генератор: обезличивание, реестр фактов, проверка ответа модели."""

from pg_core.models import Deck, Fact, Segment, Slide
from pg_generator import facts, ingest, privacy
from pg_generator.composer import Checker, _slides_from, deck_to_llm


def test_anonymize_and_restore() -> None:
    pii = privacy.PiiMap()
    text = (
        "Министр Иванова Мария Петровна и М. П. Иванова,"
        " тел. +7 912 000-00-00, mail@example.ru"
    )
    anon = privacy.anonymize(text, pii)
    assert "Иванова" not in anon
    assert "+7" not in anon
    assert "@" not in anon
    # Одно лицо — одна метка.
    assert anon.count("[ФИО_1]") == 2
    # метка восстанавливается в форму первого упоминания
    assert pii.restore(anon) == (
        "Министр Иванова Мария Петровна и Иванова Мария Петровна,"
        " тел. +7 912 000-00-00, mail@example.ru"
    )


def test_pii_map_roundtrip() -> None:
    pii = privacy.PiiMap()
    privacy.anonymize("Петров И. И.", pii)
    again = privacy.PiiMap.from_dict(pii.to_dict())
    assert again.hide_known("Доклад: Петров И. И.") == "Доклад: [ФИО_1]"


def _registry() -> tuple[dict[str, Fact], str, privacy.PiiMap]:
    pii = privacy.PiiMap()
    blocks = [
        ingest.Block(
            "Доклад.docx", 1, "Средний балл составил 72,6, а стобалльников 214."
        )
    ]
    reg, text = facts.extract(
        [(b, privacy.anonymize(b.text, pii)) for b in blocks], pii
    )
    return reg, text, pii


def test_facts_marked_for_llm() -> None:
    reg, text, _ = _registry()
    assert "72,6⟦F-1⟧" in text
    assert "214⟦F-2⟧" in text
    assert reg["F-1"].ref.block == 1
    assert reg["F-1"].context.startswith("Средний балл")


def test_grounded_checker_rejects_invented_numbers() -> None:
    reg, _, pii = _registry()
    ch = Checker(reg, pii, "grounded")
    ok = ch.segments("Балл {F-1}", "t")
    assert ok
    assert ok[1].fact == "F-1"
    assert ok[1].text == "72,6"
    # Числа нет в источнике.
    assert ch.segments("Балл 80", "t") is None
    fixed = Checker(reg, pii, "grounded").segments("Стобалльников 214", "t")
    assert fixed
    assert fixed[1].fact == "F-2"


def test_topic_mode_allows_numbers() -> None:
    ch = Checker({}, privacy.PiiMap(), "topic")
    segs = ch.segments("Империя Цинь объединила Китай в 221 году до н. э.", "t")
    assert segs
    assert not ch.errors


def test_slides_keep_ids_and_kpi_rules() -> None:
    reg, _, pii = _registry()
    data = {
        "title": "Итоги",
        "slides": [
            {
                "id": "keep",
                "kind": "kpi",
                "title": "Цифры",
                "subtitle": "",
                "notes": "",
                "items": [
                    {"value": "{F-1}", "text": "средний балл"},
                    {"value": "{F-2}", "text": "стобалльников"},
                ],
            },
            {
                "id": "",
                "kind": "bullets",
                "title": "Пункты",
                "subtitle": "",
                "notes": "",
                "items": [{"value": "{F-2}", "text": "стобалльных работ"}],
            },
        ],
    }
    title, slides = _slides_from(data, Checker(reg, pii, "grounded"), {"keep"})
    assert title == "Итоги"
    assert slides[0].id == "keep"
    assert slides[0].kind == "kpi"
    # Число из value пункта не теряется.
    assert slides[1].items[0].text[0].fact == "F-2"


def test_deck_to_llm_numbers_slides_as_user_sees() -> None:
    deck = Deck(
        title="Т",
        slides=[
            Slide(kind="title", title=[Segment(text="Т")]),
            Slide(id="a", kind="bullets", title=[Segment(text="Первый")]),
            Slide(kind="closing", title=[Segment(text="Спасибо")]),
        ],
    )
    out = deck_to_llm(deck, privacy.PiiMap())
    assert [s["number"] for s in out["slides"]] == [2]


def test_llm_strings_instead_of_objects_do_not_crash() -> None:
    # GigaChat иногда присылает пункты строками и слайды текстом вопреки схеме.
    data = {
        "title": "Итоги",
        "slides": [
            {
                "id": "",
                "kind": "bullets",
                "title": "Пункты",
                "subtitle": "",
                "items": ["Первый пункт", {"value": "", "text": "Второй"}],
                "notes": "",
            },
            "просто текст",
        ],
    }
    ch = Checker({}, privacy.PiiMap(), "topic")
    title, slides = _slides_from(data, ch, set())
    assert title == "Итоги"
    assert len(slides) == 1
    assert ["".join(s.text for s in i.text) for i in slides[0].items] == [
        "Первый пункт",
        "Второй",
    ]
    assert ch.errors == ["слайд 2: ожидался объект слайда, а не текст"]
