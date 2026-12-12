"""Голосовой ввод: запись из браузера в текст через OpenAI-совместимый Whisper.

Ключ сервиса распознавания остаётся на сервере: браузер шлёт запись в api,
api — в STT_URL. Документация: .claude/docs/voice-input.md.
"""

import logging
import os
from http import HTTPStatus

import httpx

log = logging.getLogger("api.speech")

DEFAULT_MODEL = "openai/whisper-large-v3-turbo"
# Транспорт httpx; тесты подменяют его на httpx.MockTransport.
transport: httpx.AsyncBaseTransport | None = None

TRY_AGAIN = "Не получилось распознать запись. Попробуйте ещё раз."


class SpeechError(Exception):
    """Ошибка распознавания; текст понятен пользователю."""


def configured() -> bool:
    """Заданы ли адрес и ключ сервиса распознавания."""
    return bool(os.environ.get("STT_URL") and os.environ.get("STT_API_KEY"))


async def transcribe(data: bytes, filename: str, content_type: str) -> str:
    """Текст записи на русском; пустая строка — речи в записи нет."""
    if not configured():
        msg = "Голосовой ввод сейчас недоступен. Напечатайте текст."
        raise SpeechError(msg)
    try:
        async with httpx.AsyncClient(
            transport=transport, timeout=httpx.Timeout(15, read=120)
        ) as http:
            resp = await http.post(
                os.environ["STT_URL"],
                headers={"Authorization": f"Bearer {os.environ['STT_API_KEY']}"},
                data={
                    "model": os.environ.get("STT_MODEL") or DEFAULT_MODEL,
                    "language": "ru",
                },
                files={"file": (filename, data, content_type)},
            )
    except httpx.HTTPError as e:
        log.warning("Сервис распознавания недоступен: %s", e)
        raise SpeechError(TRY_AGAIN) from e
    if resp.status_code >= HTTPStatus.BAD_REQUEST:
        log.warning("Распознавание: %s %s", resp.status_code, resp.text[:300])
        raise SpeechError(TRY_AGAIN)
    try:
        text = resp.json()["text"]
    except (ValueError, KeyError, TypeError) as e:
        raise SpeechError(TRY_AGAIN) from e
    return str(text).strip()
