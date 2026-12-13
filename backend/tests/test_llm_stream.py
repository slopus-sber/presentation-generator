"""Разбор ответа модели: поток SSE, JSON в ограждении, выбор провайдера."""

import json

import pytest
from pg_generator import llm


def _line(chunk: object) -> str:
    return f"data: {json.dumps(chunk)}"


def test_stream_delta_reads_text_finish_and_usage() -> None:
    chunk = {
        "choices": [{"delta": {"content": "Итоги"}, "finish_reason": "stop"}],
        "usage": {"total_tokens": 12},
    }
    assert llm._stream_delta(_line(chunk)) == ("Итоги", "stop", {"total_tokens": 12})
    # Кусок только с расходом токенов — без текста и причины остановки.
    assert llm._stream_delta(_line({"usage": {"total_tokens": 3}})) == (
        "",
        None,
        {"total_tokens": 3},
    )
    assert llm._stream_delta(_line({"choices": [{"delta": {}}]})) == ("", None, {})


@pytest.mark.parametrize(
    "line",
    ["", ": keep-alive", "event: ping", "data: [DONE]", "data:", "data: [1, 2]"],
)
def test_stream_delta_skips_service_lines(line: str) -> None:
    assert llm._stream_delta(line) is None


def test_stream_delta_logs_provider_error(caplog: pytest.LogCaptureFixture) -> None:
    assert llm._stream_delta(_line({"error": {"message": "перегружено"}})) is None
    assert "перегружено" in caplog.text


def test_parse_json_from_fenced_answer() -> None:
    assert llm._parse_json('Вот ответ:\n```json\n{"a": 1}\n```') == {"a": 1}
    assert llm._parse_json('текст {"a": [1]} хвост') == {"a": [1]}
    for bad in ("без json", "[1, 2]"):
        with pytest.raises(llm.LLMError, match="не в формате JSON"):
            llm._parse_json(bad)


def test_make_provider_unknown_name() -> None:
    with pytest.raises(ValueError, match="Неизвестный LLM_PROVIDER=nope"):
        llm.make_provider("nope")


@pytest.mark.asyncio
async def test_feed_survives_broken_draft(caplog: pytest.LogCaptureFixture) -> None:
    async def broken(_text: str) -> None:
        raise RuntimeError

    await llm._feed(broken, "черновик")
    assert "Не удалось показать черновик" in caplog.text
