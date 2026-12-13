"""Генератор: обезличивание, реестр фактов, проверка ответа модели."""

import io
import re
import zipfile
from pathlib import Path

from docx import Document
from pg_api.routes import _safe_name
from pg_core.models import Deck, Fact, Item, Segment, Slide, SlideKind
from pg_core.numbers import find_numbers, parse_value, unit_key
from pg_generator import facts, ingest, pptx_base, privacy, render_pptx
from pg_generator.composer import Checker, _slides_from, deck_to_llm, manual_numbers
from pg_generator.pipeline import find_speaker
from pg_generator.pptx_base import fit_size
from pg_generator.pptx_kinds import number_format
from pg_generator.render_pptx import _visual_ok
from pptx import Presentation
from pptx.util import Cm, Emu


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
    reg, text = facts.extract([(b, privacy.anonymize(b.text, pii)) for b in blocks])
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


def test_visual_kinds_validated_and_fall_back() -> None:
    reg, _, pii = _registry()
    data = {
        "title": "Т",
        "slides": [
            {
                "id": "",
                "kind": "chart",
                "title": "Цифры",
                "subtitle": "",
                "notes": "",
                "items": [
                    {"value": "{F-1}", "text": "средний балл"},
                    {"value": "{F-2}", "text": "стобалльников"},
                ],
            },
            # в диаграмме нужно число со ссылкой на факт: одна цифра — мало,
            # слайд становится списком
            {
                "id": "",
                "kind": "chart",
                "title": "Мало",
                "subtitle": "",
                "notes": "",
                "items": [
                    {"value": "{F-1}", "text": "балл"},
                    {"value": "много", "text": "стобалльников"},
                ],
            },
            {
                "id": "",
                "kind": "process",
                "title": "Этапы",
                "subtitle": "",
                "notes": "",
                "items": [
                    {"value": "Шаг", "text": "первый"},
                    {"value": "", "text": "второй"},
                    {"value": "Шаг", "text": "третий"},
                    {"value": "Шаг", "text": "четвёртый"},
                    {"value": "Шаг", "text": "лишний"},
                ],
            },
            {
                "id": "",
                "kind": "focus",
                "title": "Главное",
                "subtitle": "",
                "notes": "",
                "items": [
                    {"value": "{F-2}", "text": "стобалльников"},
                    {"value": "", "text": "пояснение"},
                ],
            },
        ],
    }
    ch = Checker(reg, pii, "grounded")
    _, slides = _slides_from(data, ch, set())
    assert [s.kind for s in slides] == ["chart", "bullets", "process", "focus"]
    assert slides[0].items[1].value[0].fact == "F-2"
    assert len(slides[2].items) == 4  # у схемы не больше 4 этапов
    assert any("value" in e for e in ch.errors)


def test_slideshow_transitions() -> None:
    deck = Deck(
        title="Переходы",
        slides=[
            Slide(kind="title", title=[]),
            Slide(kind="bullets", title=[], transition="fade"),
            Slide(kind="bullets", title=[], transition="cover"),
            Slide(kind="bullets", title=[], transition="wipe"),
        ],
    )
    prs = Presentation(io.BytesIO(render_pptx.render(deck, render_pptx.TEMPLATE)))
    for i, (kind, duration, direction) in enumerate(
        [("fade", "420", None), ("cover", "550", "l"), ("wipe", "650", "d")], start=1
    ):
        transition = prs.slides[i].element.xpath("./p:transition")[0]
        p14 = "http://schemas.microsoft.com/office/powerpoint/2010/main"
        assert transition.get(f"{{{p14}}}dur") == duration
        effect = prs.slides[i].element.xpath(f"./p:transition/p:{kind}")[0]
        assert effect.get("dir") == direction


def test_statement_number_matches_content_slide() -> None:
    deck = Deck(
        title="Номера",
        slides=[
            Slide(kind="title", title=[]),
            Slide(kind="bullets", title=[Segment(text="Пункты")]),
            Slide(kind="statement", title=[Segment(text="Крупная фраза")]),
        ],
    )
    prs = Presentation(io.BytesIO(render_pptx.render(deck, render_pptx.TEMPLATE)))
    normal = prs.slides[1].placeholders[12]
    statement = prs.slides[2].placeholders[12]
    assert (statement.left, statement.top) == (normal.left, normal.top)


