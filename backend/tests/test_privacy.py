"""Обезличивание: что скрывается перед отправкой в LLM и что остаётся как есть."""

import pytest
from pg_generator import privacy
from pg_generator.privacy import PiiMap, anonymize, anonymize_all


def _anon(text: str) -> str:
    return anonymize(text, PiiMap())


@pytest.mark.parametrize(
    ("text", "secret"),
    [
        # Порядок слов в ФИО и слово с заглавной перед ним
        ("Директор Смирнова Елена Викторовна выступила.", "Смирнова"),
        ("Выступила Елена Викторовна Смирнова.", "Смирнова"),
        ("Поздравляем Ивана Петровича Сидорова с юбилеем.", "Сидорова"),
        ("Отметила Ольга Сергеевна Ким.", "Ким"),
        ("Выступила Елена Викторовна Белых.", "Белых"),
        ("Слово предоставляется Елене Викторовне Смирновой.", "Смирновой"),
        ("Наградить Иванову Марию Петровну грамотой.", "Иванову"),
        ("Медведев Дмитрий Анатольевич", "Медведев"),
        ("Иванова-Петрова Мария Сергеевна", "Иванова-Петрова"),
        ("Мамедов Эльдар Рустам оглы", "Мамедов"),
        ("ИВАНОВ ИВАН ИВАНОВИЧ", "ИВАНОВ"),
        # Инициалы
        ("Ответственный: Петров А.В.", "Петров"),
        ("Приказ подписал министр Ю.И. Биктуганов", "Биктуганов"),
        ("Учитель Ли С. А. провела урок", "Ли"),
        ("Заместитель министра Н.А. Морозова и Т.В. Зайцева", "Зайцева"),
        # Имя и фамилия без отчества, в том числе нерусские имена
        ("Татьяна Зайцева и Наталья Морозова", "Морозова"),
        ("ученики Ахмедов Руслан и Гарипова Алсу", "Гарипова"),
        ("Победитель олимпиады Сабина Гарипова", "Гарипова"),
        ("Олимпиаду выиграл Артём Ковалёв (11 класс).", "Ковалёв"),
        # Контакты и документы
        ("Звоните 8 (343) 312-00-01", "312-00-01"),
        ("тел.: +7(912)6001234", "6001234"),
        ("моб. 8-912-600-12-34", "600-12-34"),
        ("Почта: Ivan.Petrov@mail.ru", "Ivan.Petrov"),
        ("СНИЛС 123-456-789 01", "123-456-789"),
        ("Паспорт серии 65 12 № 345678", "345678"),
        ("ИНН 667012345678", "667012345678"),
        ("Дата рождения 12.05.1985", "12.05.1985"),
        ("родилась 3 марта 1990 г.", "1990"),
        ("Адрес: ул. Малышева, д. 33, кв. 12", "Малышева"),
    ],
)
def test_hides_personal_data(text: str, secret: str) -> None:
    assert secret not in _anon(text)


@pytest.mark.parametrize(
    "text",
    [
        "Министерство образования Свердловской области",
        "Екатеринбург, Нижний Тагил, Каменск-Уральский, Верхняя Пышма",
        "Сухой Лог, Полевской, Ревда, Богданович, Заречный",
        "Средний балл 72,6 в 2024 году, рост на 3,4 п.",
        "Бюджет 1 234 567,8 тыс. руб., приказ № 123-456 от 12.03.2024",
        "в 2018 345 678 90 12 человек, 8 905 выпускников",
        "Ленинский район, улица Ленина, Пушкинская карта",
        "Проект «Билет в будущее», центры «Точка роста»",
        "Главное управление и основная задача: Главное — Основная цель",
        "Семинар Министерства Просвещения России",
        "Петр Первый и Иван Грозный",
        "Телефон доверия 8-800-2000-122",
        "Адрес школы: ул. Малышева, д. 33",
        "Время 10:30-12:45, коэффициент 0,85-0,92",
    ],
)
def test_keeps_ordinary_text(text: str) -> None:
    assert _anon(text) == text


def test_verb_before_name_stays_in_text() -> None:
    # Глагол не входит в метку: модель понимает, что человек сделал.
    assert _anon("Выступила Ольга Сергеевна Ким.") == "Выступила [ФИО_1]."
    assert _anon("Уважаемая Алсу Ринатовна!") == "Уважаемая [ФИО_1]!"


def test_birth_date_keeps_keyword() -> None:
    assert _anon("Дата рождения: 12.05.1985") == "Дата рождения: [РОЖДЕНИЕ_1]"


def test_surname_alone_after_full_name() -> None:
    pii = PiiMap()
    text = (
        "Иванова Мария Петровна возглавила проект. Иванова отметила рост. "
        "По мнению Ивановой, итоги хорошие. Ивановский район."
    )
    anon = anonymize(text, pii)
    assert "Иванов" not in anon.replace("Ивановский", "")
    assert "Ивановский район" in anon
    # Каждая форма возвращается такой, какой была написана.
    assert pii.restore(anon) == text


def test_surname_before_full_name_in_other_text() -> None:
    pii = PiiMap()
    first, second = anonymize_all(
        ["Петрова подготовила отчёт.", "Автор: Петрова Анна Сергеевна."], pii
    )
    assert "Петрова" not in first + second


def test_speaker_from_form_hidden_in_text() -> None:
    pii = PiiMap()
    (text,) = anonymize_all(
        ["Смирнова представила итоги года."], pii, ["Смирнова Елена Викторовна"]
    )
    assert "Смирнова" not in text


