"""HTTP API: сессия и аккаунты, проекты, сообщения чата, экспорт."""

import re
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pg_core.models import TOPIC_MAX_CHARS, Deck, EditJob, ExportJob, GenerateJob, SourceFile
from pg_core.storage import PPTX_MIME, Storage
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from . import auth, bus, service
from .db import DeckRow, Export, Message, Principal, Project, Run, Session, Source, User

ALLOWED = {".docx", ".pdf", ".pptx", ".txt", ".md"}
MAX_FILE_MB = 30
MAX_FILES = 10

router = APIRouter(prefix="/api")
storage = Storage.from_env()


async def get_db():
    async with Session() as db:
        yield db


Db = Annotated[AsyncSession, Depends(get_db)]


async def me(request: Request, response: Response, db: Db) -> Principal:
    principal = await auth.current_principal(request, response, db)
    await db.commit()
    return principal


Me = Annotated[Principal, Depends(me)]


async def _own(db: AsyncSession, principal: Principal, project_id: str) -> Project:
    try:
        pid = uuid.UUID(project_id)
    except ValueError:
        raise HTTPException(404, "Презентация не найдена") from None
    project = await db.get(Project, pid)
    if project is None or project.owner_id != principal.id:
        raise HTTPException(404, "Презентация не найдена")
    return project


def _safe_name(name: str) -> str:
    """Имя файла без опасных символов; длинное обрезается по основе, расширение сохраняется."""
    p = Path(Path(name or "file").name)
    stem = re.sub(r"[^\w.\- ()]+", "_", p.stem)[:100] or "file"
    suffix = re.sub(r"[^\w.]+", "", p.suffix)[:10]
    return stem + suffix


# --- Сессия и аккаунты ---


async def _user_view(db: AsyncSession, principal: Principal) -> dict[str, Any]:
    user = await db.get(User, principal.user_id) if principal.user_id else None
    return {"user": {"id": str(user.id), "email": user.email, "name": user.name} if user else None}


@router.get("/me")
async def get_me(db: Db, principal: Me) -> dict[str, Any]:
    return await _user_view(db, principal)


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class RegisterIn(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=200)
    name: str = Field(default="", max_length=200)


class LoginIn(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=200)


def _check_email(email: str) -> str:
    email = email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(422, "Проверьте адрес почты: он должен быть вида name@example.ru")
    return email


@router.post("/auth/register")
async def register(body: RegisterIn, request: Request, response: Response, db: Db) -> dict[str, Any]:
    email = _check_email(body.email)
    if len(body.password) < 8:
        raise HTTPException(422, "Пароль должен быть не короче 8 символов")
    if (await db.execute(select(User).where(User.email == email))).scalar_one_or_none():
        raise HTTPException(409, "Аккаунт с такой почтой уже есть — войдите")
    guest = await auth.current_principal(request, response, db, create=False)
    user = User(email=email, name=body.name.strip(), password_hash=auth.hash_password(body.password))
    db.add(user)
    try:
        await db.flush()
    except IntegrityError:  # та же почта зарегистрирована параллельным запросом
        await db.rollback()
        raise HTTPException(409, "Аккаунт с такой почтой уже есть — войдите") from None
    owner = await auth.principal_of(db, user)
    moved = await auth.claim(db, guest, owner)
    await db.commit()
    auth.set_cookie(response, owner.id)
    return {**await _user_view(db, owner), "moved": moved}


@router.post("/auth/login")
async def login(body: LoginIn, request: Request, response: Response, db: Db) -> dict[str, Any]:
    user = (await db.execute(select(User).where(User.email == _check_email(body.email)))).scalar_one_or_none()
    if user is None or not auth.check_password(user.password_hash, body.password):
        raise HTTPException(401, "Неверная почта или пароль")
    guest = await auth.current_principal(request, response, db, create=False)
    owner = await auth.principal_of(db, user)
    moved = await auth.claim(db, guest, owner)
    await db.commit()
    auth.set_cookie(response, owner.id)
    return {**await _user_view(db, owner), "moved": moved}


@router.post("/auth/logout")
async def logout(response: Response, db: Db) -> dict[str, Any]:
    guest = Principal()
    db.add(guest)
    await db.commit()
    auth.set_cookie(response, guest.id)
    return {"user": None}


# --- Проекты ---


