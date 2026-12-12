"""Требование юридической службы: в LLM — только обезличенный текст, в файле — исходный.

Сквозной прогон генерации и правки с подставной моделью: она записывает всё, что
ей отправили, и отвечает метками. Проверяем, что ни ФИО, ни названия школ, ни
даты рождения, ни контакты не ушли в модель, а в итоговом документе и PPTX
настоящие значения восстановлены. Заодно — что индекс для проверки по докладу
построен по исходному тексту.
"""

import asyncio
import io
import re
from pathlib import Path
from typing import Any

from pg_core.factcheck import check_deck
from pg_core.models import EditJob, GenerateJob
from pg_generator import context, pipeline, render_pptx
from pptx import Presentation

# Персональные данные доклада: ни одно значение не должно попасть в модель.
SECRETS = [
    "Рощина",
    "Елена Викторовна",
    "Кузнецов",
    "Андрей Павлович",
    "МАОУ СОШ № 5",
    "гимназия № 9",
    "Пушкина",
    "12.05.1985",
    "03.07.1979",
    "+7 (343) 312-00-01",
    "roshchina@school5.ru",
    "Смирнова",
    "Лаврова",
    "Сомов",
    "Синицын",
]

REPORT = (
    "Итоги методического семинара\n"
    "18 апреля на базе МАОУ СОШ № 5 г. Екатеринбурга прошёл семинар учителей "
    "математики. С докладом выступила Рощина Елена Викторовна, 12.05.1985 г.р., "
    "учитель высшей категории. В работе семинара приняли участие 65 педагогов "
    "из 12 муниципальных образований.\n"
    "Опытом поделилась гимназия № 9 имени А. С. Пушкина: доля выпускников, "
    "сдавших экзамен на высокий балл, выросла до 78,4 %. Наставник — "
    "Кузнецов Андрей Павлович | 03.07.1979 | учитель информатики.\n"
    "В обсуждении итогов приняли участие Лаврова и Сомов, с докладом о "
    "наставничестве выступил Синицын.\n"
    "Контакты организатора: +7 (343) 312-00-01, roshchina@school5.ru. "
    "Итоги семинара рассмотрены на совещании руководителей во второй половине "
    "апреля, решено провести следующий семинар осенью."
)


class _Storage:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}

    async def put(self, key: str, data: bytes, mime: str) -> None:
        del mime
        self.files[key] = data

    async def get(self, key: str) -> bytes:
        return self.files[key]

    async def exists(self, key: str) -> bool:
        return key in self.files


class _RecordingLLM:
    """Модель, которая запоминает запросы и отвечает метками из запроса."""

    def __init__(self) -> None:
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
        text = "\n".join(m["content"] for m in messages)
        self.sent.append(text)
        person = re.findall(r"\[ФИО_\d+\]", text)[0]
        school = re.findall(r"\[ШКОЛА_\d+\]", text)[0]
        marks = re.findall(r"(\d+(?:,\d+)?(?:\s?%)?)⟦(F-\d+)⟧", text)
        ref = dict(marks)
        slides = [
            {
                "id": "",
                "kind": "bullets",
                "title": "Семинар учителей математики",
                "subtitle": "",
                "notes": f"Рассказать о докладе {person}.",
                "items": [
                    {"text": f"Площадка — {school}", "value": ""},
                    {"text": f"С докладом выступила {person}", "value": ""},
                    {"text": f"Участников — {{{ref['65']}}} педагогов", "value": ""},
                ],
            },
            {
                "id": "",
                "kind": "kpi",
                "title": "Результаты",
                "subtitle": "",
                "notes": "",
                "items": [
                    {"text": "педагогов", "value": f"{{{ref['65']}}}"},
                    {"text": "доля высоких баллов", "value": f"{{{ref['78,4 %']}}}"},
                ],
            },
        ]
        answer: dict[str, Any] = {
            "title": "Итоги семинара",
            "missing": "",
            "slides": slides,
        }
        if "reply" in text or "Просьба" in text:
            answer["reply"] = f"Готово, упомянул {person}."
        return answer


def _assert_clean(sent: list[str]) -> None:
    assert sent, "модель не вызывалась"
    for text in sent:
        for secret in SECRETS:
            assert secret not in text, f"в модель ушло «{secret}»"


def _pptx_text(data: bytes) -> str:
    prs = Presentation(io.BytesIO(data))
    parts = [
        shape.text_frame.text
        for slide in prs.slides
        for shape in slide.shapes
        if shape.has_text_frame
    ]
    parts += [
        slide.notes_slide.notes_text_frame.text
        for slide in prs.slides
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame
    ]
    return "\n".join(parts)


async def _progress(stage: int, message: str, **kw: Any) -> None:
    del stage, message, kw


