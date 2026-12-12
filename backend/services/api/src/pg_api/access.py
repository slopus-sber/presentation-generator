"""Совместный доступ к проекту: роли, ссылка-приглашение, присутствие в редакторе.

Модель простая, как «доступ по ссылке» в облачных редакторах:
- у проекта есть владелец и режим ссылки `access`: private (только владелец),
  view (по ссылке — просмотр), edit (по ссылке — правка);
- кто открыл ссылку `/s/{share_token}`, становится участником проекта
  (ProjectMember), и проект появляется у него в кабинете. Права участника всегда
  берутся из текущего режима: закрыли ссылку — участники теряют доступ,
  вернули — снова видят;
- «Сбросить ссылку» выдаёт новый токен и удаляет участников:
  старая ссылка больше не работает.

Изменение режима рассылается событием {"t": "access"} в канал проекта: открытые
WebSocket-соединения перепроверяют права и закрываются, если доступа больше нет.
"""

import json
import secrets
import time
import uuid
from typing import Any, Literal

from pg_core.queue import project_channel
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from . import bus
from .db import Principal, Project, ProjectMember, User

Access = Literal["private", "view", "edit"]
Role = Literal["owner", "editor", "viewer"]

ACCESS_MODES: tuple[Access, ...] = ("private", "view", "edit")
_RANK: dict[Role, int] = {"viewer": 1, "editor": 2, "owner": 3}


def role_for(
    project: Project, principal_id: uuid.UUID | None, *, is_member: bool
) -> Role | None:
    """Роль посетителя в проекте или None, если доступа нет."""
    if principal_id is not None and project.owner_id == principal_id:
        return "owner"
    if not is_member or project.access == "private":
        return None
    return "editor" if project.access == "edit" else "viewer"


def allows(role: Role | None, need: Role) -> bool:
    """Хватает ли роли для действия, требующего need."""
    return role is not None and _RANK[role] >= _RANK[need]


def new_token() -> str:
    """Случайный токен ссылки-приглашения."""
    return secrets.token_urlsafe(24)


async def is_member(
    db: AsyncSession, project_id: uuid.UUID, principal_id: uuid.UUID
) -> bool:
    """Открывал ли посетитель ссылку на проект."""
    return await db.get(ProjectMember, (project_id, principal_id)) is not None


async def resolve(
    db: AsyncSession, project: Project, principal_id: uuid.UUID | None
) -> Role | None:
    """Роль посетителя в проекте с учётом участия; нет доступа — None."""
    if principal_id is None:
        return None
    if project.owner_id == principal_id:
        return "owner"
    member = await is_member(db, project.id, principal_id)
    return role_for(project, principal_id, is_member=member)


async def join(
    db: AsyncSession, project: Project, principal_id: uuid.UUID
) -> Role | None:
    """Посетитель открыл ссылку: запоминаем его участником. Коммит — на вызывающем."""
    if project.owner_id == principal_id:
        return "owner"
    if project.access == "private":
        return None
    if not await is_member(db, project.id, principal_id):
        db.add(ProjectMember(project_id=project.id, principal_id=principal_id))
        await db.flush()
    return role_for(project, principal_id, is_member=True)


async def claim_memberships(
    db: AsyncSession, guest_id: uuid.UUID, owner_id: uuid.UUID
) -> None:
    """При входе гостя в аккаунт его участие в чужих проектах переходит к аккаунту."""
    already = select(ProjectMember.project_id).where(
        ProjectMember.principal_id == owner_id
    )
    await db.execute(
        delete(ProjectMember).where(
            ProjectMember.principal_id == guest_id,
            ProjectMember.project_id.in_(already),
        )
    )
    await db.execute(
        update(ProjectMember)
        .where(ProjectMember.principal_id == guest_id)
        .values(principal_id=owner_id)
    )
    # Участие в собственных проектах (гость открыл свою же ссылку) не нужно.
    own = select(Project.id).where(Project.owner_id == owner_id)
    await db.execute(
        delete(ProjectMember).where(
            ProjectMember.principal_id == owner_id, ProjectMember.project_id.in_(own)
        )
    )


async def notify(project_id: uuid.UUID) -> None:
    """Права изменились: соединения проекта перепроверят их."""
    await bus.publish(str(project_id), {"t": "access"})


# --- Присутствие: кто сейчас в редакторе ---

# Запись без пинга дольше этого считается оборванной (упал экземпляр api).
PRESENCE_TTL = 90
PRESENCE_KEY_TTL = 24 * 3600


def presence_key(project_id: str) -> str:
    """Ключ Redis со списком присутствующих в проекте."""
    return f"pg:presence:{project_id}"


async def display_name(db: AsyncSession, principal_id: uuid.UUID) -> str:
    """Имя для списка присутствующих: имя аккаунта, почта или «Гость»."""
    principal = await db.get(Principal, principal_id)
    if principal is not None and principal.user_id is not None:
        user = await db.get(User, principal.user_id)
        if user is not None:
            return user.name or (user.email or "Участник").split("@")[0]
    return "Гость"


async def presence_list(project_id: str) -> list[dict[str, Any]]:
    """Кто сейчас в редакторе; оборванные записи удаляются."""
    raw = await bus.r.hgetall(presence_key(project_id))
    now = time.time()
    alive: list[dict[str, Any]] = []
    stale: list[bytes | str] = []
    for conn, value in raw.items():
        entry = json.loads(value)
        if now - entry.get("at", 0) < PRESENCE_TTL:
            alive.append(entry)
        else:
            stale.append(conn)
    if stale:
        await bus.r.hdel(presence_key(project_id), *stale)
    alive.sort(key=lambda e: e.get("since", 0))
    return [{k: e.get(k) for k in ("conn", "principal", "name", "role")} for e in alive]


async def presence_touch(project_id: str, entry: dict[str, Any]) -> None:
    """Отмечает соединение живым."""
    entry["at"] = time.time()
    key = presence_key(project_id)
    await bus.r.hset(key, entry["conn"], json.dumps(entry, ensure_ascii=False))
    await bus.r.expire(key, PRESENCE_KEY_TTL)


async def presence_leave(project_id: str, conn: str) -> None:
    """Соединение закрылось."""
    await bus.r.hdel(presence_key(project_id), conn)


async def presence_broadcast(project_id: str) -> None:
    """Рассылает список присутствующих в канал проекта."""
    await bus.r.publish(
        project_channel(project_id),
        json.dumps(
            {"t": "presence", "users": await presence_list(project_id)},
            ensure_ascii=False,
        ),
    )