@router.get("/projects")
async def list_projects(db: Db, principal: Me) -> list[dict[str, Any]]:
    rows = (await db.execute(select(Project).where(Project.owner_id == principal.id).order_by(Project.updated_at.desc()))).scalars()
    projects = list(rows)
    decks = {
        d.project_id: d
        for d in (await db.execute(select(DeckRow).where(DeckRow.project_id.in_([p.id for p in projects])))).scalars()
    }
    out = []
    for p in projects:
        view = service.project_brief(p)
        d = decks.get(p.id)
        if d and d.document.get("slides"):
            view["cover"] = d.document["slides"][0]  # титульный слайд для миниатюры
        out.append(view)
    return out


@router.post("/projects", status_code=201)
async def create_project(
    db: Db,
    principal: Me,
    prompt: Annotated[str, Form(max_length=200_000)] = "",
    slides: Annotated[int, Form(ge=5, le=20)] = 10,
    speaker: Annotated[str, Form(max_length=200)] = "",
    files: Annotated[list[UploadFile] | None, File()] = None,
) -> dict[str, Any]:
    files = [f for f in (files or []) if f.filename]
    if not prompt.strip() and not files:
        raise HTTPException(422, "Напишите тему, вставьте текст доклада или прикрепите файл")
    if len(files) > MAX_FILES:
        raise HTTPException(422, f"Можно прикрепить не больше {MAX_FILES} файлов")

    # Все файлы проверяем до загрузки в хранилище: иначе отказ на втором файле оставил бы первый сиротой.
    loaded: list[tuple[str, bytes]] = []
    for f in files:
        name = _safe_name(f.filename)
        if Path(name).suffix.lower() not in ALLOWED:
            raise HTTPException(422, f"«{name}»: поддерживаются DOCX, PDF, PPTX и TXT")
        data = await f.read(MAX_FILE_MB * 1024 * 1024 + 1)
        if len(data) > MAX_FILE_MB * 1024 * 1024:
            raise HTTPException(413, f"«{name}» больше {MAX_FILE_MB} МБ")
        loaded.append((name, data))

    first_line = prompt.strip().splitlines()[0][:120] if prompt.strip() else Path(files[0].filename).stem[:120]
    project = Project(owner_id=principal.id, title=first_line or "Новая презентация", status="generating")
    db.add(project)
    await db.flush()

    sources: list[SourceFile] = []
    for i, (name, data) in enumerate(loaded):
        key = f"projects/{project.id}/sources/{i}-{uuid.uuid4().hex[:8]}{Path(name).suffix.lower()}"
        await storage.put(key, data)
        db.add(Source(project_id=project.id, name=name, s3_key=key, size=len(data)))
        sources.append(SourceFile(key=key, name=name))

    meta = {"files": [s.name for s in sources], "slides": slides}
    if speaker.strip():
        meta["speaker"] = speaker.strip()
    await service.add_message(db, project.id, "user", prompt.strip(), meta)
    run = Run(project_id=project.id, kind="generate", status="queued")
    db.add(run)
    await db.commit()
    await bus.enqueue(
        GenerateJob(run_id=str(run.id), project_id=str(project.id), prompt=prompt, sources=sources, slides=slides, speaker=speaker.strip())
    )
    return service.project_brief(project)


@router.get("/projects/{project_id}")
async def get_project(project_id: str, db: Db, principal: Me) -> dict[str, Any]:
    project = await _own(db, principal, project_id)
    deck = await db.get(DeckRow, project.id)
    run = await service.active_run(db, project.id)
    await db.commit()  # active_run мог закрыть потерянный запуск
    messages = (await db.execute(select(Message).where(Message.project_id == project.id).order_by(Message.created_at))).scalars()
    sources = (await db.execute(select(Source).where(Source.project_id == project.id).order_by(Source.created_at))).scalars()
    return {
        **service.project_brief(project),
        "deck": deck.document if deck else None,
        "revision": deck.revision if deck else 0,
        "messages": [service.message_view(m) for m in messages],
        "sources": [{"id": str(s.id), "name": s.name, "size": s.size} for s in sources],
        "active_run": run,
    }


@router.delete("/projects/{project_id}", status_code=204)
async def delete_project(project_id: str, db: Db, principal: Me) -> Response:
    project = await _own(db, principal, project_id)
    await db.execute(delete(Project).where(Project.id == project.id))
    await db.commit()
    await storage.delete_prefix(f"projects/{project.id}/")
    return Response(status_code=204)


class MessageIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    slide: int | None = Field(default=None, ge=1, le=100)  # слайд, открытый в редакторе