def test_generation_sends_only_anonymized_text_and_restores_file() -> None:
    llm = _RecordingLLM()
    storage = _Storage()
    deps = pipeline.Deps(
        llm=llm,
        storage=storage,  # type: ignore[arg-type]  # нужны только put/get/exists
        template=render_pptx.TEMPLATE,
    )
    job = GenerateJob(run_id="r", project_id="p", prompt=REPORT, slides=4)
    deck, index = asyncio.run(pipeline.generate(job, deps, _progress))

    # 1. В модель ушли только метки.
    _assert_clean(llm.sent)
    assert "[ФИО_" in llm.sent[0]
    assert "[ШКОЛА_" in llm.sent[0]
    assert "[РОЖДЕНИЕ_" in llm.sent[0]
    assert "[ТЕЛЕФОН_" in llm.sent[0]

    # 2. На слайдах — настоящие значения, меток нет. Контекст фактов в документе
    # остаётся обезличенным намеренно: документ видят участники по ссылке.
    dump = deck.model_dump_json(include={"title", "slides"})
    assert all("Рощина" not in f.context for f in deck.facts.values())
    assert "Рощина Елена Викторовна" in dump
    assert "МАОУ СОШ № 5" in dump
    assert not re.search(r"\[[А-ЯЁA-Z]+_\d+\]", dump)
    # Дата рождения и контакты на слайд не выносятся.
    assert "12.05.1985" not in dump
    assert "312-00-01" not in dump

    # 3. В PPTX — тоже настоящие значения.
    text = _pptx_text(render_pptx.render(deck, render_pptx.TEMPLATE))
    assert "Рощина Елена Викторовна" in text
    assert "МАОУ СОШ № 5" in text
    assert not re.search(r"\[[А-ЯЁA-Z]+_\d+\]", text)

    # 4. Карта замен хранится зашифрованной.
    saved = storage.files[context.context_key("p")].decode()
    assert "Рощина" not in saved
    assert "МАОУ СОШ № 5" not in saved

    # 5. Индекс построен по исходному тексту: все значения на слайдах подтверждены.
    assert index.has_report
    report = check_deck(deck, index)
    assert report.entries
    assert report.unconfirmed == [], report.unconfirmed


def test_edit_resends_slides_anonymized() -> None:
    llm = _RecordingLLM()
    storage = _Storage()
    deps = pipeline.Deps(
        llm=llm,
        storage=storage,  # type: ignore[arg-type]  # нужны только put/get/exists
        template=render_pptx.TEMPLATE,
    )
    job = GenerateJob(run_id="r", project_id="p", prompt=REPORT, slides=4)
    deck, _ = asyncio.run(pipeline.generate(job, deps, _progress))
    llm.sent.clear()
    # Пользователь вписал на слайд новую фамилию и школу и просит правку,
    # тоже с персональными данными.
    first = deck.slides[1]
    first.items[0].text[0].text += ", куратор Смирнова Ольга Ивановна из гимназии № 9"
    edit = EditJob(
        run_id="e",
        project_id="p",
        instruction="Добавь, что Смирнова Ольга Ивановна курирует МАОУ СОШ № 5",
        deck=deck,
        revision=1,
    )
    edited, reply = asyncio.run(pipeline.edit(edit, deps, _progress))
    _assert_clean(llm.sent)
    assert "Рощина Елена Викторовна" in edited.model_dump_json()
    assert "Рощина" in reply


def test_path_of_one_number() -> None:
    """Контрольный вопрос жюри: путь одной цифры от доклада до слайда."""
    llm = _RecordingLLM()
    deps = pipeline.Deps(
        llm=llm,
        storage=_Storage(),  # type: ignore[arg-type]  # нужны только put/get/exists
        template=render_pptx.TEMPLATE,
    )
    job = GenerateJob(run_id="r", project_id="p", prompt=REPORT, slides=4)
    deck, index = asyncio.run(pipeline.generate(job, deps, _progress))
    kpi = next(s for s in deck.slides if s.kind == "kpi")
    seg = kpi.items[1].value[0]
    # На слайде — число из доклада со ссылкой на факт; модель писала только {F-n}.
    assert seg.text == "78,4 %"
    assert seg.fact is not None
    assert deck.facts[seg.fact].raw == "78,4 %"
    report = check_deck(deck, index)
    entry = next(e for e in report.entries if e.text == "78,4 %")
    assert entry.ok
    assert "выросла до 78,4 %" in entry.quote
    # Модель этого числа не видела цифрами без метки.
    assert all("78,4 %⟦" in t for t in llm.sent)


def test_template_path_exists() -> None:
    assert Path(render_pptx.TEMPLATE).exists()
