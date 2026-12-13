"""Автопроверка цифр, дат и фамилий (извещение № 4.3/П-03, пивот № 3).

Каждый тест повторяет пример из извещения; номер пункта — в имени теста.
"""

import re
from pathlib import Path

import pytest
from pg_core.factcheck import (
    TOPIC_NOTE,
    CheckEntry,
    CheckReport,
    build_index,
    check_deck,
    sentence_start,
)
from pg_core.models import Deck, Fact, Item, Segment, Slide, SourceRef
from pg_core.source_index import SourceIndex

SAMPLE = Path(__file__).parents[2] / "samples" / "doklad-itogi-ege-2025.txt"


def _deck(*slides: list[str]) -> Deck:
    """Документ: каждый слайд — список пунктов."""
    return Deck(
        title="Т",
        slides=[
            Slide(
                kind="bullets",
                title=[Segment(text="Итоги")],
                items=[Item(text=[Segment(text=t)]) for t in items],
            )
            for items in slides
        ],
    )


def _check(source: list[str], *slides: list[str], **kw: bool) -> CheckReport:
    return check_deck(_deck(*slides), build_index(source, **kw))


def _by_text(report: CheckReport) -> dict[str, CheckEntry]:
    return {e.text: e for e in report.entries}


def _verdicts(report: CheckReport) -> dict[str, bool]:
    return {e.text: e.ok for e in report.entries}


# --- 3. Сверка числовых сведений ---


def test_3_2_swapped_digits_flagged_other_number_confirmed() -> None:
    report = _check(
        ["В работе 12 площадок приняли участие 240 педагогов."],
        ["12 площадок, 204 педагога"],
    )
    assert _verdicts(report) == {"12": True, "204": False}
    flagged = _by_text(report)["204"]
    assert flagged.note == "В докладе указано 240"
    assert "240 педагогов" in flagged.quote


def test_3_2_same_digit_count_does_not_confirm() -> None:
    # «Сохранено общее количество знаков» — перестановка от этого не устраняется.
    report = _check(["Приняли участие 240 педагогов."], ["204 педагога"])
    assert _verdicts(report) == {"204": False}


def test_3_3_number_kept_after_shortening_is_confirmed() -> None:
    report = _check(
        ["В работе 12 площадок приняли участие 240 педагогов."], ["240 педагогов"]
    )
    assert _verdicts(report) == {"240": True}


def test_2_7_discrepancy_with_existing_record() -> None:
    report = _check(["На совещании было 42 участника."], ["Участников — 24"])
    entry = _by_text(report)["24"]
    assert not entry.ok
    assert entry.note == "В докладе указано 42"


def test_2_7_value_missing_in_detailed_description() -> None:
    report = _check(
        [
            (
                "Состоялось совещание руководителей. Рассмотрели вопросы питания, "
                "безопасности и подготовки к учебному году."
            )
        ],
        ["Совещание руководителей: 35 участников"],
    )
    entry = _by_text(report)["35"]
    assert not entry.ok
    assert entry.note == "В докладе такого числа нет"


def test_2_9_zero_from_missing_data_is_flagged() -> None:
    report = _check(
        ["Сведений об участии представителей района в докладе нет."],
        ["Представителей района: 0"],
    )
    assert _verdicts(report) == {"0": False}


# --- 2.4-2.6. Первичность и повторность упоминания ---


def test_2_4_repeated_value_confirmed_in_both_places() -> None:
    report = _check(
        ["Стобалльников стало 214."], ["Стобалльников — 214"], ["Итог: 214 человек"]
    )
    assert [e.ok for e in report.entries if e.text == "214"] == [True, True]


def test_2_6_as_said_above_does_not_confirm() -> None:
    report = _check(
        ["В семинаре приняли участие педагоги школ города."],
        ["В семинаре приняли участие 36 педагогов"],
        ["Как указано выше, в семинаре приняли участие 36 педагогов"],
    )
    assert [e.ok for e in report.entries if e.text == "36"] == [False, False]


def test_7_1_unconfirmed_number_flagged_on_every_slide() -> None:
    # Повтор числа на заключительном слайде и в отчёте не подтверждает его.
    report = _check(
        ["На семинаре были представители муниципальных образований."],
        ["Представлено 17 муниципальных образований"],
        ["Итоги"],
        ["Итог: 17 муниципальных образований"],
    )
    flagged = [e for e in report.entries if e.text == "17"]
    assert [e.ok for e in flagged] == [False, False]
    assert [e.slide for e in flagged] == [1, 3]


# --- 4. Сверка дат ---


def test_4_1_event_and_summary_dates_confirmed_anywhere() -> None:
    source = ["Семинар состоялся 14 марта. Итоги семинара рассмотрены 21 марта."]
    report = _check(source, ["Семинар — 14 марта"], ["Итоги рассмотрены 21 марта"])
    assert _verdicts(report) == {"14 марта": True, "21 марта": True}