@router.post("/projects/{project_id}/messages", status_code=201)
async def post_message(project_id: str, body: MessageIn, db: Db, principal: Me) -> dict[str, Any]:
    """Сообщение в чат: правка готовой презентации словами или повтор генерации, если её ещё нет."""
    project = await _own(db, principal, project_id)
    # Блокировка строки проекта: две быстрые отправки (двойной клик, две вкладки) не создадут два задания.
    await db.execute(select(Project.id).where(Project.id == project.id).with_for_update())
    if await service.active_run(db, project.id):
        raise HTTPException(409, "Дождитесь, пока закончится предыдущий запрос")
    msg = await service.add_message(db, project.id, "user", body.text.strip())
    deck_row = await db.get(DeckRow, project.id)
    if deck_row is None:
        # Генерация не удалась раньше: повторяем с исходными материалами, объёмом и докладчиком.
        srcs = list((await db.execute(select(Source).where(Source.project_id == project.id))).scalars())
        first = (
            await db.execute(select(Message).where(Message.project_id == project.id, Message.role == "user").order_by(Message.created_at).limit(1))
        ).scalar_one()
        meta = first.meta or {}
        prompt = first.text
        topic = not srcs and len(prompt) <= TOPIC_MAX_CHARS
        if topic:
            # Тема: новое сообщение уточняет её. Доклад, вставленный текстом, остаётся источником как есть.
            prompt = f"{prompt}\n{body.text.strip()}".strip()
        run = Run(project_id=project.id, kind="generate", status="queued")
        db.add(run)
        project.status = "generating"
        await db.commit()
        await bus.enqueue(
            GenerateJob(
                run_id=str(run.id),
                project_id=str(project.id),
                prompt=prompt,
                sources=[SourceFile(key=s.s3_key, name=s.name) for s in srcs],
                slides=int(meta.get("slides", 10)),
                speaker=str(meta.get("speaker", "")),
                topic=topic,
            )
        )
    else:
        run = Run(project_id=project.id, kind="edit", status="queued", revision=deck_row.revision)
        db.add(run)
        await db.commit()
        await bus.enqueue(
            EditJob(
                run_id=str(run.id),
                project_id=str(project.id),
                instruction=body.text,
                deck=Deck.model_validate(deck_row.document),
                revision=deck_row.revision,
                focus_slide=body.slide,
            )
        )
    view = service.message_view(msg)
    await bus.publish(str(project.id), {"t": "message", "message": view})
    await bus.publish(str(project.id), {"t": "run", "run_id": str(run.id), "kind": run.kind, "status": "queued", "stage": 0, "message": ""})
    return view


# --- Экспорт ---


@router.post("/projects/{project_id}/exports")
async def request_export(project_id: str, db: Db, principal: Me) -> dict[str, Any]:
    """Готовый PPTX для текущей ревизии или запуск сборки; о готовности сообщит WebSocket (событие export)."""
    project = await _own(db, principal, project_id)
    deck_row = await db.get(DeckRow, project.id)
    if deck_row is None:
        raise HTTPException(409, "Презентация ещё не готова")
    ready = (
        await db.execute(select(Export).where(Export.project_id == project.id, Export.revision == deck_row.revision).limit(1))
    ).scalar_one_or_none()
    if ready:
        return {"ready": True, "export_id": str(ready.id)}
    run = Run(project_id=project.id, kind="export", status="queued", revision=deck_row.revision)
    db.add(run)
    await db.commit()
    await bus.enqueue(
        ExportJob(run_id=str(run.id), project_id=str(project.id), deck=Deck.model_validate(deck_row.document), revision=deck_row.revision)
    )
    return {"ready": False, "run_id": str(run.id)}


@router.get("/exports/{export_id}/file")
async def download_export(export_id: str, db: Db, principal: Me) -> StreamingResponse:
    try:
        export = await db.get(Export, uuid.UUID(export_id))
    except ValueError:
        export = None
    if export is None:
        raise HTTPException(404, "Файл не найден")
    project = await _own(db, principal, str(export.project_id))
    data = await storage.get(export.s3_key)
    filename = _safe_name(project.title)[:80] or "Презентация"
    return StreamingResponse(
        iter([data]),
        media_type=PPTX_MIME,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}.pptx"},
    )


@router.get("/health")
async def health(db: Db) -> dict[str, str]:
    await bus.r.ping()
    await db.execute(select(1))
    return {"status": "ok", "time": datetime.now(UTC).isoformat()}