def test_render_all_kinds(tmp_path: Path) -> None:
    def segs(t: str) -> list[Segment]:
        return [Segment(text=t)] if t else []

    def item(v: str, t: str = "") -> Item:
        return Item(value=segs(v), text=segs(t))

    kinds: dict[SlideKind, list[Item]] = {
        "kpi": [item("21 430", "выпускников"), item("162", "пункта")],
        "chart": [
            item("72,6", "Русский язык"),
            item("64,8", "Математика"),
            item("58,1", "Физика"),
        ],
        "pie": [
            item("47 %", "областной бюджет"),
            item("38 %", "федеральный бюджет"),
            item("15 %", "другие источники"),
        ],
        "progress": [item("98,7 %", "получили аттестат"), item("6,3 %", "с медалью")],
        "compare": [item("187", "в 2024 году"), item("214", "в 2025 году")],
        "timeline": [
            item("Январь", "обучение"),
            item("Май", "экзамены"),
            item("Июль", "апелляции"),
        ],
        "process": [
            item("Подготовка", "обучение организаторов"),
            item("", "видеонаблюдение"),
            item("Анализ", "разбор итогов"),
        ],
        "cards": [
            item("Порог", "снизить долю"),
            item("Семинары", "провести 60"),
            item("", "без заголовка"),
        ],
        "focus": [
            item("3 200", "учителей прошли курсы"),
            item("", "45 семинаров"),
            item("", "акцент на математике"),
        ],
        "columns": [
            item("Задача", "повысить качество подготовки к экзаменам в школах"),
            item("Решение", "провести семинары для учителей математики и физики"),
            item("", "колонка без подзаголовка"),
        ],
        "table": [
            Item(value=segs("Предмет"), cells=[segs("2024"), segs("2025")]),
            Item(
                value=segs("Математика профильная"), cells=[segs("62,3"), segs("64,8")]
            ),
            Item(value=segs("Физика"), cells=[segs("56,4"), []]),
        ],
        "line": [
            item("17 090", "2023"),
            item("17 510", "2024"),
            item("19 410", "2025"),
        ],
        "checklist": [
            item("Открыли школы", "в восьми городах"),
            item("", "без заголовка"),
        ],
        "chevrons": [item("Расширить сеть", "ещё четыре города"), item("Обновить", "")],
        "blocks": [item("1 240", "педагогов"), item("", "пояснение к цифре")],
        "insights": [
            item("64,8", "2024"),
            item("68,3", "2025"),
            item("", "рост два года подряд"),
        ],
        "quote": [item("Министр образования", "Качество — рядом с домом")],
    }
    slides = [Slide(kind="title", title=segs("Титул"))]
    slides += [Slide(kind=k, title=segs(k), items=v) for k, v in kinds.items()]
    slides.append(
        Slide(
            kind="chart",
            title=segs("без чисел"),
            items=[item("много", "а"), item("мало", "б")],
        )
    )
    template = render_pptx.TEMPLATE
    out = tmp_path / "all.pptx"
    out.write_bytes(render_pptx.render(Deck(title="Т", slides=slides), template))

    prs = Presentation(str(out))
    assert len(prs.slides) == len(slides)
    w, h = prs.slide_width, prs.slide_height
    chart = prs.slides[2]
    assert any(sh.has_chart for sh in chart.shapes)  # нативная диаграмма с данными
    data = (
        next(sh for sh in chart.shapes if sh.has_chart).chart.plots[0].series[0].values
    )
    assert list(data) == [72.6, 64.8, 58.1]
    for slide in prs.slides:
        for sh in slide.shapes:
            assert sh.left >= 0, sh.name
            assert sh.top >= 0, sh.name
            assert sh.left + sh.width <= w, sh.name
            assert sh.top + sh.height <= h, sh.name
            if sh.has_text_frame:
                for p in sh.text_frame.paragraphs:
                    for r in p.runs:
                        assert r.font.size is None or Emu(r.font.size).pt >= 18, (
                            sh.name,
                            r.text,
                        )
    # брендбук: только сплошные фирменные цвета, без градиентов в фигурах и диаграммах
    with zipfile.ZipFile(out) as z:
        drawn = [
            n for n in z.namelist() if re.match(r"ppt/(slides|charts)/\w+\.xml$", n)
        ]
        assert drawn
        assert not [n for n in drawn if b"gradFill" in z.read(n)]
    # без чисел диаграмма не строится — содержимое уходит списком в плейсхолдер
    last = prs.slides[len(slides) - 1]
    assert not any(sh.has_chart for sh in last.shapes)
    assert "много — а" in last.shapes.title.text_frame.text + "".join(
        sh.text_frame.text for sh in last.placeholders if sh.has_text_frame
    )


