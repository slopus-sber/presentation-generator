"""Генератор: обезличивание, реестр фактов, проверка ответа модели."""

from pg_core.models import Deck, Item, Segment, Slide
from pg_generator import facts, ingest, privacy
from pg_generator.composer import Checker, _slides_from, deck_to_llm, manual_numbers
from pg_generator.pipeline import _merge_fixed, find_speaker


def test_anonymize_and_restore():
    pii = privacy.PiiMap()
    text = "Министр Иванова Мария Петровна и М. П. Иванова, тел. +7 912 000-00-00, mail@example.ru"
    anon = privacy.anonymize(text, pii)
    assert "Иванова" not in anon and "+7" not in anon and "@" not in anon
    assert anon.count("[ФИО_1]") == 2  # одно лицо — одна метка
    # метка восстанавливается в форму первого упоминания
    assert pii.restore(anon) == "Министр Иванова Мария Петровна и Иванова Мария Петровна, тел. +7 912 000-00-00, mail@example.ru"


def test_pii_map_roundtrip():
    pii = privacy.PiiMap()
    privacy.anonymize("Петров И. И.", pii)
    again = privacy.PiiMap.from_dict(pii.to_dict())
    assert again.hide_known("Доклад: Петров И. И.") == "Доклад: [ФИО_1]"


def _registry():
    pii = privacy.PiiMap()
    blocks = [ingest.Block("Доклад.docx", 1, "Средний балл составил 72,6, а стобалльников 214.")]
    reg, text = facts.extract([(b, privacy.anonymize(b.text, pii)) for b in blocks], pii)
    return reg, text, pii


def test_facts_marked_for_llm():
    reg, text, _ = _registry()
    assert "72,6⟦F-1⟧" in text and "214⟦F-2⟧" in text
    assert reg["F-1"].ref.block == 1 and reg["F-1"].context.startswith("Средний балл")


def test_grounded_checker_rejects_invented_numbers():
    reg, _, pii = _registry()
    ch = Checker(reg, pii, "grounded")
    ok = ch.segments("Балл {F-1}", "t")
    assert ok and ok[1].fact == "F-1" and ok[1].text == "72,6"
    assert ch.segments("Балл 80", "t") is None  # числа нет в источнике
    fixed = Checker(reg, pii, "grounded").segments("Стобалльников 214", "t")
    assert fixed and fixed[1].fact == "F-2"  # число из источника превращается в ссылку


def test_topic_mode_allows_numbers():
    ch = Checker({}, privacy.PiiMap(), "topic")
    segs = ch.segments("Империя Цинь объединила Китай в 221 году до н. э.", "t")
    assert segs and not ch.errors


def test_slides_keep_ids_and_kpi_rules():
    reg, _, pii = _registry()
    data = {
        "title": "Итоги",
        "slides": [
            {"id": "keep", "kind": "kpi", "title": "Цифры", "subtitle": "", "notes": "", "items": [
                {"value": "{F-1}", "text": "средний балл"}, {"value": "{F-2}", "text": "стобалльников"}]},
            {"id": "", "kind": "bullets", "title": "Пункты", "subtitle": "", "notes": "", "items": [{"value": "{F-2}", "text": "стобалльных работ"}]},
        ],
    }
    title, slides = _slides_from(data, Checker(reg, pii, "grounded"), {"keep"})
    assert title == "Итоги" and slides[0].id == "keep" and slides[0].kind == "kpi"
    assert slides[1].items[0].text[0].fact == "F-2"  # число из value пункта не теряется


def test_deck_to_llm_numbers_slides_as_user_sees():
    deck = Deck(title="Т", slides=[
        Slide(kind="title", title=[Segment(text="Т")]),
        Slide(id="a", kind="bullets", title=[Segment(text="Первый")]),
        Slide(kind="closing", title=[Segment(text="Спасибо")]),
    ])
    out = deck_to_llm(deck, privacy.PiiMap())
    assert [s["number"] for s in out["slides"]] == [2]


