"""Доступ к LLM через реестр провайдеров.

На старте один провайдер — OpenAI-совместимый API
(GigaChat в Cloud.ru Foundation Models). Новый провайдер — ещё один класс
с @register_provider и строка LLM_PROVIDER в .env.
"""

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from http import HTTPStatus
from typing import Any, Protocol

import httpx

log = logging.getLogger(__name__)

# Получает весь текст ответа, написанный моделью к этому моменту.
TextSink = Callable[[str], Awaitable[None]]


class LLMProvider(Protocol):
    """Провайдер LLM: ответ строго по JSON-схеме."""

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int = ...,
        on_text: TextSink | None = None,
    ) -> dict[str, Any]:
        """Ответ модели на диалог messages в виде объекта по схеме schema.

        max_tokens — предел длины ответа вместе с рассуждением модели.
        on_text — получает текст ответа по мере того, как модель его пишет
        (для черновика на экране); провайдер без потокового режима может
        не вызывать его вовсе.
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


@dataclass
class _Reply:
    """Ответ API: код, текст ответа модели, причина остановки, расход токенов."""

    status: int
    content: str = ""
    finish: str | None = None
    usage: dict[str, Any] = field(default_factory=dict)
    # Тело ответа с ошибкой — для журнала.
    error: str = ""


async def _feed(on_text: TextSink, text: str) -> None:
    """Черновик — только показ: его сбой не должен ломать генерацию."""
    try:
        await on_text(text)
    # pylint: disable-next=broad-exception-caught
    except Exception:
        log.warning("Не удалось показать черновик ответа", exc_info=True)


def _stream_delta(line: str) -> tuple[str, str | None, dict[str, Any]] | None:
    """Кусок текста, причина остановки и расход токенов из строки SSE."""
    if not line.startswith("data:"):
        return None
    data = line[len("data:") :].strip()
    if not data or data == "[DONE]":
        return None
    chunk = json.loads(data)
    if not isinstance(chunk, dict):
        return None
    if "error" in chunk:
        # Провайдер оборвал поток ошибкой: ответ не дописан, повтор решит
        # complete_json; причину — в журнал.
        log.warning("LLM прислала ошибку в потоке: %s", str(chunk["error"])[:300])
        return None
    usage = chunk.get("usage") or {}
    choices = chunk.get("choices") or []
    if not choices:
        return "", None, usage
    choice = choices[0]
    delta = choice.get("delta") or {}
    return delta.get("content") or "", choice.get("finish_reason"), usage


@register_provider("openai_compat")
class OpenAICompatProvider:
    """Любой OpenAI-совместимый Chat Completions API со structured output."""

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = DEFAULT_TIMEOUT,
        stream: str = "1",
    ) -> None:
        """Адрес API, ключ, модель, таймаут запроса в секундах.

        stream — «0» выключает потоковый режим (LLM_STREAM): тогда черновик
        слайдов во время генерации не показывается.
        """
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.timeout = timeout
        self.stream = stream.strip().lower() not in {"0", "false", "no", ""}

    async def _post(
        self, client: httpx.AsyncClient, body: dict[str, Any], on_text: TextSink | None
    ) -> _Reply:
        """Запрос к Chat Completions; с on_text — потоком, с черновиком по ходу."""
        url = f"{self.base_url}/chat/completions"
        headers = {"Authorization": f"Bearer {self.api_key}"}
        if on_text is None or not self.stream:
            resp = await client.post(url, headers=headers, json=body)
            if resp.status_code != HTTPStatus.OK:
                return _Reply(resp.status_code, error=resp.text[:300])
            data = resp.json()
            choice = data["choices"][0]
            return _Reply(
                HTTPStatus.OK,
                choice["message"].get("content") or "",
                choice.get("finish_reason"),
                data.get("usage") or {},
            )
        body = {**body, "stream": True, "stream_options": {"include_usage": True}}
        async with client.stream("POST", url, headers=headers, json=body) as resp:
            if resp.status_code != HTTPStatus.OK:
                await resp.aread()
                return _Reply(resp.status_code, error=resp.text[:300])
            reply = _Reply(HTTPStatus.OK)
            parts: list[str] = []
            async for line in resp.aiter_lines():
                try:
                    delta = _stream_delta(line)
                except json.JSONDecodeError:
                    log.warning("Строка потока не разобрана: %r", line[:200])
                    continue
                if delta is None:
                    continue
                text, finish, usage = delta
                reply.finish = finish or reply.finish
                reply.usage = usage or reply.usage
                if text:
                    parts.append(text)
                    await _feed(on_text, "".join(parts))
            reply.content = "".join(parts)
            return reply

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
        on_text: TextSink | None = None,
    ) -> dict[str, Any]:
        """Запрос с повторами при сбоях сети, перегрузке и ответе не по схеме.

        С on_text ответ идёт потоком: on_text получает написанный текст.
        """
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
                    reply = await self._post(client, body, on_text)
                    if (
                        reply.status == HTTPStatus.BAD_REQUEST
                        and on_text is not None
                        and self.stream
                    ):
                        # Провайдер не принял потоковый запрос: без потока
                        # черновика не будет, но генерация пройдёт.
                        log.warning("LLM не приняла поток: %s", reply.error)
                        reply = await self._post(client, body, None)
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
                    reply.status == HTTPStatus.TOO_MANY_REQUESTS
                    or reply.status >= HTTPStatus.INTERNAL_SERVER_ERROR
                ):
                    log.warning(
                        "LLM ответила %s (попытка %s)", reply.status, attempt + 1
                    )
                    await _pause(attempt)
                    continue
                if reply.status != HTTPStatus.OK:
                    log.error("LLM ответила %s: %s", reply.status, reply.error)
                    msg = (
                        f"Нейросеть ответила ошибкой ({reply.status}). "
                        "Попробуйте через минуту."
                    )
                    raise LLMError(msg)
                log.info(
                    "LLM: %s токенов на входе, %s на выходе, finish=%s",
                    reply.usage.get("prompt_tokens"),
                    reply.usage.get("completion_tokens"),
                    reply.finish,
                )
                content = reply.content
                if reply.finish == CONTENT_FILTER:
                    raise ContentFilterError
                if reply.finish == "length":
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
