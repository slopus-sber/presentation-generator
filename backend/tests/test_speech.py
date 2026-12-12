import asyncio
import uuid
from collections.abc import Callable, Iterator

import httpx
import pytest
from pg_api import app, routes, speech
from pg_api.db import Principal

URL = "https://stt.example/v1/audio/transcriptions"


@pytest.fixture(autouse=True)
def env(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("STT_URL", URL)
    monkeypatch.setenv("STT_API_KEY", "key")
    monkeypatch.delenv("STT_MODEL", raising=False)
    app.dependency_overrides[routes.me] = lambda: Principal(id=uuid.uuid4())
    yield
    app.dependency_overrides.clear()
    speech.transport = None


def _mock(handler: Callable[[httpx.Request], httpx.Response]) -> None:
    speech.transport = httpx.MockTransport(handler)


def _post(data: bytes = b"opus") -> httpx.Response:
    files = {"audio": ("voice.webm", data, "audio/webm;codecs=opus")}

    async def go() -> httpx.Response:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
            return await c.post("/api/speech", files=files)

    return asyncio.run(go())


def test_sends_whisper_request_and_returns_text() -> None:
    seen: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(200, json={"text": "  Итоги года  ", "usage": {}})

    _mock(handler)
    resp = _post()
    assert resp.status_code == 200
    assert resp.json() == {"text": "Итоги года"}
    req = seen[0]
    assert str(req.url) == URL
    assert req.headers["authorization"] == "Bearer key"
    body = req.content
    assert b'name="model"\r\n\r\nopenai/whisper-large-v3-turbo' in body
    assert b'name="language"\r\n\r\nru' in body
    assert b'filename="voice.webm"' in body
    assert b"audio/webm;codecs=opus" in body


def test_model_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STT_MODEL", "openai/whisper")
    seen: list[bytes] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req.content)
        return httpx.Response(200, json={"text": "да"})

    _mock(handler)
    assert asyncio.run(speech.transcribe(b"x", "v.webm", "audio/webm")) == "да"
    assert b'name="model"\r\n\r\nopenai/whisper\r\n' in seen[0]


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(401, json={"detail": "unauthorized"}),
        httpx.Response(400, json={"error": {"message": "cannot decode audio"}}),
        httpx.Response(200, text="not json"),
        httpx.Response(200, json={"no": "text"}),
    ],
)
def test_upstream_failure_is_user_message(reply: httpx.Response) -> None:
    _mock(lambda _: reply)
    resp = _post()
    assert resp.status_code == 502
    assert resp.json()["detail"] == speech.TRY_AGAIN


def test_network_error_is_user_message() -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        msg = "down"
        raise httpx.ConnectError(msg, request=req)

    _mock(handler)
    assert _post().json()["detail"] == speech.TRY_AGAIN


def test_not_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("STT_API_KEY")
    resp = _post()
    assert resp.status_code == 503
    assert "недоступен" in resp.json()["detail"]


def test_too_big(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(routes, "MAX_VOICE_BYTES", 3)
    _mock(lambda _: pytest.fail("слишком большую запись не отправляем"))
    resp = _post(b"1234")
    assert resp.status_code == 413
