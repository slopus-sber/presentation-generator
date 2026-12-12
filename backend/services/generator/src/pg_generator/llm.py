"""Доступ к LLM через реестр провайдеров.

На старте один провайдер — OpenAI-совместимый API (GigaChat в Cloud.ru Foundation Models).
Новый провайдер — ещё один класс с @register_provider и строка LLM_PROVIDER в .env.
"""

import asyncio
import json
import logging
import re
from typing import Any, Protocol

import httpx

log = logging.getLogger(__name__)


class LLMProvider(Protocol):
    async def complete_json(self, messages: list[dict[str, str]], schema: dict[str, Any], name: str) -> dict[str, Any]: ...


_PROVIDERS: dict[str, type] = {}


def register_provider(name: str):
    def deco(cls: type) -> type:
        _PROVIDERS[name] = cls
        return cls

    return deco


def make_provider(name: str, **settings: Any) -> LLMProvider:
    if name not in _PROVIDERS:
        raise ValueError(f"Неизвестный LLM_PROVIDER={name}; доступны: {', '.join(_PROVIDERS)}")
    return _PROVIDERS[name](**settings)


class LLMError(RuntimeError):
    pass


def _parse_json(content: str) -> dict[str, Any]:
    content = content.strip()
    fenced = re.search(r"```(?:json)?\s*(.*?)```", content, re.S)
    if fenced:
        content = fenced.group(1)
    start, end = content.find("{"), content.rfind("}")
    if start == -1 or end == -1:
        raise LLMError("Модель вернула ответ не в формате JSON")
    return json.loads(content[start : end + 1])


@register_provider("openai_compat")
class OpenAICompatProvider:
    """Любой OpenAI-совместимый Chat Completions API со structured output (json_schema)."""

    def __init__(self, base_url: str, api_key: str, model: str, timeout: float = 480.0):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.timeout = timeout

    async def complete_json(self, messages: list[dict[str, str]], schema: dict[str, Any], name: str) -> dict[str, Any]:
        body = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.2,
            "max_tokens": 12000,
            "response_format": {"type": "json_schema", "json_schema": {"name": name, "strict": True, "schema": schema}},
        }
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            for attempt in range(3):
                try:
                    resp = await client.post(
                        f"{self.base_url}/chat/completions",
                        headers={"Authorization": f"Bearer {self.api_key}"},
                        json=body,
                    )
                except httpx.TimeoutException as e:
                    # Модель не ответила за self.timeout: повтор занял бы столько же, а задание ограничено 25 минутами.
                    log.warning("LLM не ответила за %s с: %s", self.timeout, e)
                    raise LLMError("Нейросеть отвечает слишком долго. Попробуйте ещё раз чуть позже.") from e
                except httpx.TransportError as e:
                    log.warning("LLM недоступна (попытка %s): %s", attempt + 1, e)
                    await asyncio.sleep(2**attempt)
                    continue
                if resp.status_code == 429 or resp.status_code >= 500:
                    log.warning("LLM ответила %s (попытка %s)", resp.status_code, attempt + 1)
                    await asyncio.sleep(2 ** (attempt + 1))
                    continue
                if resp.status_code != 200:
                    log.error("LLM ответила %s: %s", resp.status_code, resp.text[:300])
                    raise LLMError(f"Нейросеть ответила ошибкой ({resp.status_code}). Попробуйте через минуту.")
                data = resp.json()
                usage = data.get("usage", {})
                choice = data["choices"][0]
                log.info(
                    "LLM: %s токенов на входе, %s на выходе, finish=%s",
                    usage.get("prompt_tokens"),
                    usage.get("completion_tokens"),
                    choice.get("finish_reason"),
                )
                content = choice["message"].get("content") or ""
                try:
                    return _parse_json(content)
                except (LLMError, json.JSONDecodeError):
                    # Модель изредка отвечает не по схеме (пустой ответ, обрыв, текст вместо JSON) — пробуем ещё раз.
                    log.warning("Ответ не разобран как JSON (попытка %s): %r", attempt + 1, content[:300])
                    continue
        raise LLMError("Попробуйте ещё раз или сформулируйте просьбу иначе.")
