"""Черновик слайдов во время генерации: разбор недописанного JSON и поток LLM."""

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from pg_core.models import DraftDeck, Fact, GenerateJob, SourceRef
from pg_generator import composer, llm, partial_json, pipeline, privacy

ANSWER = {
    "missing": "",
    "slides": [
        {
            "id": "",
            "items": [
                {"text": "охват детей", "value": "{F-1}"},
                {"text": 'лагеря "Заря"\nи \\ смены', "value": "12"},
            ],
            "kind": "kpi",
            "notes": "Говорит [ФИО_1]",
            "subtitle": "",
            "title": "Итоги лета",
        },
        {
            "id": "",
            "items": [{"text": "первый", "value": ""}, {"text": "второй", "value": ""}],
            "kind": "bullets",
            "notes": "",
            "subtitle": "",
            "title": "Планы",
        },
    ],
    "title": "Летняя кампания",
}


def _source() -> composer.Source:
    pii = privacy.PiiMap()
    pii.by_label["[ФИО_1]"] = "Иванов И. И."
    fact = Fact(
        id="F-1",
        raw="1 742",
        value=1742,
        ref=SourceRef(source="d", block=1),
        context="",
    )
    return composer.Source("", {"F-1": fact}, pii)


def test_partial_json_every_prefix() -> None:
    text = json.dumps(ANSWER, ensure_ascii=False, indent=2)
    for end in range(len(text) + 1):
        value = partial_json.parse(text[:end])
        assert value is None or isinstance(value, dict)
    assert partial_json.parse(text) == ANSWER


def test_partial_json_cut_string_and_key() -> None:
    assert partial_json.parse('{"a": "при') == {"a": "при"}
    assert partial_json.parse('{"a": "x", "b') == {"a": "x"}
    assert partial_json.parse('{"a": [1, 2') == {"a": [1]}
    assert partial_json.parse('{"a": "\\u04') == {"a": ""}
    assert partial_json.parse("не json") is None


def test_draft_substitutes_facts_and_people() -> None:
    draft = composer.draft_from(ANSWER, _source())
    assert draft.title == "Летняя кампания"
    assert not draft.writing
    kpi = draft.slides[0]
    assert [s.id for s in draft.slides] == ["draft-0", "draft-1"]
    assert kpi.items[0].value[0].text == "1 742"
    assert kpi.notes == "Говорит Иванов И. И."


def test_draft_hides_unfinished_tokens_and_slides() -> None:
    text = json.dumps(ANSWER, ensure_ascii=False)
    # Обрыв внутри ссылки на факт: «{F-» не должен попасть на экран.
    cut = text[: text.index("{F-1}") + 3]
    draft = composer.draft_from(partial_json.parse(cut), _source())
    assert draft.slides == []
    assert draft.writing  # вид слайда ещё не написан
    cut = text[: text.index('"Итоги') + 3]
    draft = composer.draft_from(partial_json.parse(cut), _source())
    assert draft.slides[0].kind == "kpi"
    assert draft.slides[0].title[0].text == "Ит"
    assert draft.slides[0].items[0].value[0].text == "1 742"


class _StreamLLM:
    """LLM, которая пишет ответ кусками, если её об этом просят."""

    def __init__(self) -> None:
        self.calls: list[bool] = []

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int = 0,
        on_text: llm.TextSink | None = None,
    ) -> dict[str, Any]:
        del messages, schema, name, max_tokens
        self.calls.append(on_text is not None)
        text = json.dumps(ANSWER, ensure_ascii=False)
        if on_text:
            for end in range(40, len(text) + 40, 40):
                await on_text(text[:end])
        return ANSWER

    async def blocked(self, text: str) -> bool:
        del text
        return False


def test_drafting_streams_only_first_call() -> None:
    fake = _StreamLLM()
    drafts: list[DraftDeck] = []

    async def on_draft(d: DraftDeck) -> None:
        drafts.append(d)

    wrapped = composer.drafting(fake, _source(), on_draft)

    async def run() -> None:
        await wrapped.complete_json([], {}, "presentation", 10)
        await wrapped.complete_json([], {}, "presentation", 10)

    asyncio.run(run())
    assert fake.calls == [True, False]
    counts = [len(d.slides) for d in drafts]
    assert counts == sorted(counts)  # слайды только добавляются
    assert drafts[-1].title == "Летняя кампания"
    assert drafts[-1].complete
    assert not any(d.complete for d in drafts[:-1])


class _MemoryStorage:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}

    async def put(self, key: str, data: bytes, mime: str) -> None:
        del mime
        self.files[key] = data