def test_column_heading_keeps_common_size() -> None:
    width = Cm(8.8)
    heading = "Целевая аудитория"
    height = pptx_base.text_height(heading, width, 24)
    assert fit_size(heading, (width, height), 24) == 24


def test_fit_size_shrinks_long_words() -> None:
    assert fit_size("коротко", (Cm(10), Cm(3)), 24) == 24
    assert fit_size("видеонаблюдение", (Cm(4), Cm(3)), 24) < 24


def test_glued_digits_allowed_only_from_source() -> None:
    ch = Checker(
        {},
        privacy.PiiMap(),
        "grounded",
        source="Закупили 3D-принтеры, связь 5G, COVID-19",
    )
    assert ch.segments("Закуплены 3D-принтеры и COVID-19", "x") is not None
    assert ch.segments("Сети 6G", "x") is None


def test_glued_skips_words_without_digits() -> None:
    # Двойной дефис раньше давал слово без цифр, и glued_key падал
    ch = Checker({}, privacy.PiiMap(), "grounded", source="модели аа--3D")
    assert ch.segments("модели 3D", "x") is not None


def test_manual_numbers_include_deck_title() -> None:
    deck = Deck(
        title="План на 2027 год",
        slides=[Slide(kind="bullets", title=[Segment(text="5G в школах")])],
    )
    assert {"2027", "5g"} <= manual_numbers(deck)


def test_deck_to_llm_hides_names_typed_in_editor() -> None:
    pii = privacy.PiiMap()
    deck = Deck(
        title="Т",
        slides=[
            Slide(
                kind="bullets",
                title=[Segment(text="Выступил Петров П. П.")],
                notes="Позвонить +7 912 000-00-00",
            )
        ],
    )
    sent = str(deck_to_llm(deck, pii))
    assert "Петров" not in sent
    assert "+7" not in sent
    assert "[ФИО_1]" in sent


def test_find_speaker_from_report() -> None:
    assert find_speaker(
        ["Итоги\n\nДокладчик: Петрова Анна Сергеевна, заместитель министра.\n\nТекст"]
    ) == ("Петрова Анна Сергеевна, заместитель министра")
    assert find_speaker(["Доклад без строки докладчика"]) == ""


def test_chart_labels_follow_data_in_source_format() -> None:
    assert number_format(["96", "31"]) == "0"
    assert number_format(["98,7 %", "6,3 %"]) == '0.0" %"'
    assert number_format(["21 430", "162"]) == '[>=1000]#" "##0;0'
    assert number_format(["1 547 919,55 тыс.", "826 977,34 тыс."]) == (
        '[>=1000000]#" "###" "##0.00" тыс.";[>=1000]#" "##0.00" тыс.";0.00" тыс."'
    )
    assert number_format(["72,6", "64"]) == "General"  # «64» не превращается в «64,0»


