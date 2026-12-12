"""HTTP-сценарии api: аккаунт, проекты, чат, экспорт — на SQLite в памяти."""

import uuid
from typing import Any

import httpx
import pytest
from api_harness import PASSWORD, Api, api
from pg_api.db import DeckRow, Project, Run
from pg_core.models import Deck, EditJob, ExportJob, GenerateJob, Item, Segment, Slide
from sqlalchemy import select

__all__ = ["api"]

DOC = "Итоги года. В регионе работает 125 школ, экзамены сдавали 21 430 выпускников."


def _deck() -> Deck:
    return Deck(
        title="Итоги года",
        slides=[
            Slide(id="t", kind="title", title=[Segment(text="Итоги года")]),
            Slide(
                id="s2",
                kind="bullets",
                title=[Segment(text="Главное")],
                items=[Item(id="a", text=[Segment(text="Работает 125 школ")])],
            ),
        ],
    )


async def _create(api: Api, **form: Any) -> dict[str, Any]:
    data = {"prompt": "Подготовь презентацию", "slides": "0", **form}
    files = {"files": ("доклад.txt", DOC.encode(), "text/plain")}
    resp = await api.client.post("/api/projects", data=data, files=files)
    assert resp.status_code == httpx.codes.CREATED, resp.text
    body: dict[str, Any] = resp.json()
    return body


async def _ready(api: Api, project_id: str) -> None:
    """Генерация закончилась: документ лежит в базе (так делает results.consume)."""
    async with api.session() as db:
        project = await db.get(Project, uuid.UUID(project_id))
        assert project is not None
        project.status = "ready"
        doc = _deck().model_dump(mode="json")
        db.add(DeckRow(project_id=project.id, document=doc, revision=1))
        await db.commit()
    await _finish_runs(api)


async def _finish_runs(api: Api) -> None:
    """Запуски закончились: можно ставить новые."""
    async with api.session() as db:
        for run in (await db.execute(select(Run))).scalars():
            run.status = "done"
        await db.commit()


@pytest.mark.asyncio
async def test_guest_and_register(api: Api) -> None:
    me = await api.client.get("/api/me")
    assert me.status_code == httpx.codes.OK
    assert me.json()["user"] is None
    await api.register("anna@example.ru")
    me = await api.client.get("/api/me")
    assert me.json()["user"]["email"] == "anna@example.ru"
    again = await api.client.post(
        "/api/auth/register",
        json={"email": "anna@example.ru", "password": PASSWORD, "name": ""},
    )
    assert again.status_code == httpx.codes.CONFLICT


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({"email": "не почта", "password": PASSWORD, "name": ""}, 422),
        ({"email": "a@example.ru", "password": "short", "name": ""}, 422),
    ],
)
async def test_register_validation(api: Api, body: dict[str, str], status: int) -> None:
    resp = await api.client.post("/api/auth/register", json=body)
    assert resp.status_code == status
    assert resp.json()["detail"]


@pytest.mark.asyncio
async def test_login_logout(api: Api) -> None:
    await api.register("boris@example.ru")
    out = await api.client.post("/api/auth/logout")
    assert out.json() == {"user": None}
    bad = await api.client.post(
        "/api/auth/login", json={"email": "boris@example.ru", "password": "wrong-pass"}
    )
    assert bad.status_code == httpx.codes.UNAUTHORIZED
    ok = await api.client.post(
        "/api/auth/login",
        json={"email": "boris@example.ru", "password": PASSWORD},
    )
    assert ok.status_code == httpx.codes.OK


@pytest.mark.asyncio
async def test_create_project_queues_generation(api: Api) -> None:
    project = await _create(api, speaker="Петрова А. С.")
    assert project["status"] == "generating"
    assert project["role"] == "owner"
    [job] = api.jobs
    assert isinstance(job, GenerateJob)
    assert job.speaker == "Петрова А. С."
    assert [s.name for s in job.sources] == ["доклад.txt"]
    assert api.storage.files[job.sources[0].key] == DOC.encode()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("data", "files", "status"),
    [
        ({"prompt": "", "slides": "0"}, None, 422),
        ({"prompt": "тема", "slides": "2"}, None, 422),
        ({"prompt": "тема", "slides": "0"}, {"files": ("вирус.exe", b"x", "x")}, 422),
    ],
)
async def test_create_project_validation(
    api: Api, data: dict[str, str], files: Any, status: int
) -> None:
    resp = await api.client.post("/api/projects", data=data, files=files)
    assert resp.status_code == status