def test_generate_publishes_draft(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pipeline, "DRAFT_INTERVAL", 0.0)
    events: list[dict[str, Any]] = []

    async def progress(stage: int, message: str, **kw: Any) -> None:
        events.append({"stage": stage, "message": message, **kw})

    deps = pipeline.Deps(
        llm=_StreamLLM(),
        storage=_MemoryStorage(),  # type: ignore[arg-type]  # нужен только put
        template=Path(),
    )
    job = GenerateJob(
        run_id="r",
        project_id="p",
        prompt="Летняя оздоровительная кампания",
        slides=4,
        speaker="Петров П. П.",
    )
    deck = asyncio.run(pipeline.generate(job, deps, progress))
    drafts = [e["draft"] for e in events if e.get("draft")]
    assert drafts, "черновик не отправлен"
    last = drafts[-1]
    assert last.speaker == "Петров П. П."
    assert last.total == pipeline.MIN_CONTENT_SLIDES
    assert deck.slides[0].kind == "title"
    assert len(last.slides) <= last.total
    assert last.complete
    # Следующие этапы тоже несут черновик: открывший страницу позже его увидит.
    assert events[-1]["draft"] is not None


def test_provider_reads_stream(monkeypatch: pytest.MonkeyPatch) -> None:
    text = json.dumps(ANSWER, ensure_ascii=False)
    chunks = [text[i : i + 50] for i in range(0, len(text), 50)]
    lines = [
        "data: " + json.dumps({"choices": [{"delta": {"content": c}}]}) for c in chunks
    ]
    lines += [
        "data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": "stop"}]}),
        "data: " + json.dumps({"choices": [], "usage": {"completion_tokens": 9}}),
        "data: [DONE]",
    ]
    seen: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, text="\n\n".join(lines) + "\n\n")

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(handler), **kw),
    )
    provider = llm.OpenAICompatProvider("http://llm", "k", "m")
    got: list[str] = []

    async def on_text(t: str) -> None:
        got.append(t)

    data = asyncio.run(provider.complete_json([], {}, "presentation", 10, on_text))
    assert data == ANSWER
    assert seen[0]["stream"] is True
    assert got[-1] == text
    assert len(got) == len(chunks)

    # LLM_STREAM=0: обычный запрос, черновика нет.
    seen.clear()
    got.clear()
    off = llm.OpenAICompatProvider("http://llm", "k", "m", stream="0")

    def plain(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": text}, "finish_reason": "stop"}]},
        )

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(plain), **kw),
    )
    assert asyncio.run(off.complete_json([], {}, "p", 10, on_text)) == ANSWER
    assert "stream" not in seen[0]
    assert got == []


def test_draft_hides_contacts_and_bad_surrogates() -> None:
    source = _source()
    source.pii.by_label["[ТЕЛЕФОН_1]"] = "+7 343 312-00-00"
    data = {
        "slides": [
            {
                "items": [{"text": "звоните [ТЕЛЕФОН_1]", "value": "\ud83d"}],
                "kind": "bullets",
                "title": "Контакты [ФИО_1]",
            }
        ]
    }
    slide = composer.draft_from(data, source).slides[0]
    assert slide.title[0].text == "Контакты Иванов И. И."
    assert "312" not in slide.items[0].text[0].text
    DraftDeck(slides=[slide]).model_dump_json()  # сериализуется для события
    assert partial_json.parse('{"a":' + "[" * 5000) is None


def test_auto_slides_lets_model_choose(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pipeline, "DRAFT_INTERVAL", 0.0)
    events: list[dict[str, Any]] = []
    prompts: list[str] = []

    class _Recording(_StreamLLM):
        async def complete_json(
            self,
            messages: list[dict[str, str]],
            schema: dict[str, Any],
            name: str,
            max_tokens: int = 0,
            on_text: llm.TextSink | None = None,
        ) -> dict[str, Any]:
            prompts.append(messages[-1]["content"])
            return await super().complete_json(
                messages, schema, name, max_tokens, on_text
            )

    async def progress(stage: int, message: str, **kw: Any) -> None:
        events.append({"stage": stage, "message": message, **kw})

    deps = pipeline.Deps(
        llm=_Recording(),
        storage=_MemoryStorage(),  # type: ignore[arg-type]  # нужен только put
        template=Path(),
    )
    job = GenerateJob(run_id="r", project_id="p", prompt="Летняя кампания", slides=0)
    deck = asyncio.run(pipeline.generate(job, deps, progress))
    assert "выбери сам" in prompts[0]
    content = len(deck.slides) - 2
    # Предупреждения «получилось N из M» при «Авто» нет: число выбрала модель.
    assert not any("содержательных слайдов из" in w for w in deck.warnings)
    last = next(e["draft"] for e in reversed(events) if e.get("draft"))
    assert last.complete
    assert last.total == len(last.slides) >= content


def test_auto_slides_estimate_bounds() -> None:
    assert composer.auto_slides("topic", 0) == composer.AUTO_TOPIC
    for chars in (0, 3_000, 80_000):
        n = composer.auto_slides("grounded", chars)
        assert composer.AUTO_MIN < n <= composer.AUTO_MAX - composer.AUTO_SPREAD
