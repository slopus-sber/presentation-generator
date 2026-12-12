import asyncio
import base64
import hashlib
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from pg_api import yandex


class FakeRedis:
    def __init__(self):
        self.data: dict[str, str] = {}

    async def set(self, key, value, ex=None):
        self.data[key] = value

    async def getdel(self, key):
        return self.data.pop(key, None)


@pytest.fixture(autouse=True)
def env(monkeypatch):
    monkeypatch.setenv("YANDEX_CLIENT_ID", "cid")
    monkeypatch.setenv("YANDEX_CLIENT_SECRET", "secret")
    monkeypatch.setattr(yandex.bus, "r", FakeRedis())
    yield
    yandex.transport = None


def _mock(handler):
    yandex.transport = httpx.MockTransport(handler)


def test_start_uses_pkce_and_app_folder_scope():
    url = asyncio.run(
        yandex.start(
            __import__("uuid").uuid4(),
            "/p/1?then=disk",
            "http://localhost:8080/api/integrations/yandex/callback",
        )
    )
    q = {k: v[0] for k, v in parse_qs(urlparse(url).query).items()}
    assert url.startswith("https://oauth.yandex.ru/authorize?")
    assert q["scope"] == "cloud_api:disk.app_folder cloud_api:disk.info"
    assert q["code_challenge_method"] == "S256"
    assert q["client_id"] == "cid"
    saved = asyncio.run(yandex.take_state(q["state"]))
    expected = (
        base64.urlsafe_b64encode(hashlib.sha256(saved["verifier"].encode()).digest())
        .rstrip(b"=")
        .decode()
    )
    assert q["code_challenge"] == expected
    assert saved["next"] == "/p/1?then=disk"
    # State одноразовый.
    assert asyncio.run(yandex.take_state(q["state"])) is None


def test_exchange_sends_verifier_and_client():
    seen = {}

    def handler(request: httpx.Request):
        seen.update({k: v[0] for k, v in parse_qs(request.content.decode()).items()})
        return httpx.Response(
            200, json={"access_token": "a", "refresh_token": "r", "expires_in": 100}
        )

    _mock(handler)
    tokens = asyncio.run(yandex.exchange("code1", "ver1"))
    assert tokens.access == "a"
    assert tokens.refresh == "r"
    assert seen == {
        "grant_type": "authorization_code",
        "code": "code1",
        "code_verifier": "ver1",
        "client_id": "cid",
        "client_secret": "secret",
    }


def test_upload_skips_existing_name():
    calls = []

    def handler(request: httpx.Request):
        calls.append((request.method, request.url.path, dict(request.url.params)))
        if request.url.path.endswith("/resources/upload"):
            if request.url.params["path"] == "app:/Итоги.pptx":
                return httpx.Response(
                    409, json={"error": "DiskResourceAlreadyExistsError"}
                )
            assert request.headers["Authorization"] == "OAuth tok"
            return httpx.Response(
                200, json={"href": "https://uploader.example/put", "method": "PUT"}
            )
        if request.method == "PUT":
            assert request.content == b"PK"
            return httpx.Response(201)
        return httpx.Response(
            200, json={"path": "disk:/Приложения/Генератор/Итоги (2).pptx"}
        )

    _mock(handler)
    done = asyncio.run(yandex.upload("tok", "Итоги", "pptx", b"PK", "application/x"))
    assert done.name == "Итоги (2).pptx"
    assert (
        done.folder_url
        == "https://disk.yandex.ru/client/disk/%D0%9F%D1%80%D0%B8%D0%BB%D0%BE%D0%B6%D0%B5%D0%BD%D0%B8%D1%8F/%D0%93%D0%B5%D0%BD%D0%B5%D1%80%D0%B0%D1%82%D0%BE%D1%80"
    )
    assert [c[0] for c in calls] == ["GET", "GET", "PUT", "GET"]
    assert done.docs_url.startswith(
        "https://docs.yandex.ru/docs/view?url=ya-disk%3A%2F%2F%2Fdisk%2F"
    )
    assert done.docs_url.endswith("&name=%D0%98%D1%82%D0%BE%D0%B3%D0%B8%20%282%29.pptx")


def test_revoked_token_asks_to_reconnect():
    _mock(lambda request: httpx.Response(401, json={"error": "UnauthorizedError"}))
    with pytest.raises(yandex.DiskAuthError):
        asyncio.run(yandex.upload("tok", "Итоги", "pptx", b"PK", "application/x"))


def test_tokens_are_encrypted():
    sealed = yandex.seal("secret-token")
    assert "secret-token" not in sealed
    assert yandex.unseal(sealed) == "secret-token"


def test_disk_file_name_is_clean():
    from pg_api.disk import _stem

    assert (
        _stem("Итоги учебного года: родительское собрание")
        == "Итоги учебного года родительское собрание"
    )
    assert _stem(" / ") == "Презентация"