@pytest.mark.asyncio
async def test_project_view_list_rename_delete(api: Api) -> None:
    project = await _create(api)
    pid = project["id"]
    await _ready(api, pid)
    view = (await api.client.get(f"/api/projects/{pid}")).json()
    assert view["deck"]["title"] == "Итоги года"
    assert view["revision"] == 1
    assert [m["role"] for m in view["messages"]] == ["user"]
    assert [s["name"] for s in view["sources"]] == ["доклад.txt"]
    listed = (await api.client.get("/api/projects")).json()
    assert [p["id"] for p in listed] == [pid]
    gone = await api.client.delete(f"/api/projects/{pid}")
    assert gone.status_code == httpx.codes.NO_CONTENT
    missing = await api.client.get(f"/api/projects/{pid}")
    assert missing.status_code == httpx.codes.NOT_FOUND
    assert not api.storage.files


@pytest.mark.asyncio
async def test_strangers_cannot_open_project(api: Api) -> None:
    project = await _create(api)
    await api.client.post("/api/auth/logout")
    resp = await api.client.get(f"/api/projects/{project['id']}")
    assert resp.status_code == httpx.codes.NOT_FOUND
    bad = await api.client.get("/api/projects/not-a-uuid")
    assert bad.status_code == httpx.codes.NOT_FOUND


@pytest.mark.asyncio
async def test_message_edits_ready_deck(api: Api) -> None:
    project = await _create(api)
    pid = project["id"]
    await _ready(api, pid)
    resp = await api.client.post(
        f"/api/projects/{pid}/messages",
        json={
            "text": "Сократи",
            "slide": 2,
            "targets": [{"slide_id": "s2", "part": "item", "item_id": "a"}],
        },
    )
    assert resp.status_code == httpx.codes.CREATED
    assert resp.json()["meta"]["targets"] == ["Слайд 2 · пункт 1"]
    job = api.jobs[-1]
    assert isinstance(job, EditJob)
    assert job.instruction == "Сократи"
    assert job.focus_slide == 2
    assert [t.item_id for t in job.targets] == ["a"]
    assert [e["kind"] for e in api.events_of("run")] == ["edit"]
    busy = await api.client.post(f"/api/projects/{pid}/messages", json={"text": "Ещё"})
    assert busy.status_code == httpx.codes.CONFLICT


@pytest.mark.asyncio
async def test_message_retries_failed_generation(api: Api) -> None:
    project = await _create(api, slides="7", speaker="Петрова")
    pid = project["id"]
    await _finish_runs(api)
    resp = await api.client.post(
        f"/api/projects/{pid}/messages", json={"text": "Добавь выводы"}
    )
    assert resp.status_code == httpx.codes.CREATED
    job = api.jobs[-1]
    assert isinstance(job, GenerateJob)
    assert "Добавь выводы" in job.prompt
    assert job.slides == 7
    assert job.speaker == "Петрова"
    assert [s.name for s in job.sources] == ["доклад.txt"]
    assert not job.topic
    empty = await api.client.post(f"/api/projects/{pid}/messages", json={"text": " "})
    assert empty.status_code in {409, 422}


@pytest.mark.asyncio
async def test_export_queues_build_once(api: Api) -> None:
    project = await _create(api)
    pid = project["id"]
    not_ready = await api.client.post(f"/api/projects/{pid}/exports", json={})
    assert not_ready.status_code == httpx.codes.CONFLICT
    await _ready(api, pid)
    resp = await api.client.post(f"/api/projects/{pid}/exports", json={"format": "pdf"})
    assert resp.json()["ready"] is False
    job = api.jobs[-1]
    assert isinstance(job, ExportJob)
    assert job.format == "pdf"
    disk = await api.client.post(
        f"/api/projects/{pid}/exports", json={"destination": "yandex_disk"}
    )
    assert disk.status_code == httpx.codes.CONFLICT


@pytest.mark.asyncio
async def test_sharing_link_and_open(api: Api) -> None:
    project = await _create(api)
    pid = project["id"]
    shared = await api.client.put(
        f"/api/projects/{pid}/access", json={"access": "view"}
    )
    token = shared.json()["share_token"]
    assert token
    assert api.events_of("access")
    owner_cookies = dict(api.client.cookies)
    api.client.cookies.clear()
    opened = await api.client.post(f"/api/shared/{token}")
    assert opened.json() == {"id": pid, "role": "viewer"}
    view = (await api.client.get(f"/api/projects/{pid}")).json()
    assert view["role"] == "viewer"
    denied = await api.client.post(
        f"/api/projects/{pid}/messages", json={"text": "Сократи"}
    )
    assert denied.status_code == httpx.codes.FORBIDDEN
    wrong = await api.client.post("/api/shared/" + "x" * 200)
    assert wrong.status_code == httpx.codes.NOT_FOUND
    api.client.cookies.update(owner_cookies)
    reset = await api.client.post(f"/api/projects/{pid}/access/reset")
    assert reset.json()["share_token"] != token


@pytest.mark.asyncio
async def test_health(api: Api) -> None:
    resp = await api.client.get("/api/health")
    assert resp.status_code == httpx.codes.OK
