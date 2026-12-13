"""Сервис generator: очередь заданий, итоги, сроки и настройка из окружения.

Redis, хранилище и шаги pipeline — поддельные: проверяется сам цикл сервиса.
"""

import asyncio
import json
from pathlib import Path
from typing import Any

import pg_generator
import pytest
import redis.asyncio as redis
from pg_core.models import (
    CONTRACT_VERSION,
    Deck,
    EditJob,
    ExportJob,
    GenerateJob,
    Job,
    JobEnvelope,
    JobResult,
    Segment,
    Slide,
)
from pg_core.queue import JOBS_KEY, RESULTS_KEY, run_key
from pg_generator import pipeline, render_pptx
from pg_generator.llm import FallbackProvider, LLMError
from pydantic import BaseModel, ValidationError

DECK = Deck(
    title="Итоги года",
    slides=[Slide(id="t", kind="title", title=[Segment(text="Итоги года")])],
)


class FakeRedis:
    """Очередь, ключи и канал проекта в памяти."""

    def __init__(self, popped: list[Any] | None = None, fail_push: int = 0) -> None:
        self.popped = list(popped or [])
        self.fail_push = fail_push
        self.lists: dict[str, list[Any]] = {}
        self.values: dict[str, Any] = {}
        self.published: list[tuple[str, Any]] = []

    async def rpush(self, key: str, value: Any) -> int:
        if self.fail_push:
            self.fail_push -= 1
            raise redis.ConnectionError
        self.lists.setdefault(key, []).append(value)
        return 1

    async def lpush(self, key: str, value: Any) -> int:
        self.lists.setdefault(key, []).insert(0, value)
        return 1

    async def set(self, key: str, value: Any, **_options: Any) -> bool:
        self.values[key] = value
        return True

    async def publish(self, channel: str, value: Any) -> int:
        self.published.append((channel, value))
        return 0

    async def blpop(self, keys: list[str], **_options: Any) -> Any:
        if not self.popped:
            raise asyncio.CancelledError
        item = self.popped.pop(0)
        return None if item is None else (keys[0], item)

    def results(self) -> list[JobResult]:
        return [
            JobResult.model_validate_json(x) for x in self.lists.get(RESULTS_KEY, [])
        ]


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """Паузы между повторами в тестах не ждём, а запоминаем."""
    waits: list[float] = []
    real_sleep = asyncio.sleep

    async def sleep(seconds: float) -> None:
        waits.append(seconds)
        await real_sleep(0)

    monkeypatch.setattr("pg_generator.asyncio.sleep", sleep)
    return waits


def _raw(job: BaseModel) -> str:
    return JobEnvelope.model_validate({"job": job.model_dump()}).model_dump_json()


def _jobs() -> dict[str, Job]:
    return {
        "generate": GenerateJob(run_id="g", project_id="p", prompt="Итоги года"),
        "edit": EditJob(
            run_id="e", project_id="p", instruction="Сократи", deck=DECK, revision=3
        ),
        "export": ExportJob(
            run_id="x", project_id="p", deck=DECK, revision=4, format="pdf"
        ),
    }


@pytest.mark.asyncio
async def test_push_result_retries(no_sleep: list[float]) -> None:
    result = JobResult(kind="generate", run_id="r", project_id="p", ok=True)
    r = FakeRedis(fail_push=2)
    await pg_generator._push_result(r, result)  # type: ignore[arg-type]
    assert len(r.results()) == 1
    assert no_sleep == [1, 2]
    # Redis так и не ответил: итог потерян, но сервис не падает.
    r = FakeRedis(fail_push=pg_generator.RESULT_PUSH_ATTEMPTS)
    await pg_generator._push_result(r, result)  # type: ignore[arg-type]
    assert r.results() == []


def test_env_and_user_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PG_TEST_MISSING", raising=False)
    with pytest.raises(SystemExit, match="PG_TEST_MISSING"):
        pg_generator._env("PG_TEST_MISSING")
    assert pg_generator._env("PG_TEST_MISSING", "x") == "x"
    with pytest.raises(ValidationError) as caught:
        GenerateJob.model_validate({})
    assert pg_generator._user_error("generate", "r", caught.value) == (
        pg_generator.FAILED_MESSAGE
    )
    assert pg_generator._user_error("generate", "r", ValueError("Доклад пуст")) == (
        "Доклад пуст"
    )


@pytest.mark.asyncio
async def test_take_job_skips_bad_messages() -> None:
    r = FakeRedis()
    job = _jobs()["generate"]
    data = json.loads(_raw(job))
    data["job"]["contract_version"] = CONTRACT_VERSION - 1
    assert await pg_generator._take_job(r, json.dumps(data)) is None  # type: ignore[arg-type]
    assert await pg_generator._take_job(r, "не json") is None  # type: ignore[arg-type]
    taken = await pg_generator._take_job(r, _raw(job))  # type: ignore[arg-type]
    assert taken == job


