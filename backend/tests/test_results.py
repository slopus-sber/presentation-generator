"""Итоги заданий generator в api и доставка экспорта на Яндекс Диск.

База — SQLite из api_harness, Redis и хранилище — в памяти.
"""

import asyncio
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from api_harness import Api, MemoryStorage, api
from pg_api import bus, disk, results, service, yandex
from pg_api.db import (
    DeckOp,
    DeckRow,
    Export,
    Message,
    Principal,
    Project,
    Run,
    YandexDisk,
)
from pg_core.models import CONTRACT_VERSION, Deck, Item, JobResult, Segment, Slide
from pg_core.ops import OpError
from sqlalchemy import select

__all__ = ["api"]


def _deck(title: str = "Итоги года", n: int = 2) -> Deck:
    slides = [Slide(id="t", kind="title", title=[Segment(text=title)])]
    slides += [
        Slide(
            id=f"s{k}",
            kind="bullets",
            title=[Segment(text=f"Слайд {k}")],
            items=[Item(id=f"i{k}", text=[Segment(text="Работает 125 школ")])],
        )
        for k in range(2, n + 1)
    ]
    return Deck(title=title, slides=slides)


class Env:
    """Проект с запуском и всё, что нужно для приёма его итога."""

    def __init__(self, api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
        self.api = api
        self.storage = MemoryStorage()
        monkeypatch.setattr(results, "Session", api.session)
        monkeypatch.setattr(disk, "Session", api.session)
        monkeypatch.setattr(disk, "storage", self.storage)
        self.project_id = uuid.uuid4()
        self.owner_id = uuid.uuid4()

    async def project(self, *, deck: Deck | None = None, revision: int = 1) -> None:
        async with self.api.session() as db:
            db.add(Principal(id=self.owner_id))
            await db.flush()
            db.add(Project(id=self.project_id, owner_id=self.owner_id, status="ready"))
            await db.flush()
            if deck is not None:
                db.add(
                    DeckRow(
                        project_id=self.project_id,
                        document=deck.model_dump(mode="json"),
                        revision=revision,
                    )
                )
            await db.commit()

    async def run(self, kind: str, status: str = "running", **extra: Any) -> str:
        run_id = uuid.uuid4()
        async with self.api.session() as db:
            db.add(
                Run(
                    id=run_id,
                    project_id=self.project_id,
                    kind=kind,
                    status=status,
                    **extra,
                )
            )
            await db.commit()
        return str(run_id)

    def result(self, kind: str, run_id: str, **fields: Any) -> JobResult:
        return JobResult.model_validate(
            {
                "kind": kind,
                "run_id": run_id,
                "project_id": str(self.project_id),
                "ok": True,
                **fields,
            }
        )

    def events(self, kind: str) -> list[dict[str, Any]]:
        return self.api.events_of(kind)

    async def get(self, model: type[Any], key: Any) -> Any:
        async with self.api.session() as db:
            return await db.get(model, key)

    async def messages(self) -> list[Message]:
        async with self.api.session() as db:
            rows = await db.execute(select(Message).order_by(Message.created_at))
            return list(rows.scalars())


@pytest.fixture
def env(api: Api, monkeypatch: pytest.MonkeyPatch) -> Env:
    return Env(api, monkeypatch)


@pytest.mark.asyncio
async def test_generated_creates_and_replaces_deck(env: Env) -> None:
    await env.project()
    first = await env.run("generate")
    await results.handle(env.result("generate", first, deck=_deck(n=3)))
    row = await env.get(DeckRow, env.project_id)
    assert row.revision == 1
    project = await env.get(Project, env.project_id)
    assert (project.status, project.title, project.slide_count) == (
        "ready",
        "Итоги года",
        3,
    )
    run = await env.get(Run, uuid.UUID(first))
    assert run.status == "done"
    assert run.finished_at is not None
    assert env.events("deck")[0]["revision"] == 1
    assert env.events("message")[0]["message"]["text"].startswith("Готово: 3 слайда.")
    assert env.events("run")[0]["status"] == "done"

    # Повторная генерация успела раньше: документ заменяется новой ревизией.
    second = await env.run("generate")
    await results.handle(env.result("generate", second, deck=_deck("Новое", n=2)))
    row = await env.get(DeckRow, env.project_id)
    assert row.revision == 2
    assert row.document["title"] == "Новое"


@pytest.mark.asyncio
async def test_generation_error(env: Env) -> None:
    await env.project()
    run_id = await env.run("generate")
    await results.handle(
        env.result("generate", run_id, ok=False, error="Доклад пустой")
    )
    project = await env.get(Project, env.project_id)
    assert project.status == "error"
    text = env.events("message")[0]["message"]["text"]
    assert "Доклад пустой." in text
    assert env.events("run")[0]["status"] == "error"


@pytest.mark.asyncio
async def test_deleted_project_and_closed_run(env: Env) -> None:
    env.storage.files[f"projects/{env.project_id}/context.json"] = b"{}"
    # Проекта уже нет: файлы, дописанные generator, удаляются.
    await results.handle(env.result("generate", str(uuid.uuid4()), deck=_deck()))
    assert env.storage.files == {}
    assert env.api.events == []

    await env.project(deck=_deck())
    run_id = await env.run("generate", status="error")
    # Запуск уже закрыт как потерянный: опоздавший итог пропускается.
    await results.handle(env.result("generate", run_id, deck=_deck("Опоздал")))
    row = await env.get(DeckRow, env.project_id)
    assert row.document["title"] == "Итоги года"
    assert env.api.events == []


@pytest.mark.asyncio
async def test_edit_keeps_user_changes(env: Env) -> None:
    await env.project(deck=_deck(n=3), revision=1)
    # Пока ассистент работал, человек поправил слайд и удалил другой.
    async with env.api.session() as db:
        kept = _deck(n=3).slides[1].model_copy(update={"notes": "Ручная заметка"})
        for revision, op in (
            (2, {"type": "update_slide", "slide": kept.model_dump(mode="json")}),
            (3, {"type": "delete_slide", "id": "s9"}),
        ):
            db.add(
                DeckOp(
                    project_id=env.project_id,
                    revision=revision,
                    op=op,
                    author="user",
                )
            )
        row = await db.get(DeckRow, env.project_id)
        assert row is not None
        row.revision = 3
        await db.commit()
    run_id = await env.run("edit")
    await results.handle(
        env.result(
            "edit", run_id, deck=_deck("Правка", n=3), revision=1, reply="Готово."
        )
    )
    ops = env.events("ops")[0]
    assert ops["author"] == "assistant"
    assert ops["revision"] == 5
    row = await env.get(DeckRow, env.project_id)
    assert row.document["title"] == "Правка"
    assert row.document["slides"][1]["notes"] == "Ручная заметка"
    reply = env.events("message")[0]["message"]["text"]
    assert reply == (
        "Готово. Ваши правки, сделанные за это время, сохранены. "
        "1 ручная правка не применилась: ассистент убрал слайды, "
        "к которым они относились."
    )


@pytest.mark.asyncio
async def test_edit_failures(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    await env.project(deck=_deck())
    run_id = await env.run("edit")
    await results.handle(env.result("edit", run_id, ok=False, error="Не понял"))
    text = env.events("message")[0]["message"]["text"]
    assert (
        text == "Не получилось выполнить просьбу — презентация не изменилась. Не понял."
    )

    async def broken(*_args: Any) -> tuple[int, Deck]:
        raise OpError

    monkeypatch.setattr(service, "apply_ops", broken)
    run_id = await env.run("edit")
    await results.handle(env.result("edit", run_id, deck=_deck(), revision=1))
    text = env.events("message")[-1]["message"]["text"]
    assert text == "Не получилось применить правку. Попробуйте ещё раз."


@pytest.mark.asyncio
async def test_exports(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    await env.project(deck=_deck())
    run_id = await env.run("export")
    await results.handle(
        env.result(
            "export", run_id, export_key="k.pdf", export_format="pdf", revision=1
        )
    )
    export = env.events("export")[0]
    assert (export["ok"], export["format"], export["revision"]) == (True, "pdf", 1)

    run_id = await env.run("export")
    await results.handle(
        env.result("export", run_id, ok=False, error="Нет места", export_format="docx")
    )
    assert env.events("export")[-1] == {
        "t": "export",
        "ok": False,
        "error": "Нет места",
        "format": "docx",
    }

    # Экспорт заказан на Диск: ошибка идёт событием Диска, файл — загрузкой.
    run_id = await env.run("export")
    await disk.remember(run_id, env.owner_id)
    await results.handle(env.result("export", run_id, ok=False, error="Сбой"))
    assert env.events("disk") == [{"t": "disk", "ok": False, "error": "Сбой"}]

    spawned: list[tuple[uuid.UUID, uuid.UUID, uuid.UUID]] = []
    monkeypatch.setattr(disk, "spawn", lambda *args: spawned.append(args))
    run_id = await env.run("export")
    await disk.remember(run_id, env.owner_id)
    await results.handle(env.result("export", run_id, export_key="k.pptx"))
    assert len(spawned) == 1
    assert spawned[0][0] == env.project_id
    assert spawned[0][2] == env.owner_id


class QueueRedis:
    """Очередь итогов: blpop отдаёт заготовленные ответы по очереди."""

    def __init__(self, popped: list[Any]) -> None:
        self.popped = popped
        self.pushed: list[Any] = []

    async def blpop(self, _keys: list[str], **_options: Any) -> Any:
        item = self.popped.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item

    async def lpush(self, _key: str, value: Any) -> int:
        self.pushed.append(value)
        return 1


@pytest.mark.asyncio
async def test_consume_loop(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    await env.project()
    run_id = await env.run("generate")
    good = env.result("generate", run_id, deck=_deck())
    old = good.model_copy(update={"contract_version": CONTRACT_VERSION - 1})
    newer = good.model_dump_json().replace(
        f'"contract_version":{CONTRACT_VERSION}',
        f'"contract_version":{CONTRACT_VERSION + 1}',
    )
    queue = QueueRedis(
        [
            None,
            ("k", newer),
            ("k", old.model_dump_json()),
            ("k", "не json"),
            ("k", good.model_dump_json()),
            asyncio.CancelledError(),
        ]
    )
    monkeypatch.setattr(bus, "r", queue)

    monkeypatch.setattr(results, "FOREIGN_RETRY_SECONDS", 0)
    with pytest.raises(asyncio.CancelledError):
        await results.consume()
    # Итог новой версии вернулся в очередь, старой — пропущен, мусор не уронил цикл.
    assert queue.pushed == [newer]
    assert len(env.events("deck")) == 1


@pytest.mark.asyncio
async def test_reap_lost_runs(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    await env.project()
    old = datetime.now(UTC) - service.STALE_AFTER - timedelta(minutes=1)
    lost = await env.run("generate", created_at=old)
    fresh = await env.run("generate")
    async with env.api.session() as db:
        # Запуск без проекта (удалён) просто пропускается.
        db.add(Run(project_id=uuid.uuid4(), kind="export", created_at=old))
        await db.commit()
    await results._reap_once()
    assert (await env.get(Run, uuid.UUID(lost))).status == "error"
    assert (await env.get(Run, uuid.UUID(fresh))).status == "running"
    assert env.events("run")[0]["status"] == "error"
    assert results.LOST_RUN in env.events("message")[0]["message"]["text"]

    calls: list[str] = []

    async def failing() -> None:
        calls.append("reap")
        if len(calls) == 1:
            raise RuntimeError
        raise asyncio.CancelledError

    monkeypatch.setattr(results, "_reap_once", failing)
    monkeypatch.setattr(results, "REAP_INTERVAL_SECONDS", 0)
    with pytest.raises(asyncio.CancelledError):
        await results.reap()
    assert calls == ["reap", "reap"]


def _uploaded() -> yandex.Uploaded:
    return yandex.Uploaded(
        name="Итоги года.pptx",
        path="disk:/Приложения/Итоги года.pptx",
        folder_url="https://disk.yandex.ru/client/disk",
        docs_url="https://docs.yandex.ru/x",
    )


async def _with_export(env: Env) -> uuid.UUID:
    await env.project(deck=_deck())
    export_id = uuid.uuid4()
    async with env.api.session() as db:
        project = await db.get(Project, env.project_id)
        assert project is not None
        project.title = 'Итоги: год/2025 "план"'
        db.add(
            Export(id=export_id, project_id=env.project_id, revision=1, s3_key="e.pptx")
        )
        db.add(
            YandexDisk(
                principal_id=env.owner_id,
                access_token=yandex.seal("a"),
                refresh_token=yandex.seal("r"),
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            )
        )
        await db.commit()
    env.storage.files["e.pptx"] = b"PK"
    return export_id


@pytest.mark.asyncio
async def test_deliver_to_disk(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    export_id = await _with_export(env)
    uploads: list[tuple[str, str, str, bytes, str]] = []

    async def token(*_args: Any) -> str:
        return "a"

    async def upload(*args: Any) -> yandex.Uploaded:
        uploads.append(args)
        return _uploaded()

    monkeypatch.setattr(disk, "access_token", token)
    monkeypatch.setattr(yandex, "upload", upload)
    await disk.deliver(env.project_id, export_id, env.owner_id)
    # Запрещённые на Диске символы убраны из имени файла.
    assert uploads[0][1] == "Итоги год 2025 план"
    assert env.events("disk")[0]["url"] == "https://docs.yandex.ru/x"

    async def revoked(*_args: Any) -> yandex.Uploaded:
        msg = "Подключите Яндекс Диск заново."
        raise yandex.DiskAuthError(msg)

    monkeypatch.setattr(yandex, "upload", revoked)
    await disk.deliver(env.project_id, export_id, env.owner_id)
    assert env.events("disk")[-1]["reconnect"] is True
    # Отозванный доступ забыт: в следующий раз Диск попросят подключить.
    assert await env.get(YandexDisk, env.owner_id) is None
    await disk.deliver(env.project_id, export_id, env.owner_id)
    assert env.events("disk")[-1] == {
        "t": "disk",
        "ok": False,
        "error": "Подключите Яндекс Диск.",
        "reconnect": True,
    }
    # Экспорт пропал — сообщать нечего.
    await disk.deliver(env.project_id, uuid.uuid4(), env.owner_id)
    assert len(env.events("disk")) == 3


@pytest.mark.asyncio
async def test_deliver_failures(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    export_id = await _with_export(env)

    async def token(*_args: Any) -> str:
        return "a"

    def failing(error: Exception) -> Callable[..., Any]:
        async def upload(*_args: Any) -> yandex.Uploaded:
            raise error

        return upload

    monkeypatch.setattr(disk, "access_token", token)
    monkeypatch.setattr(yandex, "upload", failing(yandex.DiskError("Нет места")))
    await disk.deliver(env.project_id, export_id, env.owner_id)
    assert env.events("disk")[-1] == {"t": "disk", "ok": False, "error": "Нет места"}
    monkeypatch.setattr(yandex, "upload", failing(KeyError("x")))
    await disk.deliver(env.project_id, export_id, env.owner_id)
    assert env.events("disk")[-1]["error"].startswith("Не получилось сохранить")


class _Db:
    """Сессия, у которой нужен только commit."""

    def __init__(self) -> None:
        self.commits = 0

    async def commit(self) -> None:
        self.commits += 1


@pytest.mark.asyncio
async def test_access_token_refresh(monkeypatch: pytest.MonkeyPatch) -> None:
    link = YandexDisk(
        principal_id=uuid.uuid4(),
        access_token=yandex.seal("старый"),
        refresh_token=yandex.seal("r"),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    db = _Db()
    assert await disk.access_token(db, link) == "старый"  # type: ignore[arg-type]
    assert db.commits == 0

    later = datetime.now(UTC) + timedelta(days=1)

    async def refresh(sealed: str) -> yandex.Tokens:
        assert sealed == "r"
        return yandex.Tokens(access="новый", refresh="r2", expires_at=later)

    monkeypatch.setattr(yandex, "refresh", refresh)
    link.expires_at = datetime.now(UTC)
    assert await disk.access_token(db, link) == "новый"  # type: ignore[arg-type]
    assert yandex.unseal(link.refresh_token) == "r2"
    assert link.expires_at == later
    assert db.commits == 1
