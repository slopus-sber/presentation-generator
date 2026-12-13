"""Доступ к LLM через реестр провайдеров.

Провайдер — OpenAI-совместимый API: DeepSeek через OpenRouter, запасной —
тот же DeepSeek через opencode-go (FallbackProvider). Новый провайдер — ещё
один класс с @register_provider и строка LLM_PROVIDER в .env.
"""

import asyncio
import json
import logging
import uuid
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


_PROVIDERS: dict[str, Callable[..., LLMProvider]] = {}

# Повторяем запрос при перегрузке и сбоях на стороне провайдера.
_RETRY_LIMIT = 3
# Пауза перед повтором растёт: 2, 4 секунды — перегруженный провайдер успевает
# освободиться, а общий срок задания (GENERATOR_JOB_TIMEOUT) не съедается.
_BACKOFF_SECONDS = 2.0
# Предел ответа по умолчанию. Модель рассуждает перед ответом, и
# рассуждение входит в этот предел.
DEFAULT_MAX_TOKENS = 12000
# Таймаут одного запроса: длинный ответ с рассуждением идёт несколько минут.
DEFAULT_TIMEOUT = 600.0
# Хост, запросы к которому идут через SOCKS-прокси OPENROUTER_PROXY_*.
PROXIED_HOST = "openrouter.ai"
_MAX_PORT = 65535


def socks_proxy(base_url: str, host: str, port: str) -> str:
    """Адрес SOCKS5-прокси для base_url; пустая строка — без прокси.

    Прокси включается, только когда заданы и хост, и порт, а base_url ведёт
    на openrouter.ai: запасной провайдер ходит напрямую. socks5h — имя
    openrouter.ai разрешает сам прокси, а не локальный DNS.
    """
    host, port = host.strip(), port.strip()
    if not host or not port or httpx.URL(base_url).host != PROXIED_HOST:
        return ""
    if not port.isdigit() or not 0 < int(port) <= _MAX_PORT:
        msg = f"OPENROUTER_PROXY_PORT должен быть числом от 1 до {_MAX_PORT}: {port!r}"
        raise ValueError(msg)
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    return f"socks5h://{host}:{port}"


async def _pause(attempt: int) -> None:
    """Пауза перед повтором запроса; перед последней попыткой не ждём."""
    if attempt + 1 < _RETRY_LIMIT:
        await asyncio.sleep(_BACKOFF_SECONDS * 2**attempt)


def register_provider[T: LLMProvider](name: str) -> Callable[[type[T]], type[T]]:
    """Декоратор: класс провайдера доступен под именем name в LLM_PROVIDER."""

    def deco(cls: type[T]) -> type[T]:
        """Регистрирует класс провайдера под именем name."""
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
            "Ассистент не может работать с этим текстом: в нём есть "
            "политические или военные темы. Уберите их из просьбы или доклада "
            "и попробуйте ещё раз."
        )


# finish_reason, с которым провайдер отказывает по теме запроса.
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


@dataclass(slots=True)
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


def _stream_chunk(line: str) -> dict[str, Any] | None:
    """JSON-кусок из строки SSE; служебная строка, конец потока или ошибка — None."""
    data = line.removeprefix("data:").strip() if line.startswith("data:") else ""
    chunk = json.loads(data) if data and data != "[DONE]" else None
    if isinstance(chunk, dict) and "error" in chunk:
        # Провайдер оборвал поток ошибкой: ответ не дописан, повтор решит
        # complete_json; причину — в журнал.
        log.warning("LLM прислала ошибку в потоке: %s", str(chunk["error"])[:300])
        chunk = None
    return chunk if isinstance(chunk, dict) else None


def _stream_delta(line: str) -> tuple[str, str | None, dict[str, Any]] | None:
    """Кусок текста, причина остановки и расход токенов из строки SSE."""
    chunk = _stream_chunk(line)
    if chunk is None:
        return None
    usage = chunk.get("usage") or {}
    choices = chunk.get("choices") or []
    choice = choices[0] if choices else {}
    delta = choice.get("delta") or {}
    return delta.get("content") or "", choice.get("finish_reason"), usage


async def _post_plain(
    client: httpx.AsyncClient, url: str, body: dict[str, Any], headers: dict[str, str]
) -> _Reply:
    """Запрос без потока: ответ целиком."""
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


async def _read_stream(resp: httpx.Response, on_text: TextSink) -> _Reply:
    """Ответ из потока SSE; черновик уходит в on_text по мере прихода."""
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


def _check_reply(reply: _Reply) -> None:
    """Ошибка, которую повтор не исправит: отказ сервиса, фильтр, обрыв по длине."""
    if reply.status != HTTPStatus.OK:
        log.error("LLM ответила %s: %s", reply.status, reply.error)
        msg = "Сервис временно недоступен. Попробуйте через минуту."
        raise LLMError(msg)
    log.info(
        "LLM: %s токенов на входе, %s на выходе, finish=%s",
        reply.usage.get("prompt_tokens"),
        reply.usage.get("completion_tokens"),
        reply.finish,
    )
    if reply.finish == CONTENT_FILTER:
        raise ContentFilterError
    if reply.finish == "length":
        # Изменить бюджет и инструкцию может только вызывающий код.
        msg = (
            "Получается слишком большой объём. Выберите меньше слайдов "
            "или сократите материалы."
        )
        raise OutputLimitError(msg)


