"""Доступ к LLM через реестр провайдеров.

На старте один провайдер — OpenAI-совместимый API
(GigaChat в Cloud.ru Foundation Models). Новый провайдер — ещё один класс
с @register_provider и строка LLM_PROVIDER в .env.
"""

import asyncio
import json
import logging
from collections.abc import Callable
from http import HTTPStatus
from typing import Any, Protocol

import httpx

log = logging.getLogger(__name__)


class LLMProvider(Protocol):
    """Провайдер LLM: ответ строго по JSON-схеме."""

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int = ...,
    ) -> dict[str, Any]:
        """Ответ модели на диалог messages в виде объекта по схеме schema.

        max_tokens — предел длины ответа вместе с рассуждением модели.
        """
        ...

    async def blocked(self, text: str) -> bool:
        """Отказывается ли модель обрабатывать текст (фильтр тем у провайдера)."""
        ...


_PROVIDERS: dict[str, Callable[..., LLMProvider]] = {}

# Повторяем запрос при перегрузке и сбоях на стороне провайдера.
_RETRY_LIMIT = 3
# Пауза перед повтором растёт: 2, 4 секунды — перегруженный провайдер успевает
# освободиться, а общий срок задания (GENERATOR_JOB_TIMEOUT) не съедается.
_BACKOFF_SECONDS = 2.0
# Предел ответа по умолчанию. GigaChat-4 рассуждает перед ответом, и
# рассуждение входит в этот предел: на 10 слайдов уходит от 6 до 11 тыс. токенов.
DEFAULT_MAX_TOKENS = 12000
# Таймаут одного запроса: модель пишет около 100 токенов в секунду, длинный
# ответ с рассуждением (до 36 тыс. токенов) идёт до 6 минут.
DEFAULT_TIMEOUT = 600.0


async def _pause(attempt: int) -> None:
    if attempt + 1 < _RETRY_LIMIT:
        await asyncio.sleep(_BACKOFF_SECONDS * 2**attempt)


def register_provider[T: LLMProvider](name: str) -> Callable[[type[T]], type[T]]:
    """Декоратор: класс провайдера доступен под именем name в LLM_PROVIDER."""

    def deco(cls: type[T]) -> type[T]:
        _PROVIDERS[name] = cls
        return cls

    return deco


def make_provider(name: str, **settings: str) -> LLMProvider:
    """Провайдер по имени из LLM_PROVIDER с настройками из окружения."""
    if name not in _PROVIDERS:
        msg = f"Неизвестный LLM_PROVIDER={name}; доступны: {', '.join(_PROVIDERS)}"
        raise ValueError(msg)
    return _PROVIDERS[name](**settings)


class LLMError(RuntimeError):
    """Ошибка LLM, текст которой можно показать пользователю."""


class OutputLimitError(LLMError):
    """Модель исчерпала лимит ответа до окончания JSON."""


class ContentFilterError(LLMError):
    """Провайдер отказался обрабатывать запрос из-за фильтра тем.

    Повтор того же запроса даёт тот же отказ, поэтому не повторяем.
    """

    def __init__(self) -> None:
        """Сообщение для пользователя."""
        super().__init__(
            "Нейросеть отказалась обрабатывать запрос: в тексте есть темы, "
            "которые она не обсуждает. Уберите из просьбы или доклада "
            "политические и военные темы и попробуйте ещё раз."
        )


# finish_reason, с которым провайдер (GigaChat) отказывает по теме запроса.
CONTENT_FILTER = "content_filter"


def _unfence(content: str) -> str:
    """Содержимое первого блока ```…``` (с меткой json или без), если он есть."""
    start = content.find("```")
    end = content.find("```", start + 3) if start != -1 else -1
    if end == -1:
        return content
    return content[start + 3 : end].removeprefix("json")


def _parse_json(content: str) -> dict[str, Any]:
    """Объект JSON из ответа модели: без markdown-ограждения и текста вокруг."""
    content = _unfence(content.strip())
    start, end = content.find("{"), content.rfind("}")
    if start == -1 or end == -1:
        msg = "Модель вернула ответ не в формате JSON"
        raise LLMError(msg)
    data = json.loads(content[start : end + 1])
    if not isinstance(data, dict):
        msg = "Модель вернула ответ не в формате JSON"
        raise LLMError(msg)
    return data