def test_visual_kinds_validated_and_fall_back():
    reg, _, pii = _registry()
    data = {
        "title": "Т",
        "slides": [
            {"id": "", "kind": "chart", "title": "Цифры", "subtitle": "", "notes": "", "items": [
                {"value": "{F-1}", "text": "средний балл"}, {"value": "{F-2}", "text": "стобалльников"}]},
            # в диаграмме нужно число со ссылкой на факт: одна цифра — мало, слайд становится списком
            {"id": "", "kind": "chart", "title": "Мало", "subtitle": "", "notes": "", "items": [
                {"value": "{F-1}", "text": "балл"}, {"value": "много", "text": "стобалльников"}]},
            {"id": "", "kind": "process", "title": "Этапы", "subtitle": "", "notes": "", "items": [
                {"value": "Шаг", "text": "первый"}, {"value": "", "text": "второй"}, {"value": "Шаг", "text": "третий"},
                {"value": "Шаг", "text": "четвёртый"}, {"value": "Шаг", "text": "лишний"}]},
            {"id": "", "kind": "focus", "title": "Главное", "subtitle": "", "notes": "", "items": [
                {"value": "{F-2}", "text": "стобалльников"}, {"value": "", "text": "пояснение"}]},
        ],
    }
    ch = Checker(reg, pii, "grounded")
    _, slides = _slides_from(data, ch, set())
    assert [s.kind for s in slides] == ["chart", "bullets", "process", "focus"]
    assert slides[0].items[1].value[0].fact == "F-2"
    assert len(slides[2].items) == 4  # у схемы не больше 4 этапов
    assert any("value" in e for e in ch.errors)


def test_render_all_kinds(tmp_path):
    from pathlib import Path

    from pg_core.models import Item
    from pg_generator import render_pptx
    from pptx import Presentation
    from pptx.util import Emu

    def segs(t):
        return [Segment(text=t)] if t else []

    def item(v, t=""):
        return Item(value=segs(v), text=segs(t))

    kinds = {
        "kpi": [item("21 430", "выпускников"), item("162", "пункта")],
        "chart": [item("72,6", "Русский язык"), item("64,8", "Математика"), item("58,1", "Физика")],
        "progress": [item("98,7 %", "получили аттестат"), item("6,3 %", "с медалью")],
        "compare": [item("187", "в 2024 году"), item("214", "в 2025 году")],
        "timeline": [item("Январь", "обучение"), item("Май", "экзамены"), item("Июль", "апелляции")],
        "process": [item("Подготовка", "обучение организаторов"), item("", "видеонаблюдение"), item("Анализ", "разбор итогов")],
        "cards": [item("Порог", "снизить долю"), item("Семинары", "провести 60"), item("", "без заголовка")],
        "focus": [item("3 200", "учителей прошли курсы"), item("", "45 семинаров"), item("", "акцент на математике")],
    }
    slides = [Slide(kind="title", title=segs("Титул"))]
    slides += [Slide(kind=k, title=segs(k), items=v) for k, v in kinds.items()]
    slides.append(Slide(kind="chart", title=segs("без чисел"), items=[item("много", "а"), item("мало", "б")]))
    template = Path(__file__).parents[2] / "МинОбр_кейс" / "Шаблон презентации (стандарт).pptx"
    out = tmp_path / "all.pptx"
    out.write_bytes(render_pptx.render(Deck(title="Т", slides=slides), template))

    prs = Presentation(str(out))
    assert len(prs.slides) == len(slides)
    w, h = prs.slide_width, prs.slide_height
    chart = prs.slides[2]
    assert any(sh.has_chart for sh in chart.shapes)  # нативная диаграмма с данными
    data = next(sh for sh in chart.shapes if sh.has_chart).chart.plots[0].series[0].values
    assert list(data) == [72.6, 64.8, 58.1]
    for slide in prs.slides:
        for sh in slide.shapes:
            assert sh.left >= 0 and sh.top >= 0 and sh.left + sh.width <= w and sh.top + sh.height <= h, sh.name
            if sh.has_text_frame:
                for p in sh.text_frame.paragraphs:
                    for r in p.runs:
                        assert r.font.size is None or Emu(r.font.size).pt >= 14, (sh.name, r.text)
    # без чисел диаграмма не строится — содержимое уходит списком в плейсхолдер
    last = prs.slides[len(slides) - 1]
    assert not any(sh.has_chart for sh in last.shapes) and "много — а" in last.shapes.title.text_frame.text + "".join(
        sh.text_frame.text for sh in last.placeholders if sh.has_text_frame
    )


