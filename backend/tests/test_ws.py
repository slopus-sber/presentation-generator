"""WebSocket редактора: подключение, правки, курсоры, смена доступа и сбои.

Сокет и канал Redis — поддельные: обработчик вызывается напрямую в том же
цикле событий, база — SQLite из api_harness.
"""

import asyncio
import json
import uuid
from typing import Any, Protocol

import pytest
import redis.asyncio as redis
from api_harness import Api, api
from fastapi import Response, WebSocketDisconnect
from pg_api import access, auth, bus, service, ws
from pg_api.db import DeckRow, Principal, Project, ProjectMember
from pg_core.models import Deck, Item, Segment, Slide
from sqlalchemy.exc import NoResultFound

__all__ = ["api"]


class FakeSocket:
    """Сокет клиента: входящие сообщения по очереди, исходящие — в список."""

    def __init__(self, cookies: dict[str, str], incoming: list[str]) -> None:
        self.cookies = cookies
        self.incoming = list(incoming)
        self.sent: list[dict[str, Any]] = []
        self.accepted = False
        self.closed: int | None = None

    async def accept(self) -> None:
        self.accepted = True

    async def close(self, code: int = 1000) -> None:
        if self.closed is not None:
            raise RuntimeError
        self.closed = code

    async def send_json(self, data: dict[str, Any]) -> None:
        if self.closed is not None:
            raise RuntimeError
        self.sent.append(data)

    async def send_text(self, text: str) -> None:
        await self.send_json(json.loads(text))

    async def receive_text(self) -> str:
        # Даём пересылке событий канала дойти до базы (aiosqlite — в потоке).
        await asyncio.sleep(0.05)
        if not self.incoming or self.closed is not None:
            raise WebSocketDisconnect(1000)
        return self.incoming.pop(0)

    def of(self, kind: str) -> list[dict[str, Any]]:
        return [m for m in self.sent if m.get("t") == kind]


class FakePubSub:
    """Подписка на канал проекта: отдаёт заготовленные сообщения."""

    def __init__(self, messages: list[Any]) -> None:
        self.messages = list(messages)
        self.unsubscribed = False

    async def subscribe(self, channel: str) -> None:
        self.channel = channel

    async def get_message(self, **_options: Any) -> dict[str, Any] | None:
        await asyncio.sleep(0)
        if not self.messages:
            return None
        message = self.messages.pop(0)
        if isinstance(message, Exception):
            raise message
        return {"data": message}

    async def unsubscribe(self) -> None:
        self.unsubscribed = True

    async def aclose(self) -> None:
        pass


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


def _cookie(principal_id: uuid.UUID) -> dict[str, str]:
    response = Response()
    auth.set_cookie(response, principal_id)
    value = response.headers["set-cookie"].split(";")[0].split("=", 1)[1]
    return {auth.COOKIE: value}


async def _project(api: Api, *, ready: bool = True, mode: str = "private") -> Project:
    """Проект владельца с документом (если ready) и его cookie."""
    async with api.session() as db:
        owner = Principal(id=uuid.uuid4())
        db.add(owner)
        await db.flush()
        project = Project(
            id=uuid.uuid4(),
            owner_id=owner.id,
            title="Итоги года",
            access=mode,
            status="ready",
        )
        db.add(project)
        await db.flush()
        if ready:
            doc = _deck().model_dump(mode="json")
            db.add(DeckRow(project_id=project.id, document=doc, revision=1))
        await db.commit()
        return project


async def _guest(api: Api, project: Project) -> uuid.UUID:
    """Посетитель, который уже открывал ссылку на проект."""
    async with api.session() as db:
        guest = Principal(id=uuid.uuid4())
        db.add(guest)
        await db.flush()
        db.add(ProjectMember(project_id=project.id, principal_id=guest.id))
        await db.commit()
        return guest.id


class Connect(Protocol):
    """Подключает клиента к проекту и ждёт, пока он уйдёт."""

    async def __call__(
        self,
        cookies: dict[str, str],
        project_id: str,
        incoming: list[Any],
        channel: list[Any] | None = None,
    ) -> FakeSocket: ...


@pytest.fixture
def connect(api: Api, monkeypatch: pytest.MonkeyPatch) -> Connect:
    """Одно соединение от подключения до ухода клиента."""
    monkeypatch.setattr(ws, "Session", api.session)

    async def run(
        cookies: dict[str, str],
        project_id: str,
        incoming: list[Any],
        channel: list[Any] | None = None,
    ) -> FakeSocket:
        pubsub = FakePubSub(channel or [])
        monkeypatch.setattr(bus.r, "pubsub", lambda: pubsub, raising=False)
        raw = [m if isinstance(m, str) else json.dumps(m) for m in incoming]
        sock = FakeSocket(cookies, raw)
        await ws.project_socket(sock, project_id)  # type: ignore[arg-type]
        return sock

    return run


