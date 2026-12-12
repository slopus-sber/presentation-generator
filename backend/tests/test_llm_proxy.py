"""SOCKS-прокси для запросов к OpenRouter (OPENROUTER_PROXY_HOST/PORT)."""

import asyncio
import json
import struct
from collections.abc import AsyncIterator
from typing import Any

import pg_generator
import pytest
import pytest_asyncio
from pg_generator.llm import OpenAICompatProvider, socks_proxy

_OPENROUTER = "https://openrouter.ai/api/v1"
_SCHEMA: dict[str, Any] = {"type": "object"}
_MESSAGES = [{"role": "user", "content": "привет"}]


@pytest.mark.parametrize(
    ("host", "port"),
    [("", ""), ("127.0.0.1", ""), ("", "1080"), ("  ", "1080"), ("127.0.0.1", " ")],
)
def test_no_proxy_without_host_or_port(host: str, port: str) -> None:
    assert socks_proxy(_OPENROUTER, host, port) == ""


def test_proxy_for_openrouter() -> None:
    assert socks_proxy(_OPENROUTER, "10.0.0.5", "1080") == "socks5h://10.0.0.5:1080"
    assert socks_proxy(f"{_OPENROUTER}/", " proxy.lan ", " 9050 ") == (
        "socks5h://proxy.lan:9050"
    )
    assert socks_proxy(_OPENROUTER, "::1", "1080") == "socks5h://[::1]:1080"


@pytest.mark.parametrize(
    "url",
    [
        "https://opencode.ai/inference/go/openai/v1",
        "https://api.openrouter.ai.evil.test/v1",
        "https://notopenrouter.ai/api/v1",
    ],
)
def test_other_hosts_go_direct(url: str) -> None:
    assert socks_proxy(url, "10.0.0.5", "1080") == ""


@pytest.mark.parametrize("port", ["abc", "0", "65536", "-1", "10.5"])
def test_bad_port_stops_start(port: str) -> None:
    with pytest.raises(ValueError, match="OPENROUTER_PROXY_PORT"):
        socks_proxy(_OPENROUTER, "10.0.0.5", port)


def _env(monkeypatch: pytest.MonkeyPatch, **values: str) -> None:
    base = {
        "LLM_BASE_URL": _OPENROUTER,
        "LLM_API_KEY": "k",
        "LLM_MODEL": "m",
        "LLM_FALLBACK_BASE_URL": "https://opencode.ai/inference/go/openai/v1",
        "LLM_FALLBACK_API_KEY": "k2",
        "LLM_FALLBACK_MODEL": "m2",
    }
    for name in ("OPENROUTER_PROXY_HOST", "OPENROUTER_PROXY_PORT"):
        monkeypatch.delenv(name, raising=False)
    for name, value in {**base, **values}.items():
        monkeypatch.setenv(name, value)


def _proxy_of(prefix: str) -> str:
    provider = pg_generator._llm(prefix)
    assert isinstance(provider, OpenAICompatProvider)
    return provider.proxy


def test_env_turns_proxy_on_only_for_openrouter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _env(monkeypatch, OPENROUTER_PROXY_HOST="10.0.0.5", OPENROUTER_PROXY_PORT="1080")
    assert _proxy_of("LLM_") == "socks5h://10.0.0.5:1080"
    assert _proxy_of("LLM_FALLBACK_") == ""


def test_env_without_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    _env(monkeypatch)
    assert _proxy_of("LLM_") == ""
    _env(monkeypatch, OPENROUTER_PROXY_HOST="10.0.0.5")
    assert _proxy_of("LLM_") == ""
    _env(monkeypatch, OPENROUTER_PROXY_PORT="1080")
    assert _proxy_of("LLM_") == ""


class _FakeSocks:
    """SOCKS5-прокси, который сам отвечает на HTTP-запрос вместо OpenRouter."""

    def __init__(self) -> None:
        self.targets: list[tuple[str, int]] = []
        self.requests: list[bytes] = []

    async def handle(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        _ver, count = await reader.readexactly(2)
        await reader.readexactly(count)
        writer.write(b"\x05\x00")
        _ver, _cmd, _rsv, atyp = await reader.readexactly(4)
        assert atyp == 3, "socks5h: имя хоста разрешает прокси"
        size = (await reader.readexactly(1))[0]
        host = (await reader.readexactly(size)).decode()
        (port,) = struct.unpack("!H", await reader.readexactly(2))
        self.targets.append((host, port))
        writer.write(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")
        head = await reader.readuntil(b"\r\n\r\n")
        length = next(
            int(line.split(b":")[1])
            for line in head.split(b"\r\n")
            if line.lower().startswith(b"content-length")
        )
        self.requests.append(head + await reader.readexactly(length))
        choice = {"message": {"content": '{"ok": true}'}, "finish_reason": "stop"}
        body = json.dumps({"choices": [choice]}).encode()
        writer.write(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
            + f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode()
            + body
        )
        await writer.drain()
        writer.close()


@pytest_asyncio.fixture
async def socks() -> AsyncIterator[tuple[_FakeSocks, int]]:
    fake = _FakeSocks()
    server = await asyncio.start_server(fake.handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    async with server:
        yield fake, port


@pytest.mark.asyncio
async def test_request_goes_through_socks(socks: tuple[_FakeSocks, int]) -> None:
    fake, port = socks
    # http: прокси отвечает сам, без TLS; хост тот же — openrouter.ai.
    url = "http://openrouter.ai/api/v1"
    proxy = socks_proxy(url, "127.0.0.1", str(port))
    provider = OpenAICompatProvider(url, "secret", "m", proxy=proxy)
    assert await provider.complete_json(_MESSAGES, _SCHEMA, "x") == {"ok": True}
    assert fake.targets == [("openrouter.ai", 80)]
    request = fake.requests[0]
    assert request.startswith(b"POST /api/v1/chat/completions HTTP/1.1")
    assert b"Bearer secret" in request
    body = json.loads(request.split(b"\r\n\r\n", 1)[1])
    assert body["messages"] == _MESSAGES
