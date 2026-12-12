import asyncio
import io

import pytest
from pg_core.models import Deck, Item, Segment, Slide, SlideKind
from pg_generator import a11y, render_pptx
from pptx import Presentation
from pptx.util import Cm

WHITE = (255, 255, 255)


def _segs(t: str) -> list[Segment]:
    return [Segment(text=t)] if t else []


def _deck() -> Deck:
    def item(v: str, t: str) -> Item:
        return Item(value=_segs(v), text=_segs(t))

    kinds: dict[SlideKind, list[Item]] = {
        "kpi": [item("21 430", "выпускников"), item("162", "пункта")],
        "compare": [item("187", "в 2024 году"), item("214", "в 2025 году")],
        "process": [item(f"Этап {k}", "описание этапа работы") for k in range(4)],
        "cards": [item(f"Блок {k}", "описание блока") for k in range(4)],
        "focus": [item("3 200", "учителей"), item("", "45 семинаров")],
        "bullets": [item("", "первый пункт"), item("", "второй пункт")],
        "chart": [item("72,6", "Русский"), item("64,8", "Математика")],
        "pie": [item("60 %", "школы"), item("40 %", "колледжи")],
    }
    slides = [Slide(kind="title", title=_segs("Итоги года"))]
    slides += [Slide(kind=k, title=_segs(k), items=v) for k, v in kinds.items()]
    slides += [
        Slide(kind="section", title=_segs("Раздел")),
        Slide(kind="statement", title=_segs("Главная мысль")),
    ]
    return Deck(title="Т", slides=slides)


def test_contrast_matches_wcag() -> None:
    assert a11y.contrast(WHITE, (0, 0, 0)) == pytest.approx(21)
    assert a11y.contrast(WHITE, WHITE) == pytest.approx(1)
    # Фирменный синий под белым текстом не дотягивает до 4,5:1, тёмные — да.
    assert a11y.contrast(WHITE, a11y.hex_rgb("0083C7")) < a11y.NORMAL_RATIO
    assert a11y.contrast(WHITE, a11y.hex_rgb("006CA2")) >= a11y.NORMAL_RATIO
    assert a11y.contrast(WHITE, a11y.hex_rgb("005A89")) >= a11y.NORMAL_RATIO


def test_large_text_threshold() -> None:
    def check(size: float, *, bold: bool, body: bool = True) -> a11y.TextCheck:
        return a11y.TextCheck(1, "т", size, bold, WHITE, WHITE, 3.5, body)

    assert check(18, bold=False).need == a11y.LARGE_RATIO
    assert check(14, bold=True).need == a11y.LARGE_RATIO
    assert check(16, bold=False).need == a11y.NORMAL_RATIO
    assert not check(16, bold=False).ok  # и контраст мал, и кегль
    assert check(12, bold=False, body=False).size_ok  # номер слайда — не основной текст


def test_worst_skips_edge_noise() -> None:
    pixels = [WHITE] * 99 + [(0x81, 0xB2, 0xFC)]
    bg, ratio = a11y._worst((0, 0x6C, 0xA2), pixels)
    assert bg == WHITE
    assert ratio > a11y.NORMAL_RATIO


def test_inherited_colors_and_sizes() -> None:
    data = render_pptx.render(_deck(), render_pptx.TEMPLATE)
    runs = list(a11y._runs(Presentation(io.BytesIO(data))))
    statement = next(r for r in runs if r.text == "Главная мысль")
    # Белый из макета заменён тёмным: фон макета «Крупная фраза» голубой.
    assert statement.color == a11y.hex_rgb("38394A")
    body = [r for r in runs if r.body]
    assert body
    assert min(r.size for r in body) >= a11y.MIN_BODY_PT


@pytest.mark.skipif(not a11y.can_render(), reason="нет LibreOffice и PowerPoint")
def test_rendered_deck_passes_wcag_aa() -> None:
    data = render_pptx.render(_deck(), render_pptx.TEMPLATE)
    checks = asyncio.run(a11y.check(data))
    assert {c.slide for c in checks} == set(range(1, len(_deck().slides) + 1))
    assert any(c.text.startswith("диаграмма") for c in checks)
    bad = [c for c in checks if not c.ok]
    assert not bad, a11y.report("deck", bad)
    # Запас: весь текст проходит и порог для обычного кегля.
    assert min(c.ratio for c in checks) >= a11y.NORMAL_RATIO


def test_hyphenate_by_syllables() -> None:
    shy = render_pptx.SHY
    assert render_pptx.hyphenate("общеобразовательных").split(shy) == [
        "об",
        "щеоб",
        "ра",
        "зо",
        "ва",
        "тель",
        "ных",
    ]
    assert render_pptx.hyphenate("район") == f"рай{shy}он"
    assert shy not in render_pptx.hyphenate("мир")


def test_long_words_hyphenated_not_shrunk() -> None:
    word = "общеобразовательных"
    narrow = Cm(4)
    assert render_pptx.text_lines(word, narrow, 18) > 1
    item = Item(value=_segs("1 200"), text=_segs(f"{word} организаций"))
    deck = Deck(
        title="Т", slides=[Slide(kind="kpi", title=_segs("т"), items=[item] * 4)]
    )
    prs = Presentation(io.BytesIO(render_pptx.render(deck, render_pptx.TEMPLATE)))
    runs = [
        r
        for sh in prs.slides[0].shapes
        if sh.has_text_frame
        for p in sh.text_frame.paragraphs
        for r in p.runs
    ]
    caption = next(r for r in runs if "организаций" in r.text)
    assert render_pptx.SHY in caption.text
    assert caption.font.size is not None
    assert caption.font.size.pt >= a11y.MIN_BODY_PT


def test_luminance_both_branches() -> None:
    # Тёмный канал — линейный участок формулы, светлый — степенной.
    assert a11y.luminance((10, 10, 10)) == pytest.approx(10 / 255 / 12.92)
    assert a11y.luminance((128, 128, 128)) == pytest.approx(0.2158605)
    assert a11y.luminance((255, 255, 255)) == pytest.approx(1)


def test_report_rows_and_verdicts() -> None:
    def check(size: float, ratio: float, *, body: bool = True) -> a11y.TextCheck:
        return a11y.TextCheck(
            slide=2,
            text="Текст | с чертой",
            size=size,
            bold=False,
            color=WHITE,
            background=(0, 0, 0),
            ratio=ratio,
            body=body,
        )

    text = a11y.report("Проверка", [check(20, 21), check(12, 21), check(20, 1.5)])
    assert "Слайдов с текстом: 1, фрагментов: 3, нарушений: 2" in text
    assert "Минимальный контраст: 1.5:1" in text
    rows = text.splitlines()[-3:]
    assert [row.rsplit("|", 2)[-2].strip() for row in rows] == [
        "OK",
        "мелкий кегль",
        "контраст",
    ]
    assert "#FFFFFF | #000000" in rows[0]
    assert "Текст / с чертой" in rows[0]
    assert "Минимальный контраст: 0:1" in a11y.report("Пусто", [])