def _title_op(title: str) -> dict[str, Any]:
    return {"type": "set_title", "title": title}


@pytest.mark.asyncio
async def test_stranger_gets_4404(api: Api, connect: Connect) -> None:
    project = await _project(api)
    for cookies, pid in (
        ({}, str(project.id)),
        (_cookie(uuid.uuid4()), str(project.id)),
        (_cookie(project.owner_id), "не-uuid"),
        (_cookie(project.owner_id), str(uuid.uuid4())),
    ):
        sock = await connect(cookies, pid, [])
        assert sock.accepted
        assert sock.closed == 4404
        assert sock.sent == []


@pytest.mark.asyncio
async def test_owner_edits_and_sees_presence(api: Api, connect: Connect) -> None:
    project = await _project(api)
    pid = str(project.id)
    sock = await connect(
        _cookie(project.owner_id),
        pid,
        [
            {"t": "ping"},
            {"t": "cursor", "slide": "s2", "x": 0.5, "y": 2, "field": 1, "sel": [0, 3]},
            {"t": "ops", "cid": "c1", "ops": [_title_op("Новое название")]},
            {"t": "ops", "cid": "c1", "ops": [_title_op("Повтор")]},
            "не json",
            "[1, 2]",
            "x" * (ws.MAX_MESSAGE_CHARS + 1),
            {"t": "unknown"},
        ],
    )
    hello = sock.of("hello")[0]
    assert hello["role"] == "owner"
    assert sock.of("presence")[0]["users"][0]["name"] == "Гость"
    assert sock.of("pong") == [{"t": "pong"}]
    acks = sock.of("ack")
    # Повтор того же cid после обрыва связи не применяется второй раз.
    assert [a["revision"] for a in acks] == [2, 2]
    assert sock.of("reject") == [{"t": "reject", "error": "Слишком большая правка"}]
    cursor = next(e for _, e in api.events if e["t"] == "cursor")
    assert (cursor["slide"], cursor["x"], cursor["y"], cursor["sel"]) == (
        "s2",
        0.5,
        None,
        [0, 3],
    )
    ops = [e for _, e in api.events if e["t"] == "ops"]
    assert len(ops) == 1
    assert ops[0]["by"] == "Гость"
    async with api.session() as db:
        row = await db.get(DeckRow, project.id)
        assert row is not None
        assert row.document["title"] == "Новое название"
    # Ушедший клиент пропадает из списка присутствующих.
    assert await access.presence_list(pid) == []


@pytest.mark.asyncio
async def test_bad_ops_are_rejected(api: Api, connect: Connect) -> None:
    project = await _project(api)
    sock = await connect(
        _cookie(project.owner_id),
        str(project.id),
        [
            {"t": "ops", "cid": "a", "ops": [{"type": "nope"}]},
            {"t": "ops", "cid": "b", "ops": [_title_op("x")] * 51},
            {"t": "ops", "cid": "c", "ops": "не список"},
            {"t": "ops", "cid": "d", "ops": [{"type": "delete_slide", "id": "нет"}]},
        ],
    )
    rejects = {r["cid"]: r for r in sock.of("reject")}
    assert rejects["a"]["error"] == "Неверный формат правки"
    assert rejects["b"]["error"] == "Слишком много изменений за раз"
    assert rejects["c"]["error"] == "Слишком много изменений за раз"
    # Ошибка применения: клиент получает текущий документ, чтобы откатиться.
    assert rejects["d"]["revision"] == 1
    assert rejects["d"]["deck"]["title"] == "Итоги года"


@pytest.mark.asyncio
async def test_not_ready_deck(api: Api, connect: Connect) -> None:
    project = await _project(api, ready=False)
    sock = await connect(
        _cookie(project.owner_id),
        str(project.id),
        [{"t": "ops", "cid": "a", "ops": [_title_op("x")]}],
    )
    assert sock.of("reject")[0]["error"] == "Презентация ещё не готова"