def test_mixed_units_and_empty_focus_fall_back() -> None:
    def it(v: str, t: str = "") -> Item:
        return Item(value=[Segment(text=v)], text=[Segment(text=t)])

    assert not _visual_ok(
        Slide(kind="chart", title=[], items=[it("1,4 млрд", "a"), it("900 млн", "b")])
    )
    assert _visual_ok(
        Slide(kind="chart", title=[], items=[it("98,7 %", "a"), it("6 процентов", "b")])
    )
    assert not _visual_ok(
        Slide(kind="focus", title=[], items=[it("", "подпись"), it("", "пояснение")])
    )
    # генератор тоже не строит такую диаграмму, а просит модель исправить
    ch = Checker({}, privacy.PiiMap(), "topic")
    data = {
        "title": "Т",
        "slides": [
            {
                "id": "",
                "kind": "chart",
                "title": "Бюджет",
                "subtitle": "",
                "notes": "",
                "items": [
                    {"value": "1,4 млрд", "text": "a"},
                    {"value": "900 млн", "text": "b"},
                ],
            }
        ],
    }
    _, slides = _slides_from(data, ch, set())
    assert slides[0].kind == "bullets"
    assert any("единицы" in e for e in ch.errors)


def test_pii_name_orders_genders_and_contacts() -> None:
    pii = privacy.PiiMap()
    anon = privacy.anonymize(
        "Ольга Сергеевна Петрова и Ирина Ивановна."
        " Иванова Мария Петровна и Иванов Михаил Петрович. "
        "Директор И. В. Смирнов. Благодарность И. В. Смирнову."
        " Тел. 312-00-07, СНИЛС 12345678901.",
        pii,
    )
    for leaked in ("Ольга", "Ирина", "Иванов", "Смирнов", "312-00-07", "12345678901"):
        assert leaked not in anon, leaked
    # Однофамильцы разного пола — разные люди и разные метки.
    assert "Иванова Мария Петровна" in pii.by_label.values()
    assert "Иванов Михаил Петрович" in pii.by_label.values()
    restored = pii.restore(anon)
    assert "Иванова Мария Петровна и Иванов Михаил Петрович" in restored
    assert "Директор И. В. Смирнов." in restored
    assert ".." not in restored


def test_numbers_with_sign_and_word_units() -> None:
    # \u2013 — длинное тире в диапазоне лет, \u2212 — знак минуса.
    found = [
        m.group()
        for m in find_numbers("снизилось на -5 %, 1,5 тысячи, 2024\u20132025, COVID-19")
    ]
    assert found == ["-5 %", "1,5 тысячи", "2024", "2025", "19"]
    assert parse_value("\u22123,2 млн") == -3.2
    assert unit_key("1,5 тысячи") == unit_key("900 тыс.")


def test_ingest_encodings_tables_and_long_blocks(tmp_path: Path) -> None:
    txt = tmp_path / "a.txt"
    txt.write_bytes("Выпускников 78,4 %".encode("cp1251"))
    assert ingest.read_file(txt, "a.txt")[0].text == "Выпускников 78,4 %"

    doc = Document()
    doc.add_paragraph("До таблицы")
    t = doc.add_table(rows=1, cols=3)
    for c, v in zip(t.rows[0].cells, ["Число школ", "120", "120"], strict=True):
        c.text = v
    doc.add_paragraph("После таблицы")
    doc.save(str(tmp_path / "d.docx"))
    assert [b.text for b in ingest.read_file(tmp_path / "d.docx", "d.docx")] == [
        "До таблицы",
        "Число школ | 120 | 120",
        "После таблицы",
    ]

    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[6])
    tbl = s.shapes.add_table(1, 2, Cm(1), Cm(1), Cm(8), Cm(2)).table
    tbl.cell(0, 0).text, tbl.cell(0, 1).text = "Бюджет", "1,4 млрд"
    prs.save(str(tmp_path / "p.pptx"))
    assert (
        ingest.read_file(tmp_path / "p.pptx", "p.pptx")[0].text == "Бюджет | 1,4 млрд"
    )

    blocks, truncated = ingest.collect("Слово. " * 20000, [])
    assert blocks
    assert truncated
    assert all(len(b.text) <= ingest.MAX_PARAGRAPH_CHARS for b in blocks)


def test_safe_name_keeps_extension() -> None:
    assert _safe_name("а" * 200 + ".docx").endswith(".docx")
    assert _safe_name("../../etc/passwd.txt") == "passwd.txt"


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
