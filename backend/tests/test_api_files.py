"""HTTP-сценарии api: скачивание экспорта, Яндекс Диск, голосовой ввод."""

import uuid
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from api_harness import Api, api
from pg_api import yandex
from pg_api.db import DeckRow, Export, Project, Run, YandexDisk
from pg_core.models import Deck, Segment, Slide
from pg_core.storage import export_suffix
from sqlalchemy import select

__all__ = ["api"]

PPTX = b"PK\x03\x04 pptx"
# Токен Диска в тестах: случайный на каждый запуск.
ACCESS = f"tok-{uuid.uuid4().hex}"


async def _project(api: Api) -> str:
    resp = await api.client.post(
        "/api/projects", data={"prompt": "Итоги года", "slides": "0"}
    )
    assert resp.status_code == httpx.codes.CREATED, resp.text
    project_id: str = resp.json()["id"]
    deck = Deck(title="Итоги", slides=[Slide(kind="title", title=[Segment(text="И")])])
    async with api.session() as db:
        project = await db.get(Project, uuid.UUID(project_id))
        assert project is not None
        project.status = "ready"
        doc = deck.model_dump(mode="json")
        db.add(DeckRow(project_id=project.id, document=doc, revision=1))
        for run in (await db.execute(select(Run))).scalars():
            run.status = "done"
        await db.commit()
    return project_id


async def _export(api: Api, project_id: str, fmt: str = "pptx") -> str:
    # Готовый файл узнаётся по версии в имени (export_suffix).
    key = f"projects/{project_id}/exports/1{export_suffix(fmt)}"
    await api.storage.put(key, PPTX)
    async with api.session() as db:
        export = Export(
            project_id=uuid.UUID(project_id), revision=1, format=fmt, s3_key=key
        )
        db.add(export)
        await db.commit()
        return str(export.id)


@pytest.mark.asyncio
async def test_download_export(api: Api) -> None:
    pid = await _project(api)
    export_id = await _export(api, pid)
    resp = await api.client.get(f"/api/exports/{export_id}/file")
    assert resp.status_code == httpx.codes.OK
    assert resp.content == PPTX
    disposition = resp.headers["content-disposition"]
    assert disposition.startswith("attachment; filename*=UTF-8''")
    assert disposition.endswith(".pptx")


@pytest.mark.asyncio
async def test_ready_export_is_returned_without_rebuild(api: Api) -> None:
    pid = await _project(api)
    export_id = await _export(api, pid)
    resp = await api.client.post(f"/api/projects/{pid}/exports", json={})
    assert resp.json() == {"ready": True, "export_id": export_id, "format": "pptx"}
    assert not api.jobs[1:]


@pytest.mark.asyncio
@pytest.mark.parametrize("export_id", ["not-a-uuid", str(uuid.uuid4())])
async def test_download_missing_export(api: Api, export_id: str) -> None:
    resp = await api.client.get(f"/api/exports/{export_id}/file")
    assert resp.status_code == httpx.codes.NOT_FOUND


@pytest.mark.asyncio
async def test_stranger_cannot_download(api: Api) -> None:
    pid = await _project(api)
    export_id = await _export(api, pid)
    api.client.cookies.clear()
    resp = await api.client.get(f"/api/exports/{export_id}/file")
    assert resp.status_code == httpx.codes.NOT_FOUND