@pytest.mark.asyncio
async def test_viewer_cannot_edit(api: Api, connect: Connect) -> None:
    project = await _project(api, mode="view")
    guest = await _guest(api, project)
    sock = await connect(
        _cookie(guest),
        str(project.id),
        [{"t": "ops", "cid": "a", "ops": [_title_op("x")]}],
    )
    assert sock.of("hello")[0]["role"] == "viewer"
    assert sock.of("reject")[0]["error"] == "У вас доступ только на просмотр"


@pytest.mark.asyncio
async def test_role_change_from_channel(api: Api, connect: Connect) -> None:
    """Событие доступа перепроверяет роль; закрытый проект рвёт соединение."""
    project = await _project(api, mode="edit")
    guest = await _guest(api, project)

    async def close_project() -> None:
        async with api.session() as db:
            row = await db.get(Project, project.id)
            assert row is not None
            row.access = "view"
            await db.commit()

    await close_project()
    sock = await connect(
        _cookie(guest),
        str(project.id),
        [{"t": "ping"}, {"t": "ping"}],
        channel=[json.dumps({"t": "access"}), b'{"t": "run", "status": "done"}'],
    )
    access = sock.of("access")
    assert access[0] == {"t": "access", "role": "viewer", "access": "view"}
    assert sock.of("run") == [{"t": "run", "status": "done"}]

    async with api.session() as db:
        row = await db.get(Project, project.id)
        assert row is not None
        row.access = "private"
        await db.commit()
    sock = await connect(
        _cookie(guest),
        str(project.id),
        [{"t": "ping"}],
        channel=[json.dumps({"t": "access"})],
    )
    # До события доступа гость уже не пускается: проект закрыт.
    assert sock.closed == 4404


@pytest.mark.asyncio
async def test_access_revoked_while_connected(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = await _project(api, mode="edit")
    guest = await _guest(api, project)
    monkeypatch.setattr(ws, "Session", api.session)
    conn = await ws._authorize(FakeSocket(_cookie(guest), []), str(project.id))  # type: ignore[arg-type]
    assert conn is not None
    assert conn.role == "editor"
    for mode in ("view", "private"):
        async with api.session() as db:
            row = await db.get(Project, project.id)
            assert row is not None
            row.access = mode
            await db.commit()
        if mode == "view":
            # Роль сменилась: соединение узнаёт об этом без лишнего события.
            sock = FakeSocket({}, [])
            assert await ws._recheck(sock, conn, notify=False)  # type: ignore[arg-type]
            assert conn.presence["role"] == "viewer"
            assert sock.sent == [{"t": "access", "role": "viewer", "access": "view"}]
    sock = FakeSocket({}, [])
    assert not await ws._recheck(sock, conn)  # type: ignore[arg-type]
    assert sock.sent == [{"t": "access", "role": None, "access": "private"}]
    assert sock.closed == 4403
    # Правка от отозванного участника не применяется и ответа не получает.
    sock = FakeSocket({}, [])
    await ws._apply(sock, conn, {"t": "ops", "cid": "a", "ops": []})  # type: ignore[arg-type]
    assert sock.closed == 4403


@pytest.mark.asyncio
async def test_channel_failure_closes_socket(api: Api, connect: Connect) -> None:
    project = await _project(api)
    sock = await connect(
        _cookie(project.owner_id),
        str(project.id),
        [{"t": "ping"}, {"t": "ping"}],
        channel=[redis.ConnectionError("нет связи")],
    )
    assert sock.closed == 1011


@pytest.mark.asyncio
async def test_edit_failures(
    api: Api, monkeypatch: pytest.MonkeyPatch, connect: Connect
) -> None:
    """Проект удалили во время правки; неожиданный сбой не рвёт соединение."""
    project = await _project(api)

    async def gone(*_args: Any) -> tuple[int, Deck]:
        raise NoResultFound

    monkeypatch.setattr(service, "apply_ops", gone)
    sock = await connect(
        _cookie(project.owner_id),
        str(project.id),
        [{"t": "ops", "cid": "a", "ops": [_title_op("x")]}],
    )
    assert sock.of("access")[-1] == {"t": "access", "role": None, "access": "private"}
    assert sock.closed == 4404

    async def broken(*_args: Any) -> tuple[int, Deck]:
        raise KeyError

    monkeypatch.setattr(service, "apply_ops", broken)
    sock = await connect(
        _cookie(project.owner_id),
        str(project.id),
        [{"t": "ops", "cid": "b", "ops": [_title_op("x")]}, {"t": "ping"}],
    )
    assert sock.of("reject") == [
        {"t": "reject", "cid": "b", "error": "Не удалось сохранить правку"}
    ]
    assert sock.of("pong") == [{"t": "pong"}]