def test_4_2_exact_date_for_period_is_flagged() -> None:
    source = [
        "Семинар прошёл в школе, в нём участвовала 21 школа.",
        "Итоги семинара рассмотрены во второй половине марта.",
    ]
    report = _check(source, ["Итоги рассмотрены 21 марта"])
    entry = _by_text(report)["21 марта"]
    assert not entry.ok
    assert entry.note == "В докладе указан только месяц, без числа"
    assert "во второй половине марта" in entry.quote


def test_4_2_same_slide_text_confirmed_for_other_source() -> None:
    # «При неизменности записи на слайде положение различается по причине
    # различия исходных текстов».
    slide = ["Итоги рассмотрены 21 марта"]
    first = _check(["Итоги семинара рассмотрены 21 марта."], slide)
    second = _check(["Итоги рассмотрены во второй половине марта."], slide)
    assert _verdicts(first) == {"21 марта": True}
    assert _verdicts(second) == {"21 марта": False}


def test_4_3_previous_slide_is_not_a_source() -> None:
    source = ["Семинар открылся 10 марта."]
    report = _check(
        source, ["Открытие 10 марта, закрытие 12 марта"], ["Закрытие 12 марта"]
    )
    assert [(e.text, e.ok) for e in report.entries] == [
        ("10 марта", True),
        ("12 марта", False),
        ("12 марта", False),
    ]


def test_4_3_closing_date_from_full_report_confirmed() -> None:
    source = ["Семинар открылся 10 марта и завершился 12 марта."]
    report = _check(source, ["Открытие — 10 марта"], ["Закрытие — 12 марта"])
    assert _verdicts(report) == {"10 марта": True, "12 марта": True}


def test_7_2_witnesses_do_not_confirm_a_date() -> None:
    source = ["Заседание методического совета состоялось в мае."]
    report = _check(source, ["Заседание методического совета состоялось 16 мая"])
    entry = _by_text(report)["16 мая"]
    assert not entry.ok
    assert entry.note == "В докладе указан только месяц, без числа"
    assert "в мае" in entry.quote


def test_date_number_does_not_confirm_a_date() -> None:
    # Число 21 в докладе есть, но не как дата.
    report = _check(["В конкурсе участвовала 21 школа."], ["Итоги — 21 марта"])
    assert _verdicts(report) == {"21 марта": False}


def test_other_day_of_same_month_suggested() -> None:
    report = _check(["Совет прошёл 15 мая."], ["Совет прошёл 16 мая"])
    entry = _by_text(report)["16 мая"]
    assert entry.note == "В докладе указана другая дата: 15 мая"


def test_date_formats_and_years() -> None:
    source = [
        "Конференция прошла 14 марта 2025 года.",
        "Итоги 2025 года. Совещание состоялось 3 апреля.",
        "Форум прошёл 5 июня.",
    ]
    report = _check(
        source,
        [
            "14.03.2025",
            "14 марта 2025 г.",
            "14 марта",
            "3 апреля 2025 года",
            "5 июня 2025 года",
            "14 марта 2024 года",
        ],
    )
    got = [(e.text, e.ok) for e in report.entries]
    assert got == [
        ("14.03.2025", True),
        ("14 марта 2025 г.", True),
        ("14 марта", True),
        # Год назван в том же абзаце доклада.
        ("3 апреля 2025 года", True),
        # Год к дате дописан на слайде, в абзаце его нет.
        ("5 июня 2025 года", False),
        ("14 марта 2024 года", False),
    ]


def test_date_range_needs_both_days() -> None:
    source = ["Смена прошла 14\u201316 марта."]
    report = _check(source, ["14\u201316 марта", "14\u201317 марта", "16 марта"])
    assert [e.ok for e in report.entries] == [True, False, True]


# --- 5. Сверка фамилий ---


def test_5_1_same_surnames_confirmed() -> None:
    report = _check(
        ["В обсуждении приняли участие Лаврова и Сомов."], ["Лаврова и Сомов"]
    )
    assert _verdicts(report) == {"Лаврова": True, "Сомов": True}


def test_5_2_replaced_surname_in_list_flagged() -> None:
    report = _check(
        ["В обсуждении приняли участие Лаврова и Сомов."],
        ["Состав участников обсуждения: Лаврова и Соколов"],
    )
    assert _verdicts(report) == {"Лаврова": True, "Соколов": False}
    assert _by_text(report)["Соколов"].note == "В докладе такой фамилии нет"


def test_7_3_one_letter_difference_flagged_with_hint() -> None:
    report = _check(
        ["С докладами выступили Орлова, Синицын и Крылова."],
        ["Орлова, Синицын и Крылов"],
    )
    assert _verdicts(report) == {"Орлова": True, "Синицын": True, "Крылов": False}
    assert _by_text(report)["Крылов"].note == "В докладе написано иначе: Крылова"


