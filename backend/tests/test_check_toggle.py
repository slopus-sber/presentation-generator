"""Переключатель проверки по докладу.

По теме (без доклада) проверка после генерации выключена сама: сверять не с чем.
Сотрудник с правом правки включает и выключает её; отчёт уходит всем участникам.
"""

import uuid
from typing import Any

import httpx
import pytest
from api_harness import Api, api
from pg_api import results
from pg_api.db import DeckRow, Run
from pg_core.factcheck import build_index
from pg_core.models import Deck, Item, JobResult, Segment, Slide
from sqlalchemy import select

__all__ = ["api"]

REPORT = "Итоги года. В работе семинара приняли участие 65 педагогов."


def _deck() -> Deck:
    return Deck(
        title="Итоги года",
        slides=[
            Slide(
                id="s1",
                kind="bullets",
                title=[Segment(text="Главное")],
                items=[Item(id="i1", text=[Segment(text="Пришли 56 педагогов")])],
            )
        ],
    )


async def _generate(
    api: Api, monkeypatch: pytest.MonkeyPatch, *, with_file: bool
) -> str:
    """Создаёт проект и доводит генерацию до конца так, как это делает generator."""
    files = {"files": ("доклад.txt", REPORT.encode(), "text/plain")}
    resp = await api.client.post(
        "/api/projects",
        data={"prompt": "Итоги года", "slides": "0"},
        files=files if with_file else None,
    )
    assert resp.status_code == httpx.codes.CREATED, resp.text
    pid: str = resp.json()["id"]
    async with api.session() as db:
        run = (await db.execute(select(Run))).scalars().one()
    index = build_index([REPORT] if with_file else [], has_report=with_file)
    monkeypatch.setattr(results, "Session", api.session)
    await results.handle(
        JobResult(
            kind="generate",
            run_id=str(run.id),
            project_id=pid,
            ok=True,
            deck=_deck(),
            check_index=index,
        )
    )
    return pid


async def _check(api: Api, pid: str) -> dict[str, Any]:
    body = (await api.client.get(f"/api/projects/{pid}")).json()
    report: dict[str, Any] = body["check"]
    return report


@pytest.mark.asyncio
async def test_topic_deck_has_check_off(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    await api.register()
    pid = await _generate(api, monkeypatch, with_file=False)
    report = await _check(api, pid)
    assert report["enabled"] is False
    assert report["has_report"] is False
    # Выключенная проверка не ставит отметок.
    assert report["entries"] == []
    [deck_event] = api.events_of("deck")
    assert deck_event["check"]["enabled"] is False


@pytest.mark.asyncio
async def test_report_deck_has_check_on(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    await api.register()
    pid = await _generate(api, monkeypatch, with_file=True)
    report = await _check(api, pid)
    assert report["enabled"] is True
    assert [(e["text"], e["ok"]) for e in report["entries"]] == [("56", False)]


@pytest.mark.asyncio
async def test_toggle_check_on_and_off(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    await api.register()
    pid = await _generate(api, monkeypatch, with_file=False)
    on = await api.client.put(f"/api/projects/{pid}/check", json={"enabled": True})
    assert on.status_code == httpx.codes.OK, on.text
    report = on.json()["check"]
    assert report["enabled"] is True
    # По теме всё отмечено «не подтверждено»: доклада нет.
    assert [(e["text"], e["ok"]) for e in report["entries"]] == [("56", False)]
    assert api.events_of("check")[-1]["report"] == report
    assert (await _check(api, pid))["enabled"] is True

    off = await api.client.put(f"/api/projects/{pid}/check", json={"enabled": False})
    assert off.json()["check"]["enabled"] is False
    assert off.json()["check"]["entries"] == []
    assert api.events_of("check")[-1]["report"]["enabled"] is False
    assert (await _check(api, pid))["enabled"] is False


@pytest.mark.asyncio
async def test_viewer_cannot_toggle(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    await api.register()
    pid = await _generate(api, monkeypatch, with_file=True)
    shared = await api.client.put(
        f"/api/projects/{pid}/access", json={"access": "view"}
    )
    token = shared.json()["share_token"]
    api.client.cookies.clear()
    await api.client.post(f"/api/shared/{token}")
    resp = await api.client.put(f"/api/projects/{pid}/check", json={"enabled": False})
    assert resp.status_code == httpx.codes.FORBIDDEN
    assert (await _check(api, pid))["enabled"] is True


@pytest.mark.asyncio
async def test_toggle_needs_ready_deck_with_index(api: Api) -> None:
    await api.register()
    resp = await api.client.post(
        "/api/projects", data={"prompt": "Итоги года", "slides": "0"}
    )
    pid = resp.json()["id"]
    early = await api.client.put(f"/api/projects/{pid}/check", json={"enabled": True})
    assert early.status_code == httpx.codes.CONFLICT
    # Проект, созданный до автопроверки: индекса доклада нет.
    async with api.session() as db:
        db.add(
            DeckRow(
                project_id=uuid.UUID(pid),
                document=_deck().model_dump(mode="json"),
                revision=1,
            )
        )
        await db.commit()
    old = await api.client.put(f"/api/projects/{pid}/check", json={"enabled": True})
    assert old.status_code == httpx.codes.CONFLICT
    assert "заново" in old.json()["detail"]