@register_provider("openai_compat")
@dataclass(slots=True)
class OpenAICompatProvider:
    """Любой OpenAI-совместимый Chat Completions API со structured output.

    timeout — таймаут запроса в секундах. stream — «0» выключает потоковый
    режим (LLM_STREAM): тогда черновик слайдов во время генерации не
    показывается. user_agent — заголовок User-Agent (пустой — заголовок
    httpx). session_header — имя заголовка с ID сессии, которого требует
    провайдер (opencode-go: x-opencode-session); пустое — не шлём.
    reasoning_effort — глубина рассуждения модели (low, high…); пустое —
    по умолчанию у провайдера. proxy — адрес прокси для всех запросов
    (socks_proxy); пустой — напрямую.
    """

    base_url: str
    api_key: str
    model: str
    timeout: float = DEFAULT_TIMEOUT
    stream: str = "1"
    user_agent: str = ""
    session_header: str = ""
    reasoning_effort: str = ""
    proxy: str = ""
    streaming: bool = field(init=False)
    headers: dict[str, str] = field(init=False)

    def __post_init__(self) -> None:
        """Настройки из окружения — в вид для запросов."""
        self.base_url = self.base_url.rstrip("/")
        self.streaming = self.stream.strip().lower() not in {"0", "false", "no", ""}
        self.headers = {"Authorization": f"Bearer {self.api_key}"}
        if self.user_agent:
            self.headers["User-Agent"] = self.user_agent

    def _session_headers(self) -> dict[str, str]:
        """Заголовки запроса; с session_header — новый ID сессии на каждый вызов.

        shortcut: ID живёт один вызов complete_json (с его повторами), а не весь
        проект; если провайдер начнёт требовать ID на разговор — передавать
        ID проекта из pipeline.
        """
        if not self.session_header:
            return self.headers
        return {**self.headers, self.session_header: str(uuid.uuid4())}

    async def _post(
        self,
        client: httpx.AsyncClient,
        body: dict[str, Any],
        on_text: TextSink | None,
        headers: dict[str, str],
    ) -> _Reply:
        """Запрос к Chat Completions; с on_text — потоком, с черновиком по ходу."""
        url = f"{self.base_url}/chat/completions"
        if on_text is None or not self.streaming:
            return await _post_plain(client, url, body, headers)
        body = {**body, "stream": True, "stream_options": {"include_usage": True}}
        async with client.stream("POST", url, headers=headers, json=body) as resp:
            if resp.status_code != HTTPStatus.OK:
                await resp.aread()
                return _Reply(resp.status_code, error=resp.text[:300])
            return await _read_stream(resp, on_text)

    def _body(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int,
    ) -> dict[str, Any]:
        """Тело запроса complete_json."""
        body = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.2,
            # Предел длины ответа. max_tokens часть провайдеров вместе с
            # json_schema не соблюдает (Cloud.ru: зациклившаяся модель писала
            # до 40 тыс. токенов); max_completion_tokens соблюдается.
            "max_completion_tokens": max_tokens,
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": name, "strict": True, "schema": schema},
            },
        }
        if self.reasoning_effort:
            body["reasoning_effort"] = self.reasoning_effort
        return body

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
        body = self._body(messages, schema, name, max_tokens)
        headers = self._session_headers()
        proxy = self.proxy or None
        async with httpx.AsyncClient(timeout=self.timeout, proxy=proxy) as client:
            for attempt in range(_RETRY_LIMIT):
                try:
                    reply = await self._attempt(client, body, on_text, headers)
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
                _check_reply(reply)
                try:
                    return _parse_json(reply.content)
                except (LLMError, json.JSONDecodeError):
                    # Модель изредка отвечает не по схеме (пустой ответ, обрыв,
                    # текст вместо JSON) — пробуем ещё раз.
                    log.warning(
                        "Ответ не разобран как JSON (попытка %s): %r",
                        attempt + 1,
                        reply.content[:300],
                    )
        msg = "Попробуйте ещё раз или сформулируйте просьбу иначе."
        raise LLMError(msg)

    async def _attempt(
        self,
        client: httpx.AsyncClient,
        body: dict[str, Any],
        on_text: TextSink | None,
        headers: dict[str, str],
    ) -> _Reply:
        """Одна попытка запроса; поток, который провайдер не принял, — без потока."""
        try:
            reply = await self._post(client, body, on_text, headers)
            if (
                reply.status == HTTPStatus.BAD_REQUEST
                and on_text is not None
                and self.streaming
            ):
                # Провайдер не принял потоковый запрос: без потока
                # черновика не будет, но генерация пройдёт.
                log.warning("LLM не приняла поток: %s", reply.error)
                reply = await self._post(client, body, None, headers)
        except httpx.TimeoutException as e:
            # Модель молчала дольше self.timeout: повтор занял бы столько
            # же, а задание ограничено по времени.
            log.warning("LLM не ответила за %s с: %s", self.timeout, e)
            msg = "Ассистент отвечает слишком долго. Попробуйте ещё раз чуть позже."
            raise LLMError(msg) from e
        return reply


class FallbackProvider:
    """Основной провайдер, а при его сбое — запасной с тем же запросом."""

    def __init__(self, primary: LLMProvider, backup: LLMProvider) -> None:
        """Основной и запасной провайдеры."""
        self.primary = primary
        self.backup = backup

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        name: str,
        max_tokens: int = DEFAULT_MAX_TOKENS,
        on_text: TextSink | None = None,
    ) -> dict[str, Any]:
        """Ответ основного; при его сбое — запасного.

        Отказ по теме и лимит ответа не зависят от провайдера: их отдаём
        вызывающему коду сразу.
        """
        try:
            return await self.primary.complete_json(
                messages, schema, name, max_tokens, on_text
            )
        except (ContentFilterError, OutputLimitError):
            raise
        except LLMError as e:
            log.warning("Основная LLM не ответила (%s), пробуем запасную", e)
            return await self.backup.complete_json(
                messages, schema, name, max_tokens, on_text
            )