def test_fit_size_shrinks_long_words():
    from pg_generator.render_pptx import fit_size
    from pptx.util import Cm

    assert fit_size("коротко", Cm(10), Cm(3), 24) == 24
    assert fit_size("видеонаблюдение", Cm(4), Cm(3), 24) < 24


def test_glued_digits_allowed_only_from_source():
    ch = Checker({}, privacy.PiiMap(), "grounded", source="Закупили 3D-принтеры, связь 5G, COVID-19")
    assert ch.segments("Закуплены 3D-принтеры и COVID-19", "x") is not None
    assert ch.segments("Сети 6G", "x") is None


def test_manual_numbers_include_deck_title():
    deck = Deck(title="План на 2027 год", slides=[Slide(kind="bullets", title=[Segment(text="5G в школах")])])
    assert {"2027", "5g"} <= manual_numbers(deck)


def test_deck_to_llm_hides_names_typed_in_editor():
    pii = privacy.PiiMap()
    deck = Deck(title="Т", slides=[Slide(kind="bullets", title=[Segment(text="Выступил Петров П. П.")], notes="Позвонить +7 912 000-00-00")])
    sent = str(deck_to_llm(deck, pii))
    assert "Петров" not in sent and "+7" not in sent and "[ФИО_1]" in sent


def test_merge_fixed_keeps_service_slides_in_place():
    def sl(i, kind="bullets"):
        return Slide(id=i, kind=kind, title=[Segment(text=i)])

    old = [sl("t", "title"), sl("a"), sl("mid", "closing"), sl("b"), sl("c"), sl("end", "closing")]
    new = [sl("a"), sl("x"), sl("c"), sl("y")]  # b удалён, x и y добавлены
    assert [s.id for s in _merge_fixed(old, new)] == ["t", "a", "mid", "x", "c", "y", "end"]
    # служебный слайд после удалённого содержательного остаётся перед финальным
    old2 = [sl("t", "title"), sl("a"), sl("mid", "title"), sl("b"), sl("end", "closing")]
    assert [s.id for s in _merge_fixed(old2, [sl("b")])] == ["t", "b", "mid", "end"]


def test_find_speaker_from_report():
    assert find_speaker(["Итоги\n\nДокладчик: Петрова Анна Сергеевна, заместитель министра.\n\nТекст"]) == (
        "Петрова Анна Сергеевна, заместитель министра"
    )
    assert find_speaker(["Доклад без строки докладчика"]) == ""


def test_chart_labels_follow_data_in_source_format():
    from pg_generator.render_pptx import number_format

    assert number_format(["96", "31"]) == "0"
    assert number_format(["98,7 %", "6,3 %"]) == '0.0" %"'
    assert number_format(["21 430", "162"]) == '[>=1000]#" "##0;0'
    assert number_format(["72,6", "64"]) == "General"  # «64» не превращается в «64,0»


def test_mixed_units_and_empty_focus_fall_back():
    from pg_generator.render_pptx import _visual_ok

    def it(v, t=""):
        return Item(value=[Segment(text=v)], text=[Segment(text=t)])

    assert not _visual_ok(Slide(kind="chart", title=[], items=[it("1,4 млрд", "a"), it("900 млн", "b")]))
    assert _visual_ok(Slide(kind="chart", title=[], items=[it("98,7 %", "a"), it("6 процентов", "b")]))
    assert not _visual_ok(Slide(kind="focus", title=[], items=[it("", "подпись"), it("", "пояснение")]))
    # генератор тоже не строит такую диаграмму, а просит модель исправить
    ch = Checker({}, privacy.PiiMap(), "topic")
    data = {"title": "Т", "slides": [{"id": "", "kind": "chart", "title": "Бюджет", "subtitle": "", "notes": "",
                                       "items": [{"value": "1,4 млрд", "text": "a"}, {"value": "900 млн", "text": "b"}]}]}
    _, slides = _slides_from(data, ch, set())
    assert slides[0].kind == "bullets" and any("единицы" in e for e in ch.errors)