def test_surname_with_initials_and_hyphen() -> None:
    source = ["Выступили Ким А. Б. и Петрова-Водкина Е. В."]
    report = _check(source, ["А. Б. Ким", "Е. В. Петрова-Водкина", "Ли А. Б."])
    assert _verdicts(report) == {"Ким": True, "Петрова-Водкина": True, "Ли": False}


def test_speaker_from_form_is_trusted() -> None:
    report = _check(
        ["Доклад об итогах года.", "Докладчик: Иванова Мария Петровна"],
        ["Докладчик — Иванова Мария Петровна"],
    )
    assert all(e.ok for e in report.entries)


def test_common_words_and_places_are_not_surnames() -> None:
    source = [
        (
            "Число педагогов в Свердловской области выросло. "
            "Проектов стало больше в Екатеринбурге. Итоговый отчёт готов."
        )
    ]
    report = _check(
        source,
        [
            "Педагогов стало больше",
            "Проектов — много",
            "Итоговый отчёт",
            "Свердловской области",
            "Основные итоги",
            "Обучающихся больше",
            "Москва и Екатеринбург",
        ],
    )
    assert [e for e in report.entries if e.kind == "name"] == []


# --- 6.3. Совместное рассмотрение ---


def test_6_3_joint_example() -> None:
    source = [
        (
            "18 апреля на семинаре выступила Рощина. "
            "В работе семинара приняли участие 65 педагогов."
        )
    ]
    report = _check(
        source, ["18 апреля. Выступила Рощина. Участники — 56 педагогов из 8 районов"]
    )
    assert _verdicts(report) == {
        "18 апреля": True,
        "Рощина": True,
        "56": False,
        "8": False,
    }
    by = _by_text(report)
    assert by["56"].note == "В докладе указано 65"
    assert by["8"].note == "В докладе такого числа нет"
    # Один флаг на оба случая: отметка одинаковая, различается только пояснение.
    assert {e.ok for e in report.unconfirmed} == {False}


# --- Записи чисел ---


@pytest.mark.parametrize(
    ("source", "slide", "expected"),
    [
        ("Обучается 1 742 000 человек.", "1742000", [True]),
        ("Обучается 1742000 человек.", "1 742 000", [True]),
        ("Бюджет 1,7 млн рублей.", "1 700 000 рублей", [True]),
        ("Бюджет 1 700 000 рублей.", "1,7 млн", [True]),
        ("Бюджет 1 742 000 рублей.", "1,7 млн", [False]),
        ("Доля 78,4 процента.", "78,4 %", [True]),
        ("Доля 78,4 %.", "78.4%", [True]),
        ("Пришли 65 педагогов.", "65 %", [False]),
        ("Доля 65 %.", "65", [True]),
        ("Показатель снизился на 5 %.", "\u22125 %", [True]),
        ("Работали двенадцать площадок.", "12 площадок", [True]),
        ("Пришли двести сорок педагогов.", "240", [True]),
        ("Пришли двести сорок педагогов.", "204", [False]),
        ("Выделено две тысячи мест.", "2000", [True]),
        # Число словами в самом конце текста, без точки
        ("Площадок стало двенадцать", "12", [True]),
        ("Мест выделено три тысячи двести", "3200", [True]),
        ("В 2024\u20132025 учебном году.", "2024/25", [True]),
        ("В 2024/2025 учебном году.", "2024\u20132025", [True]),
        ("В 2024 году.", "2024/25", [False]),
        ("Средний балл 78,4.", "87,4", [False]),
        ("Год 2025.", "2052", [False]),
    ],
)
def test_number_formats(source: str, slide: str, expected: list[bool]) -> None:
    report = _check([source], [slide])
    assert [e.ok for e in report.entries if e.kind == "number"] == expected


def test_sentence_start_public_helper() -> None:
    assert sentence_start("Итоги. Иванова", 7)
    assert sentence_start("Иванова", 0)
    assert not sentence_start("выступила Иванова", 10)
    assert not sentence_start("А. Б. Иванова", 6)


def test_table_cells_are_checked() -> None:
    deck = Deck(
        title="Т",
        slides=[
            Slide(
                kind="table",
                title=[Segment(text="Таблица")],
                items=[
                    Item(
                        text=[Segment(text="Показатель")],
                        cells=[[Segment(text="2024")]],
                    ),
                    Item(text=[Segment(text="Школ")], cells=[[Segment(text="125")]]),
                ],
            )
        ],
    )
    report = check_deck(deck, build_index(["В 2024 году работали 125 школ."]))
    cells = [(e.text, e.ok, e.part, e.cell) for e in report.entries]
    assert ("125", True, "cell", 0) in cells