def test_second_pass_is_stable() -> None:
    pii = PiiMap()
    once = anonymize("Иван Петров, тел. 8 912 600-12-34, Петров сказал", pii)
    assert anonymize(once, pii) == once


def test_restore_round_trip() -> None:
    pii = PiiMap()
    text = (
        "Выступила Елена Викторовна Смирнова (тел. +7 343 312-00-01). "
        "Смирнова и А.В. Петров подвели итоги."
    )
    assert pii.restore(anonymize(text, pii)) == text


def test_known_value_replaced_only_as_whole_word() -> None:
    pii = PiiMap()
    anonymize("Ким Ю. Б.", pii)
    assert pii.hide_known("Кимберли и Ким Ю. Б.") == "Кимберли и [ФИО_1]"


@pytest.mark.parametrize(
    "school",
    [
        "МАОУ СОШ № 5",
        "МБОУ «Средняя общеобразовательная школа № 3»",
        "МАДОУ детский сад № 12",
        "ГАПОУ СО «Уральский колледж технологий»",
        "гимназия № 9 имени А. С. Пушкина",
        "лицея № 130",
        "школы № 12",
        "лицей «Созвездие»",
        "СОШ № 7",
    ],
)
def test_school_names_hidden(school: str) -> None:
    pii = privacy.PiiMap()
    out = privacy.anonymize(
        f"Опытом поделилась {school}, участвовали 40 педагогов.", pii
    )
    assert school not in out
    assert "[ШКОЛА_1]" in out
    assert "40 педагогов" in out
    assert pii.restore(out) == f"Опытом поделилась {school}, участвовали 40 педагогов."


def test_schools_without_name_are_kept() -> None:
    pii = privacy.PiiMap()
    text = "В 12 школах области и в гимназиях города прошли уроки."
    assert privacy.anonymize(text, pii) == text


@pytest.mark.parametrize(
    "text",
    [
        "Иванова Мария Петровна, 12.05.1985 г.р., учитель.",
        "Иванова Мария Петровна, 12.05.1985 г. р., учитель.",
        "Иванова Мария Петровна, 1985 г.р., учитель.",
        "Иванова Мария Петровна, 1985 гр., учитель.",
        "Иванова Мария Петровна, 1985 года рождения, учитель.",
        "Иванова Мария Петровна, 12 мая 1985 года рождения.",
        "Иванова Мария Петровна родилась в 1985 году.",
        "Иванова Мария Петровна, дата рождения: 12.05.1985.",
        "Иванова Мария Петровна | 12.05.1985 | учитель",
        "Иванова Мария Петровна | 12 мая 1985 г. | учитель",
    ],
)
def test_birth_dates_hidden(text: str) -> None:
    pii = privacy.PiiMap()
    out = privacy.anonymize(text, pii)
    assert "1985" not in out
    assert "[РОЖДЕНИЕ_1]" in out


@pytest.mark.parametrize(
    "text",
    [
        # Номер внутри другого числа или слова — не телефон и не СНИЛС.
        "Артикул 9312-00-01 на складе.",
        "Код А312-00-01 в реестре.",
        "Шифр 7123-456-789 01 в архиве.",
        "Версия 2.312-00-01 вышла.",
    ],
)
def test_numbers_glued_to_other_text_kept(text: str) -> None:
    assert _anon(text) == text


def test_pass_markers_never_match() -> None:
    for marker in (privacy._FULL_NAMES_PASS, privacy._INITIALS_PASS):
        assert marker.search("full-names initials ФИО") is None
    assert privacy._FULL_NAMES_PASS is not privacy._INITIALS_PASS


def test_recent_event_date_near_name_is_kept() -> None:
    pii = privacy.PiiMap()
    out = privacy.anonymize("Иванова Мария Петровна провела урок 10.10.2024.", pii)
    assert "10.10.2024" in out


def test_school_and_birth_labels_restore_rules() -> None:
    # На слайд возвращаются ФИО и названия школ, даты рождения и контакты — нет.
    assert "[ШКОЛА_1]".startswith(privacy.SLIDE_LABELS)
    assert "[ФИО_1]".startswith(privacy.SLIDE_LABELS)
    assert not "[РОЖДЕНИЕ_1]".startswith(privacy.SLIDE_LABELS)
    assert not "[ТЕЛЕФОН_1]".startswith(privacy.SLIDE_LABELS)


def test_lone_surnames_hidden() -> None:
    pii = PiiMap()
    texts = [
        "В обсуждении итогов приняли участие Лаврова и Сомов.",
        "С докладами выступили Орлова, Синицын и Крылова.",
        "Выступила Рощина. Наставник — Кузнецов.",
    ]
    out = anonymize_all(texts, pii)
    for name in [
        "Лаврова",
        "Сомов",
        "Орлова",
        "Синицын",
        "Крылова",
        "Рощина",
        "Кузнецов",
    ]:
        assert all(name not in t for t in out), name
    assert [pii.restore(t) for t in out] == texts


def test_common_words_at_sentence_start_kept() -> None:
    pii = PiiMap()
    texts = [
        "Участников семинара было много, участие приняли все школы.",
        "Педагоги Свердловской области и Екатеринбурга. Итоговый отчёт готов.",
        "Движение Первых и проект «Успешный педагог».",
    ]
    assert anonymize_all(texts, pii) == texts
