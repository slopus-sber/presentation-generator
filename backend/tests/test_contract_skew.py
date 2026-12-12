"""Старый и новый экземпляры при обновлении: чужие сообщения не теряются."""

import asyncio
import json
from typing import Any

import pg_generator
import pytest
from pg_api import bus, results
from pg_core.models import CONTRACT_VERSION, GenerateJob, JobEnvelope, JobResult
from pg_core.queue import JOBS_KEY, RESULTS_KEY, from_newer_contract


def _job(version: int) -> str:
    job = GenerateJob(run_id="r1", project_id="p1", prompt="Итоги года")
    data = json.loads(JobEnvelope(job=job).model_dump_json())
    data["job"]["contract_version"] = version
    return json.dumps(data)


def _result(version: int) -> str:
    res = JobResult(kind="generate", run_id="r1", project_id="p1", ok=False)
    return res.model_copy(update={"contract_version": version}).model_dump_json()


def test_from_newer_contract() -> None:
    assert from_newer_contract(_job(CONTRACT_VERSION + 1))
    assert from_newer_contract(_result(CONTRACT_VERSION + 1).encode())
    assert not from_newer_contract(_job(CONTRACT_VERSION))
    assert not from_newer_contract(_job(CONTRACT_VERSION - 1))
    assert not from_newer_contract(_result(CONTRACT_VERSION))
    assert not from_newer_contract("не json")
    assert not from_newer_contract("[1]")
    assert not from_newer_contract('{"job": {"contract_version": "9"}}')


class FakeRedis:
    def __init__(self, popped: list[str]) -> None:
        self.popped = popped
        self.pushed: list[tuple[str, Any]] = []

    async def lpush(self, key: str, value: Any) -> None:
        self.pushed.append((key, value))

    async def rpush(self, key: str, value: Any) -> None:
        self.pushed.append((key, value))

    async def blpop(self, keys: list[str], **_: int) -> tuple[str, str]:
        if not self.popped:
            raise asyncio.CancelledError
        return keys[0], self.popped.pop(0)


def test_generator_returns_newer_job_to_queue(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pg_generator, "FOREIGN_RETRY_SECONDS", 0)
    r = FakeRedis([])
    raw = _job(CONTRACT_VERSION + 1)
    asyncio.run(pg_generator._process(r, raw, None))  # type: ignore[arg-type]  # FakeRedis и пустые deps: задание не выполняется
    assert r.pushed == [(JOBS_KEY, raw)]


def test_generator_drops_older_job(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pg_generator, "FOREIGN_RETRY_SECONDS", 0)
    r = FakeRedis([])
    asyncio.run(pg_generator._process(r, _job(CONTRACT_VERSION - 1), None))  # type: ignore[arg-type]  # FakeRedis и пустые deps: задание не выполняется
    assert r.pushed == []


def test_api_returns_newer_result_and_handles_own(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    newer, own = _result(CONTRACT_VERSION + 1), _result(CONTRACT_VERSION)
    r = FakeRedis([newer, own])
    handled: list[JobResult] = []

    async def handle(res: JobResult) -> None:
        handled.append(res)

    monkeypatch.setattr(bus, "r", r)
    monkeypatch.setattr(results, "handle", handle)
    monkeypatch.setattr(results, "FOREIGN_RETRY_SECONDS", 0)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(results.consume())
    assert r.pushed == [(RESULTS_KEY, newer)]
    assert [h.contract_version for h in handled] == [CONTRACT_VERSION]