@pytest.mark.asyncio
async def test_speech_not_configured(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("STT_URL", raising=False)
    monkeypatch.delenv("STT_API_KEY", raising=False)
    files = {"audio": ("voice.webm", b"\x1a\x45", "audio/webm")}
    resp = await api.client.post("/api/speech", files=files)
    assert resp.status_code == httpx.codes.SERVICE_UNAVAILABLE
    assert "Напечатайте" in resp.json()["detail"]


@pytest.fixture
def disk_app(monkeypatch: pytest.MonkeyPatch) -> None:
    """Приложение Яндекс Диска настроено."""
    monkeypatch.setenv("YANDEX_CLIENT_ID", "client")
    monkeypatch.setenv("YANDEX_CLIENT_SECRET", "secret")
    monkeypatch.setenv("OAUTH_BASE_URL", "https://slides.example")


@pytest.mark.asyncio
async def test_yandex_off(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("YANDEX_CLIENT_ID", raising=False)
    status = (await api.client.get("/api/integrations/yandex")).json()
    assert status == {"available": False, "connected": False, "login": ""}
    login = await api.client.get("/api/integrations/yandex/login")
    assert login.status_code == httpx.codes.SERVICE_UNAVAILABLE


async def _start(api: Api, next_path: str = "/p/1") -> str:
    # Как фронтенд: сначала /api/me — cookie гостя уже есть до ухода на Яндекс.
    await api.client.get("/api/me")
    resp = await api.client.get(
        "/api/integrations/yandex/login", params={"next": next_path}
    )
    assert resp.status_code == httpx.codes.FOUND
    query = parse_qs(urlsplit(resp.headers["location"]).query)
    assert query["redirect_uri"] == [
        "https://slides.example/api/integrations/yandex/callback"
    ]
    return query["state"][0]


@pytest.mark.asyncio
@pytest.mark.usefixtures("disk_app")
async def test_yandex_connect_and_disconnect(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exchange(code: str, verifier: str) -> yandex.Tokens:
        assert code == "good"
        assert verifier
        return yandex.Tokens(ACCESS, "refresh", datetime(2030, 1, 1, tzinfo=UTC))

    async def login(token: str) -> str:
        assert token == ACCESS
        return "anna.disk"

    monkeypatch.setattr(yandex, "exchange", exchange)
    monkeypatch.setattr(yandex, "login", login)
    state = await _start(api)
    resp = await api.client.get(
        "/api/integrations/yandex/callback", params={"state": state, "code": "good"}
    )
    assert resp.headers["location"] == "/p/1?yandex=connected"
    status = (await api.client.get("/api/integrations/yandex")).json()
    assert status == {"available": True, "connected": True, "login": "anna.disk"}
    async with api.session() as db:
        [link] = (await db.execute(select(YandexDisk))).scalars()
        assert link.access_token != ACCESS
        assert yandex.unseal(link.access_token) == ACCESS
    gone = await api.client.delete("/api/integrations/yandex")
    assert gone.status_code == httpx.codes.NO_CONTENT
    status = (await api.client.get("/api/integrations/yandex")).json()
    assert status["connected"] is False


@pytest.mark.asyncio
@pytest.mark.usefixtures("disk_app")
async def test_yandex_login_unknown_still_connects(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exchange(_code: str, _verifier: str) -> yandex.Tokens:
        return yandex.Tokens("a", "r", datetime(2030, 1, 1, tzinfo=UTC))

    async def login(_token: str) -> str:
        raise yandex.DiskError

    monkeypatch.setattr(yandex, "exchange", exchange)
    monkeypatch.setattr(yandex, "login", login)
    state = await _start(api, "/p/2?x=1")
    resp = await api.client.get(
        "/api/integrations/yandex/callback", params={"state": state, "code": "c"}
    )
    assert resp.headers["location"] == "/p/2?x=1&yandex=connected"
    status = (await api.client.get("/api/integrations/yandex")).json()
    assert status["login"] == ""


@pytest.mark.asyncio
@pytest.mark.usefixtures("disk_app")
async def test_yandex_callback_errors(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def exchange(_code: str, _verifier: str) -> yandex.Tokens:
        raise yandex.DiskError

    monkeypatch.setattr(yandex, "exchange", exchange)
    callback = "/api/integrations/yandex/callback"
    unknown = await api.client.get(callback, params={"state": "nope", "code": "c"})
    assert unknown.headers["location"] == "/?yandex=error"
    denied = await api.client.get(
        callback, params={"state": await _start(api), "error": "access_denied"}
    )
    assert denied.headers["location"] == "/p/1?yandex=denied"
    failed = await api.client.get(
        callback, params={"state": await _start(api), "code": "c"}
    )
    assert failed.headers["location"] == "/p/1?yandex=error"
    status = (await api.client.get("/api/integrations/yandex")).json()
    assert status["connected"] is False


@pytest.mark.asyncio
@pytest.mark.usefixtures("disk_app")
async def test_yandex_next_path_stays_on_site(api: Api) -> None:
    resp = await api.client.get(
        "/api/integrations/yandex/login", params={"next": "//evil.example"}
    )
    assert resp.status_code == httpx.codes.FOUND
    state = parse_qs(urlsplit(resp.headers["location"]).query)["state"][0]
    unknown = await api.client.get(
        "/api/integrations/yandex/callback",
        params={"state": state, "error": "access_denied"},
    )
    assert unknown.headers["location"] == "/?yandex=denied"
