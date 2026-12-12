"""Восстановление генерации при исчерпании лимита ответа."""

import json
from typing import Any

import httpx
import pytest
from pg_generator import composer, privacy
from pg_generator.llm import ContentFilterError, OpenAICompatProvider, OutputLimitError


def _provider(
    monkeypatch: pytest.MonkeyPatch, responses: list[str]
) -> tuple[OpenAICompatProvider, list[dict[str, Any]]]:
    requests: list[dict[str, Any]] = []

    async def post(
        _client: httpx.AsyncClient, _url: str, **kwargs: Any
    ) -> httpx.Response:
        requests.append(kwargs["json"])
        content = responses.pop(0)
        finish = "stop" if content.startswith("{") else content
        choice = {"message": {"content": content}, "finish_reason": finish}
        return httpx.Response(200, json={"choices": [choice]})

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    return OpenAICompatProvider("https://example.test", "", "model"), requests


def _answer(title: str) -> str:
    slide = {"kind": "statement", "title": "Сохраняем природу", "items": []}
    return json.dumps({"title": title, "slides": [slide], "missing": ""})


async def _generate(provider: OpenAICompatProvider) -> tuple[str, int, list[str]]:
    source = composer.Source("Сохраняем природу", {}, privacy.PiiMap())
    title, slides, warnings = await composer.generate(
        provider, "grounded", "", 8, source
    )
    return title, len(slides), warnings


@pytest.mark.asyncio
async def test_length_retries_once_with_more_room(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, calls = _provider(monkeypatch, ["length", _answer("Природа")])
    assert await _generate(provider) == ("Природа", 1, [])
    first, retry = calls
    assert 22000 < first["max_completion_tokens"] < retry["max_completion_tokens"]
    assert first["messages"][0] != retry["messages"][0]
    assert first["messages"][1:] == retry["messages"][1:]


@pytest.mark.asyncio
async def test_second_length_stops(monkeypatch: pytest.MonkeyPatch) -> None:
    provider, calls = _provider(monkeypatch, ["length", "length"])
    with pytest.raises(OutputLimitError):
        await _generate(provider)
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_length_during_fix_keeps_checked_slides(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, calls = _provider(monkeypatch, [_answer("{F-999}"), "length"])
    title, count, warnings = await _generate(provider)
    assert count == 1
    assert not title
    assert warnings
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_filter_is_not_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    provider, calls = _provider(monkeypatch, ["content_filter"])
    with pytest.raises(ContentFilterError):
        await _generate(provider)
    assert len(calls) == 1