@register_provider("openai_compat")
class OpenAICompatProvider:
    """Любой OpenAI-совместимый Chat Completions API со structured output."""

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = DEFAULT_TIMEOUT,
    ) -> None:
        """Адрес API, ключ, модель и таймаут запроса в секундах."""
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.timeout = timeout

    async def blocked(self, text: str) -> bool:
        """Короткий запрос с текстом: ответ в один токен, важен только отказ.

        Фильтр провайдера проверяет вход до генерации и отвечает за секунду,
        поэтому пробы дешевле полного запроса.
        """
        body = {
            "model": self.model,
            "messages": [{"role": "user", "content": f"Ответь «да».\n\n{text}"}],
            "max_completion_tokens": 1,
        }
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            for attempt in range(_RETRY_LIMIT):
                try:
                    resp = await client.post(
                        f"{self.base_url}/chat/completions",
                        headers={"Authorization": f"Bearer {self.api_key}"},
                        json=body,
                    )
                except httpx.TransportError as e:
                    log.warning("Проба LLM не удалась (попытка %s): %s", attempt + 1, e)
                    await _pause(attempt)
                    continue
                if resp.status_code != HTTPStatus.OK:
                    log.warning("Проба LLM: ответ %s", resp.status_code)
                    await _pause(attempt)
                    continue
                choice = resp.json()["choices"][0]
                return bool(choice.get("finish_reason") == CONTENT_FILTER)
        # Проба не удалась — не мешаем генерации: отказ, если он есть,
        # придёт в основном запросе.
        return False

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int = DEFAULT_MAX_TOKENS,
    ) -> dict[str, Any]:
        """Запрос с повторами при сбоях сети, перегрузке и ответе не по схеме."""
        body = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.2,
            # Предел длины ответа. max_tokens провайдер (Cloud.ru) вместе с
            # json_schema не соблюдает, и зациклившаяся модель писала до 40 тыс.
            # токенов за несколько минут; max_completion_tokens соблюдается.
            "max_completion_tokens": max_tokens,
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": name, "strict": True, "schema": schema},
            },
        }
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            for attempt in range(_RETRY_LIMIT):
                try:
                    resp = await client.post(
                        f"{self.base_url}/chat/completions",
                        headers={"Authorization": f"Bearer {self.api_key}"},
                        json=body,
                    )
                except httpx.TimeoutException as e:
                    # Модель молчала дольше self.timeout: повтор занял бы столько
                    # же, а задание ограничено по времени.
                    log.warning("LLM не ответила за %s с: %s", self.timeout, e)
                    msg = (
                        "Нейросеть отвечает слишком долго. "
                        "Попробуйте ещё раз чуть позже."
                    )
                    raise LLMError(msg) from e
                except httpx.TransportError as e:
                    log.warning("LLM недоступна (попытка %s): %s", attempt + 1, e)
                    await _pause(attempt)
                    continue
                if (
                    resp.status_code == HTTPStatus.TOO_MANY_REQUESTS
                    or resp.status_code >= HTTPStatus.INTERNAL_SERVER_ERROR
                ):
                    log.warning(
                        "LLM ответила %s (попытка %s)", resp.status_code, attempt + 1
                    )
                    await _pause(attempt)
                    continue
                if resp.status_code != HTTPStatus.OK:
                    log.error("LLM ответила %s: %s", resp.status_code, resp.text[:300])
                    msg = (
                        f"Нейросеть ответила ошибкой ({resp.status_code}). "
                        "Попробуйте через минуту."
                    )
                    raise LLMError(msg)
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
                if choice.get("finish_reason") == CONTENT_FILTER:
                    raise ContentFilterError
                if choice.get("finish_reason") == "length":
                    # Изменить бюджет и инструкцию может только вызывающий код.
                    msg = (
                        "Ответ получился слишком длинным. Попросите меньше слайдов "
                        "или сократите материалы."
                    )
                    raise OutputLimitError(msg)
                try:
                    return _parse_json(content)
                except (LLMError, json.JSONDecodeError):
                    # Модель изредка отвечает не по схеме (пустой ответ, обрыв,
                    # текст вместо JSON) — пробуем ещё раз.
                    log.warning(
                        "Ответ не разобран как JSON (попытка %s): %r",
                        attempt + 1,
                        content[:300],
                    )
                    continue
        msg = "Попробуйте ещё раз или сформулируйте просьбу иначе."
        raise LLMError(msg)
