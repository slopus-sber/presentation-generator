"""Круговая диаграмма: проверка ответа LLM и нативная диаграмма в PPTX."""

from pathlib import Path
from typing import Any

from pg_core.models import Deck, Fact, Item, Segment, Slide, SourceRef
from pg_generator import privacy, render_pptx
from pg_generator.composer import Checker, _slides_from
from pptx import Presentation
from pptx.enum.chart import XL_CHART_TYPE


def _fact(fid: str, raw: str) -> Fact:
    ref = SourceRef(source="d", block=1)
    return Fact(id=fid, raw=raw, value=None, ref=ref, context="")


def _pie(values: list[str]) -> dict[str, Any]:
    names = ["первая", "вторая", "третья", "четвёртая"]
    items = [{"value": v, "text": n} for v, n in zip(values, names, strict=False)]
    head = {"id": "", "kind": "pie", "title": "Т", "subtitle": "", "notes": ""}
    return head | {"items": items}


def _check(raws: list[str]) -> tuple[Checker, list[Slide]]:
    facts = {f"F-{k}": _fact(f"F-{k}", raw) for k, raw in enumerate(raws, 1)}
    refs = [f"{{F-{k}}}" for k in range(1, len(raws) + 1)]
    ch = Checker(facts, privacy.PiiMap(), "grounded")
    _, slides = _slides_from({"title": "Т", "slides": [_pie(refs)]}, ch, set())
    return ch, slides


def test_pie_shares_must_add_up_to_whole() -> None:
    ch, slides = _check(["38 %", "47 %", "11 %", "4 %"])
    assert not ch.errors
    assert slides[0].kind == "pie"
    # Охват разных групп — не части одного целого.
    ch, slides = _check(["9 %", "68 %", "96 %"])
    assert any("в сумме" in e for e in ch.errors)
    assert slides[0].kind == "bullets"


def test_pie_parts_in_one_unit() -> None:
    ch, slides = _check(["12,4 млрд", "900 млн"])
    assert any("единицы" in e for e in ch.errors)
    assert slides[0].kind == "bullets"
    ch, slides = _check(["21 300", "6 400", "3 900"])
    assert not ch.errors
    assert slides[0].kind == "pie"


def test_pie_rendered_as_native_chart(tmp_path: Path) -> None:
    def item(v: str, t: str) -> Item:
        return Item(value=[Segment(text=v)], text=[Segment(text=t)])

    items = [
        item("47 %", "областной"),
        item("38 %", "федеральный"),
        item("15 %", "иные"),
    ]
    slides = [
        Slide(kind="pie", title=[Segment(text="Структура")], items=items),
        Slide(
            kind="pie",
            title=[Segment(text="Без чисел")],
            items=[item("много", "а"), item("мало", "б")],
        ),
    ]
    out = tmp_path / "pie.pptx"
    deck = Deck(title="Т", slides=slides)
    out.write_bytes(render_pptx.render(deck, render_pptx.TEMPLATE))
    prs = Presentation(str(out))
    chart = next(sh for sh in prs.slides[0].shapes if sh.has_chart).chart
    assert chart.chart_type == XL_CHART_TYPE.PIE
    assert list(chart.plots[0].series[0].values) == [47, 38, 15]
    assert chart.has_legend
    colors = {p.format.fill.fore_color.rgb for p in chart.plots[0].series[0].points}
    assert len(colors) == len(items)  # у каждого сектора свой цвет
    # Без чисел круг не нарисовать — слайд выходит списком.
    assert not any(sh.has_chart for sh in prs.slides[1].shapes)