@pytest.mark.asyncio
async def test_process_each_kind(monkeypatch: pytest.MonkeyPatch) -> None:
    async def generate(job: Job, _deps: Any, progress: Any) -> tuple[Deck, None]:
        await progress(1, "Читаю доклад", stages=["Чтение", "Слайды"])
        assert job.kind == "generate"
        return DECK, None

    async def edit(_job: Job, _deps: Any, _progress: Any) -> tuple[Deck, str]:
        return DECK, "Готово."

    async def export(_job: Job, _deps: Any, _progress: Any) -> str:
        return "projects/p/exports/x.pdf"

    monkeypatch.setattr(pipeline, "generate", generate)
    monkeypatch.setattr(pipeline, "edit", edit)
    monkeypatch.setattr(pipeline, "export", export)
    r = FakeRedis()
    for job in _jobs().values():
        await pg_generator._process(r, _raw(job), None)  # type: ignore[arg-type]
    generated, edited, exported = r.results()
    assert generated.ok
    assert generated.deck == DECK
    assert (edited.reply, edited.revision) == ("Готово.", 3)
    assert (exported.export_key, exported.export_format, exported.revision) == (
        "projects/p/exports/x.pdf",
        "pdf",
        4,
    )
    # Ход запуска: последнее состояние в ключе и событие в канале проекта.
    event = json.loads(r.values[run_key("g")])
    assert (event["stage"], event["message"], event["stages"]) == (
        1,
        "Читаю доклад",
        ["Чтение", "Слайды"],
    )
    assert r.published[0][0].endswith("p")


@pytest.mark.asyncio
async def test_process_failures(monkeypatch: pytest.MonkeyPatch) -> None:
    errors: list[BaseException] = [
        ValueError("В материалах нет текста"),
        LLMError("Модель не ответила"),
        KeyError("сбой"),
    ]

    async def failing(*_args: Any) -> Any:
        raise errors.pop(0)

    monkeypatch.setattr(pipeline, "generate", failing)
    r = FakeRedis()
    raw = _raw(_jobs()["generate"])
    for _ in range(3):
        await pg_generator._process(r, raw, None)  # type: ignore[arg-type]
    assert [x.error for x in r.results()] == [
        "В материалах нет текста",
        "Модель не ответила",
        pg_generator.FAILED_MESSAGE,
    ]
    assert not any(x.ok for x in r.results())


@pytest.mark.asyncio
async def test_process_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    started = asyncio.Event()

    async def slow(*_args: Any) -> Any:
        started.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(pipeline, "generate", slow)
    monkeypatch.setenv("GENERATOR_JOB_TIMEOUT", "0.05")
    r = FakeRedis()
    await pg_generator._process(r, _raw(_jobs()["generate"]), None)  # type: ignore[arg-type]
    assert started.is_set()
    assert r.results()[0].error == pg_generator.TIMEOUT_MESSAGE


def _llm_env(monkeypatch: pytest.MonkeyPatch, prefix: str) -> None:
    monkeypatch.setenv(f"{prefix}BASE_URL", "https://openrouter.ai/api/v1")
    monkeypatch.setenv(f"{prefix}API_KEY", "test-key")
    monkeypatch.setenv(f"{prefix}MODEL", "model")


def test_llm_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    _llm_env(monkeypatch, "LLM_")
    monkeypatch.setenv("OPENROUTER_PROXY_HOST", "127.0.0.1")
    monkeypatch.setenv("OPENROUTER_PROXY_PORT", "1080")
    made: list[dict[str, Any]] = []

    def make(name: str, **options: Any) -> str:
        made.append({"name": name, **options})
        return "llm"

    monkeypatch.setattr(pg_generator, "make_provider", make)
    assert pg_generator._llm("LLM_") == "llm"  # type: ignore[comparison-overlap]
    assert made[0]["name"] == "openai_compat"
    assert made[0]["proxy"] == "socks5h://127.0.0.1:1080"
    assert made[0]["api_key"] == "test-key"


class FakeStorage:
    endpoint = "http://s3"
    bucket = "presentations"

    async def ensure_bucket(self) -> None:
        return None


@pytest.mark.asyncio
async def test_serve_loop(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _llm_env(monkeypatch, "LLM_")
    _llm_env(monkeypatch, "LLM_FALLBACK_")
    monkeypatch.delenv("OPENROUTER_PROXY_HOST", raising=False)
    monkeypatch.setenv("GENERATOR_CONCURRENCY", "1")
    monkeypatch.setenv("TEMPLATE_PATH", str(render_pptx.TEMPLATE))
    raw = _raw(_jobs()["generate"])
    r = FakeRedis([None, raw])
    monkeypatch.setattr("pg_generator.redis.from_url", lambda *_a, **_k: r)
    monkeypatch.setattr(pg_generator.context, "require_key", lambda: None)
    monkeypatch.setattr("pg_generator.Storage.from_env", FakeStorage)
    processed: list[tuple[Any, pipeline.Deps]] = []

    async def process(_r: Any, item: Any, deps: pipeline.Deps) -> None:
        processed.append((item, deps))

    monkeypatch.setattr(pg_generator, "_process", process)
    with pytest.raises(asyncio.CancelledError):
        await pg_generator._serve()
    await asyncio.sleep(0)
    assert [item for item, _ in processed] == [raw]
    assert isinstance(processed[0][1].llm, FallbackProvider)
    assert r.lists.get(JOBS_KEY) is None

    monkeypatch.setenv("TEMPLATE_PATH", str(tmp_path / "нет.pptx"))
    with pytest.raises(SystemExit, match="Не найден шаблон"):
        await pg_generator._serve()


def test_main_runs_service(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: list[str] = []

    def run(coro: Any) -> None:
        ran.append(coro.__name__)
        coro.close()

    monkeypatch.setattr("pg_generator.asyncio.run", run)
    pg_generator.main()
    assert ran == ["_serve"]
