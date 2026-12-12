"""Запасной провайдер LLM и заголовки запроса."""

import json
from typing import Any

import httpx
import pytest
from pg_generator.llm import (
    ContentFilterError,
    FallbackProvider,
    LLMError,
    OpenAICompatProvider,
)

_SCHEMA: dict[str, Any] = {"type": "object"}
_MESSAGES = [{"role": "user", "content": "привет"}]


def _mock(
    monkeypatch: pytest.MonkeyPatch, answers: dict[str, tuple[int, str]]
) -> list[tuple[str, dict[str, str]]]:
    """Ответы по адресу API: код и finish_reason (stop — с JSON-ответом)."""
    calls: list[tuple[str, dict[str, str]]] = []

    async def post(
        _client: httpx.AsyncClient, url: str, **kwargs: Any
    ) -> httpx.Response:
        calls.append((url, kwargs["headers"]))
        status, finish = answers[url.split("/")[2]]
        content = json.dumps({"ok": url}) if finish == "stop" else ""
        choice = {"message": {"content": content}, "finish_reason": finish}
        return httpx.Response(status, json={"choices": [choice]})

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    return calls


def _pair() -> FallbackProvider:
    return FallbackProvider(
        OpenAICompatProvider("https://main.test", "k1", "m"),
        OpenAICompatProvider(
            "https://backup.test",
            "k2",
            "m",
            user_agent="omp/19.4.9",
            session_header="x-opencode-session",
        ),
    )


@pytest.mark.asyncio
async def test_backup_answers_when_main_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _mock(monkeypatch, {"main.test": (402, ""), "backup.test": (200, "stop")})
    result = await _pair().complete_json(_MESSAGES, _SCHEMA, "x")
    assert result == {"ok": "https://backup.test/chat/completions"}
    main_headers, backup_headers = calls[0][1], calls[1][1]
    assert main_headers == {"Authorization": "Bearer k1"}
    assert backup_headers["Authorization"] == "Bearer k2"
    assert backup_headers["User-Agent"] == "omp/19.4.9"
    assert backup_headers["x-opencode-session"]


@pytest.mark.asyncio
async def test_main_answer_skips_backup(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _mock(monkeypatch, {"main.test": (200, "stop")})
    await _pair().complete_json(_MESSAGES, _SCHEMA, "x")
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_filter_is_not_sent_to_backup(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _mock(monkeypatch, {"main.test": (200, "content_filter")})
    with pytest.raises(ContentFilterError):
        await _pair().complete_json(_MESSAGES, _SCHEMA, "x")
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_both_fail(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock(monkeypatch, {"main.test": (401, ""), "backup.test": (401, "")})
    with pytest.raises(LLMError):
        await _pair().complete_json(_MESSAGES, _SCHEMA, "x")


@pytest.mark.asyncio
async def test_reasoning_effort_in_body(monkeypatch: pytest.MonkeyPatch) -> None:
    bodies: list[dict[str, Any]] = []

    async def post(
        _client: httpx.AsyncClient, _url: str, **kwargs: Any
    ) -> httpx.Response:
        bodies.append(kwargs["json"])
        choice = {"message": {"content": "{}"}, "finish_reason": "stop"}
        return httpx.Response(200, json={"choices": [choice]})

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    for effort in ("low", ""):
        provider = OpenAICompatProvider(
            "https://x.test", "k", "m", reasoning_effort=effort
        )
        await provider.complete_json(_MESSAGES, _SCHEMA, "x")
    assert bodies[0]["reasoning_effort"] == "low"
    assert "reasoning_effort" not in bodies[1]