def test_every_digit_on_slide_is_checked() -> None:
    text = SAMPLE.read_text(encoding="utf-8")
    paras = [p for p in text.splitlines() if p.strip()]
    sentences = [s for p in paras for s in re.split(r"(?<=[.!?])\s+", p) if s]
    deck = _deck(*[sentences[i : i + 5] for i in range(0, len(sentences), 5)])
    report = check_deck(deck, build_index(paras))
    # Слайды повторяют доклад дословно: отметок нет.
    assert report.unconfirmed == []
    for slide in deck.slides:
        for item in slide.items:
            text = item.text[0].text
            spans = [(e.start, e.end) for e in report.entries if e.item_id == item.id]
            for i, ch in enumerate(text):
                glued = i > 0 and text[i - 1].isalpha()
                if ch.isdigit() and not glued:
                    assert any(a <= i < b for a, b in spans), text


def test_all_fields_are_checked() -> None:
    source = ["Доклад: 10 школ, 20 классов, 30 учителей, 40 кружков."]
    deck = Deck(
        title="Т",
        slides=[
            Slide(
                kind="table",
                title=[Segment(text="Итоги: 11 школ")],
                subtitle=[Segment(text="21 класс")],
                items=[
                    Item(
                        value=[Segment(text="30")],
                        text=[Segment(text="учителей")],
                        cells=[[Segment(text="41")], [Segment(text="40")]],
                    )
                ],
            )
        ],
    )
    report = check_deck(deck, build_index(source))
    got = [(e.part, e.cell, e.text, e.ok) for e in report.entries]
    assert got == [
        ("title", None, "11", False),
        ("subtitle", None, "21", False),
        ("value", None, "30", True),
        ("cell", 0, "41", False),
        ("cell", 1, "40", True),
    ]
    flagged = report.entries[0]
    assert deck.slides[0].title[0].text[flagged.start : flagged.end] == "11"


def test_values_linked_to_source_are_confirmed() -> None:
    fact = Fact(
        id="F-1",
        raw="78,4 %",
        value=78.4,
        ref=SourceRef(source="Источник", block=1),
        context="",
    )
    deck = Deck(
        title="Т",
        slides=[
            Slide(
                kind="kpi",
                title=[Segment(text="Итоги")],
                items=[Item(value=[Segment(text="78,4 %", fact="F-1")])],
            )
        ],
        facts={"F-1": fact},
    )
    report = check_deck(deck, build_index(["Доля составила 78,4 %."]))
    assert [e.ok for e in report.entries] == [True]


def test_manual_edit_is_checked_too() -> None:
    # Пользователь сам вписал число на слайд — оно тоже сверяется с докладом.
    report = _check(["Приняли участие 65 педагогов."], ["Приняли участие 75 педагогов"])
    assert _verdicts(report) == {"75": False}


def test_topic_presentation_has_nothing_to_compare() -> None:
    report = _check(
        ["история Китая"],
        ["Империя Цинь объединила Китай в 221 году"],
        has_report=False,
    )
    assert report.has_report is False
    numbers = [e for e in report.entries if e.kind == "number"]
    assert [e.text for e in numbers] == ["221"]
    assert {(e.ok, e.note) for e in report.entries} == {(False, TOPIC_NOTE)}


def test_index_roundtrip_and_no_entries_for_plain_text() -> None:
    index = build_index(["Семинар прошёл 14 марта, участвовали 65 педагогов."])
    again = SourceIndex.model_validate_json(index.model_dump_json())
    assert again == index
    report = check_deck(_deck(["Текст без значений"]), again)
    assert report.entries == []


def test_common_word_with_other_form_in_report_is_not_a_surname() -> None:
    # В докладе — «участие», на слайде — «Участников» в начале пункта.
    report = _check(["В семинаре приняли участие 65 педагогов."], ["Участников — 65"])
    assert [e.kind for e in report.entries] == ["number"]


def test_word_with_surname_suffix_inside_is_not_a_surname() -> None:
    # «Стр-ук-тура»: суффикс фамилии внутри слова, дальше не падежное окончание.
    report = _check(["Бюджет программы 300 тысяч рублей."], ["Структура бюджета"])
    assert report.entries == []


def test_changed_surname_at_sentence_start_is_flagged() -> None:
    source = ["В обсуждении приняли участие Лаврова и Сомов."]
    report = _check(source, ["Соколов выступил первым", "Сомов выступил вторым"])
    assert _verdicts(report) == {"Соколов": False, "Сомов": True}


def test_surname_after_dash_is_checked() -> None:
    source = ["Наставник молодых педагогов — Кузнецов Андрей Павлович."]
    report = _check(source, ["Наставник — Кузнецов", "Наставник — Кузнецова"])
    assert [(e.text, e.ok) for e in report.entries if e.kind == "name"] == [
        ("Кузнецов", True),
        ("Кузнецова", False),
    ]
