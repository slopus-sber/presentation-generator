"""HTTP API: сессия и аккаунты, проекты, совместный доступ, сообщения чата, экспорт."""

import re
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import RedirectResponse, StreamingResponse
from pg_core.models import (
    TOPIC_MAX_CHARS,
    Deck,
    EditJob,
    ExportFormat,
    ExportJob,
    GenerateJob,
    SourceFile,
    Target,
)
from pg_core.storage import EXPORT_MIME, Storage, export_suffix
from pg_core.targets import MAX_TARGETS, Resolved, resolve
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from . import access, auth, bus, checks, disk, service, speech, yandex
from .db import (
    DeckRow,
    Export,
    Message,
    Principal,
    Project,
    ProjectMember,
    Run,
    Session,
    Source,
    User,
    YandexDisk,
)

ALLOWED = {".docx", ".pdf", ".pptx", ".txt", ".md"}
MAX_FILE_MB = 30
MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024
MAX_FILES = 10
# Запись голоса: лимит Whisper — 25 МБ, это десятки минут речи в Opus.
MAX_VOICE_BYTES = 25 * 1024 * 1024
MIN_PASSWORD = 8

router = APIRouter(prefix="/api")
storage = Storage.from_env()


async def get_db() -> AsyncIterator[AsyncSession]:
    """Сессия базы на время запроса."""
    async with Session() as db:
        yield db


Db = Annotated[AsyncSession, Depends(get_db)]


async def me(request: Request, response: Response, db: Db) -> Principal:
    """Посетитель запроса: по cookie сессии или новый гость."""
    principal = await auth.current_principal(request, response, db)
    await db.commit()
    return principal


Me = Annotated[Principal, Depends(me)]


NOT_FOUND = "Презентация не найдена или доступ к ней закрыт"
READ_ONLY = (
    "У вас доступ только на просмотр — "
    "попросите владельца открыть доступ на редактирование"
)
OWNER_ONLY = "Это может сделать только владелец презентации"
BUSY = "Дождитесь, пока закончится предыдущий запрос"
# 0 — «Авто»: число слайдов выбирает модель по объёму материалов.
DEFAULT_SLIDES = 0
YANDEX_OFF = "Сохранение на Яндекс Диск сейчас недоступно"
# Вручную — от MIN_SLIDES до MAX_SLIDES вместе с титульным и финальным.
MIN_SLIDES = 5
MAX_SLIDES = 20
NOT_READY = "Презентация ещё не готова"
NO_CHECK = (
    "Проверка цифр, дат и фамилий есть только у новых презентаций. "
    "Создайте эту заново из того же доклада"
)

# Ответ 422 сохраняет схему ошибки валидации FastAPI.
_VALIDATION = {
    "application/json": {"schema": {"$ref": "#/components/schemas/HTTPValidationError"}}
}

# Ошибки доступа к проекту из _open: 404 — нет доступа, 403 — мало прав.
_NO_PROJECT = {"description": NOT_FOUND}
_NO_RIGHTS = {"description": "Недостаточно прав"}


async def _open(
    db: AsyncSession, principal: Principal, project_id: str
) -> tuple[Project, access.Role]:
    """Проект и роль посетителя; нет доступа — 404 (не выдаём, что проект есть)."""
    try:
        pid = uuid.UUID(project_id)
    except ValueError:
        raise HTTPException(404, NOT_FOUND) from None
    project = await db.get(Project, pid)
    role = (
        await access.resolve(db, project, principal.id) if project is not None else None
    )
    if project is None or role is None:
        raise HTTPException(404, NOT_FOUND)
    return project, role


def _require(role: access.Role, need: access.Role) -> None:
    """Мало прав для действия — 403."""
    if not access.allows(role, need):
        raise HTTPException(403, OWNER_ONLY if need == "owner" else READ_ONLY)


def _sharing_view(project: Project, role: access.Role) -> dict[str, Any]:
    """Режим доступа; токен ссылки видит только владелец.

    Так участник не может переслать отозванную ссылку.
    """
    view: dict[str, Any] = {"role": role, "access": project.access}
    if role == "owner":
        view["share_token"] = project.share_token
    return view


def _safe_name(name: str) -> str:
    """Имя файла без каталогов и служебных символов.

    Длинное имя обрезается по основе, расширение сохраняется.
    """
    p = Path(Path(name or "file").name)
    stem = re.sub(r"[^\w.\- ()]+", "_", p.stem)[:100] or "file"
    suffix = re.sub(r"[^\w.]+", "", p.suffix)[:10]
    return stem + suffix


# --- Сессия и аккаунты ---


async def _user_view(db: AsyncSession, principal: Principal) -> dict[str, Any]:
    """Аккаунт посетителя для клиента; гость — user: null."""
    user = await db.get(User, principal.user_id) if principal.user_id else None
    return {
        "user": {"id": str(user.id), "email": user.email, "name": user.name}
        if user
        else None
    }


@router.get("/me")
async def get_me(db: Db, principal: Me) -> dict[str, Any]:
    """Текущий аккаунт."""
    return await _user_view(db, principal)


def _is_email(email: str) -> bool:
    """Адрес вида name@host.zone: одна @, без пробелов, в домене есть точка внутри."""
    local, at, domain = email.partition("@")
    return (
        bool(at and local)
        and "@" not in domain
        and "." in domain[1:-1]
        and not any(c.isspace() for c in email)
    )


class RegisterIn(BaseModel):
    """Данные регистрации."""

    email: str = Field(max_length=320)
    password: str = Field(max_length=200)
    name: str = Field(default="", max_length=200)


class LoginIn(BaseModel):
    """Данные входа."""

    email: str = Field(max_length=320)
    password: str = Field(max_length=200)


def _check_email(email: str) -> str:
    """Адрес почты в нижнем регистре; неверный — 422."""
    email = email.strip().lower()
    if not _is_email(email):
        raise HTTPException(
            422, "Проверьте адрес почты: он должен быть вида name@example.ru"
        )
    return email


@router.post(
    "/auth/register",
    responses={
        409: {"description": "Аккаунт с такой почтой уже есть"},
        422: {
            "description": "Неверная почта или слишком короткий пароль",
            "content": _VALIDATION,
        },
    },
)
async def register(
    body: RegisterIn, request: Request, response: Response, db: Db
) -> dict[str, Any]:
    """Регистрация; проекты гостя переходят в новый аккаунт."""
    email = _check_email(body.email)
    if len(body.password) < MIN_PASSWORD:
        raise HTTPException(422, "Пароль должен быть не короче 8 символов")
    if (await db.execute(select(User).where(User.email == email))).scalar_one_or_none():
        raise HTTPException(409, "Аккаунт с такой почтой уже есть — войдите")
    guest = await auth.known_principal(request, db)
    user = User(
        email=email,
        name=body.name.strip(),
        password_hash=auth.hash_password(body.password),
    )
    db.add(user)
    try:
        await db.flush()
    except IntegrityError:
        # Та же почта зарегистрирована параллельным запросом.
        await db.rollback()
        raise HTTPException(409, "Аккаунт с такой почтой уже есть — войдите") from None
    owner = await auth.principal_of(db, user)
    moved = await auth.claim(db, guest, owner)
    await db.commit()
    auth.set_cookie(response, owner.id)
    return {**await _user_view(db, owner), "moved": moved}


@router.post(
    "/auth/login",
    responses={
        401: {"description": "Неверная почта или пароль"},
        403: {"description": "Аккаунт заблокирован"},
        422: {"description": "Неверный адрес почты", "content": _VALIDATION},
    },
)
async def login(
    body: LoginIn, request: Request, response: Response, db: Db
) -> dict[str, Any]:
    """Вход; проекты гостя переходят в аккаунт."""
    user = (
        await db.execute(select(User).where(User.email == _check_email(body.email)))
    ).scalar_one_or_none()
    if (
        user is None
        or not user.password_hash
        or not auth.check_password(user.password_hash, body.password)
    ):
        raise HTTPException(401, "Неверная почта или пароль")
    if user.blocked:
        raise HTTPException(403, auth.BLOCKED)
    guest = await auth.known_principal(request, db)
    owner = await auth.principal_of(db, user)
    moved = await auth.claim(db, guest, owner)
    await db.commit()
    auth.set_cookie(response, owner.id)
    return {**await _user_view(db, owner), "moved": moved}


@router.post("/auth/logout")
async def logout(response: Response, db: Db) -> dict[str, Any]:
    """Выход: посетитель становится новым гостем."""
    guest = Principal()
    db.add(guest)
    await db.commit()
    auth.set_cookie(response, guest.id)
    return {"user": None}


# --- Проекты ---


@router.get("/projects")
async def list_projects(db: Db, principal: Me) -> list[dict[str, Any]]:
    """Свои проекты и проекты, открытые по ссылке (пока ссылка действует)."""
    shared = select(ProjectMember.project_id).where(
        ProjectMember.principal_id == principal.id
    )
    rows = (
        await db.execute(
            select(Project)
            .where(
                (Project.owner_id == principal.id)
                | (Project.id.in_(shared) & (Project.access != "private"))
            )
            .order_by(Project.updated_at.desc())
        )
    ).scalars()
    projects = list(rows)
    decks = {
        d.project_id: d
        for d in (
            await db.execute(
                select(DeckRow).where(DeckRow.project_id.in_([p.id for p in projects]))
            )
        ).scalars()
    }
    out = []
    for p in projects:
        view = service.project_brief(p)
        view["role"] = access.role_for(p, principal.id, member=True)
        view["access"] = p.access
        d = decks.get(p.id)
        if d and d.document.get("slides"):
            # Титульный слайд для миниатюры.
            view["cover"] = d.document["slides"][0]
        out.append(view)
    return out


@dataclass(slots=True)
class NewProjectForm:
    """Поля формы создания проекта, кроме файлов."""

    prompt: Annotated[str, Form(max_length=200_000)] = ""
    slides: Annotated[int, Form(ge=0, le=MAX_SLIDES)] = DEFAULT_SLIDES
    speaker: Annotated[str, Form(max_length=200)] = ""


async def _store_sources(
    project: Project, files: list[UploadFile]
) -> list[tuple[SourceFile, int]]:
    """Файлы проекта в хранилище с размерами; неподходящий тип — 422, большой — 413."""
    # Сначала проверяем все имена, чтобы не оставить в хранилище часть файлов.
    for f in files:
        name = _safe_name(f.filename or "")
        if Path(name).suffix.lower() not in ALLOWED:
            raise HTTPException(
                422,
                f"«{name}»: такие файлы пока не открываются — прикрепите "
                "документ Word, PDF, презентацию PowerPoint или текстовый файл",
            )
    sources: list[tuple[SourceFile, int]] = []
    for i, f in enumerate(files):
        name = _safe_name(f.filename or "")
        suffix = Path(name).suffix.lower()
        data = await f.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            await storage.delete_prefix(f"projects/{project.id}/")
            raise HTTPException(413, f"«{name}» больше {MAX_FILE_MB} МБ")
        key = f"projects/{project.id}/sources/{i}-{uuid.uuid4().hex[:8]}{suffix}"
        await storage.put(key, data)
        sources.append((SourceFile(key=key, name=name), len(data)))
    return sources


@router.post(
    "/projects",
    status_code=201,
    responses={
        413: {"description": "Файл больше допустимого размера"},
        422: {
            "description": "Нет темы и файлов, лишние файлы или неверный формат",
            "content": _VALIDATION,
        },
    },
)
async def create_project(
    db: Db,
    principal: Me,
    form: Annotated[NewProjectForm, Depends()],
    files: Annotated[list[UploadFile] | None, File()] = None,
) -> dict[str, Any]:
    """Новый проект и запуск генерации по теме или материалам."""
    files = [f for f in (files or []) if f.filename]
    prompt, speaker = form.prompt.strip(), form.speaker.strip()
    if not prompt and not files:
        raise HTTPException(
            422, "Напишите тему, вставьте текст доклада или прикрепите файл"
        )
    if len(files) > MAX_FILES:
        raise HTTPException(422, f"Можно прикрепить не больше {MAX_FILES} файлов")
    if 0 < form.slides < MIN_SLIDES:
        raise HTTPException(
            422, f"Слайдов — от {MIN_SLIDES} до {MAX_SLIDES} или «Авто»"
        )

    if prompt:
        first_line = prompt.splitlines()[0][:120]
    else:
        first_line = Path(files[0].filename or "").stem
    project = Project(
        owner_id=principal.id,
        title=first_line or "Новая презентация",
        status="generating",
    )
    db.add(project)
    await db.flush()

    stored = await _store_sources(project, files)
    for src, size in stored:
        db.add(Source(project_id=project.id, name=src.name, s3_key=src.key, size=size))
    sources = [src for src, _ in stored]
    meta: dict[str, Any] = {"files": [s.name for s in sources], "slides": form.slides}
    if speaker:
        meta["speaker"] = speaker
    await service.add_message(db, project.id, "user", prompt, meta)
    run = Run(project_id=project.id, kind="generate", status="queued")
    db.add(run)
    await db.commit()
    await bus.enqueue(
        GenerateJob(
            run_id=str(run.id),
            project_id=str(project.id),
            prompt=form.prompt,
            sources=sources,
            slides=form.slides,
            speaker=speaker,
        )
    )
    return {**service.project_brief(project), "role": "owner", "access": project.access}


@router.get("/projects/{project_id}", responses={404: _NO_PROJECT})
async def get_project(project_id: str, db: Db, principal: Me) -> dict[str, Any]:
    """Проект с документом, чатом, файлами и активным запуском."""
    project, role = await _open(db, principal, project_id)
    deck = await db.get(DeckRow, project.id)
    messages = (
        await db.execute(
            select(Message)
            .where(Message.project_id == project.id)
            .order_by(Message.created_at)
        )
    ).scalars()
    sources = (
        await db.execute(
            select(Source)
            .where(Source.project_id == project.id)
            .order_by(Source.created_at)
        )
    ).scalars()
    return {
        **service.project_brief(project),
        **_sharing_view(project, role),
        "deck": deck.document if deck else None,
        "revision": deck.revision if deck else 0,
        # Отчёт проверки цифр, дат и фамилий по докладу; None — проверять не по чему.
        "check": checks.report(deck),
        "messages": [service.message_view(m) for m in messages],
        "sources": [{"id": str(s.id), "name": s.name, "size": s.size} for s in sources],
        "active_run": await service.active_run(db, project.id),
    }


class CheckIn(BaseModel):
    """Включить или выключить проверку по докладу."""

    enabled: bool


@router.put(
    "/projects/{project_id}/check",
    responses={403: _NO_RIGHTS, 404: _NO_PROJECT, 409: {"description": NO_CHECK}},
)
async def set_check(
    project_id: str, body: CheckIn, db: Db, principal: Me
) -> dict[str, Any]:
    """Переключатель проверки цифр, дат и фамилий: отчёт уходит всем участникам."""
    project, role = await _open(db, principal, project_id)
    _require(role, "editor")
    row = await db.get(DeckRow, project.id)
    if row is None:
        raise HTTPException(409, NOT_READY)
    if not checks.available(row):
        raise HTTPException(409, NO_CHECK)
    row.check_enabled = body.enabled
    data = checks.report(row)
    await db.commit()
    await bus.publish(str(project.id), {"t": "check", "report": data})
    return {"check": data}


@router.delete(
    "/projects/{project_id}",
    status_code=204,
    responses={403: _NO_RIGHTS, 404: _NO_PROJECT},
)
async def delete_project(project_id: str, db: Db, principal: Me) -> Response:
    """Удаление проекта владельцем вместе с файлами."""
    project, role = await _open(db, principal, project_id)
    _require(role, "owner")
    await db.execute(delete(Project).where(Project.id == project.id))
    await db.commit()
    await storage.delete_prefix(f"projects/{project.id}/")
    return Response(status_code=204)


# --- Совместный доступ ---


class AccessIn(BaseModel):
    """Новый режим доступа по ссылке."""

    access: access.Access


@router.put(
    "/projects/{project_id}/access",
    responses={403: _NO_RIGHTS, 404: _NO_PROJECT},
)
async def set_access(
    project_id: str, body: AccessIn, db: Db, principal: Me
) -> dict[str, Any]:
    """Владелец меняет режим ссылки.

    private — только владелец, view — просмотр, edit — правка.
    """
    project, role = await _open(db, principal, project_id)
    _require(role, "owner")
    project.access = body.access
    if body.access != "private" and not project.share_token:
        project.share_token = access.new_token()
    await db.commit()
    await access.notify(project.id)
    return _sharing_view(project, role)


@router.post(
    "/projects/{project_id}/access/reset",
    responses={403: _NO_RIGHTS, 404: _NO_PROJECT},
)
async def reset_link(project_id: str, db: Db, principal: Me) -> dict[str, Any]:
    """Новая ссылка: старая перестаёт работать, все, кто открыл её, теряют доступ."""
    project, role = await _open(db, principal, project_id)
    _require(role, "owner")
    project.share_token = access.new_token()
    await db.execute(
        delete(ProjectMember).where(ProjectMember.project_id == project.id)
    )
    await db.commit()
    await access.notify(project.id)
    return _sharing_view(project, role)


@router.post(
    "/speech",
    responses={
        413: {"description": "Запись больше допустимого размера"},
        502: {"description": "Сервис распознавания не ответил"},
        503: {"description": "Голосовой ввод не настроен"},
    },
)
async def transcribe_speech(
    _: Me, audio: Annotated[UploadFile, File()]
) -> dict[str, str]:
    """Запись голоса из браузера в текст."""
    if not speech.configured():
        raise HTTPException(503, "Голосовой ввод сейчас недоступен. Напечатайте текст.")
    data = await audio.read(MAX_VOICE_BYTES + 1)
    if len(data) > MAX_VOICE_BYTES:
        raise HTTPException(
            413, "Запись слишком длинная. Надиктуйте текст частями, по несколько минут."
        )
    try:
        text = await speech.transcribe(
            data, audio.filename or "voice.webm", audio.content_type or "audio/webm"
        )
    except speech.SpeechError as e:
        raise HTTPException(502, str(e)) from e
    return {"text": text}


@router.post(
    "/shared/{token}", responses={404: {"description": "Ссылка недействительна"}}
)
async def open_shared(token: str, db: Db, principal: Me) -> dict[str, Any]:
    """Посетитель открыл ссылку-приглашение.

    Добавляем его в участники и отдаём id проекта.
    """
    # Длиннее токена ссылки не бывает: лишнее отрезаем до запроса к базе.
    token = token[:_SHARE_TOKEN_MAX]
    project = (
        (
            await db.execute(select(Project).where(Project.share_token == token))
        ).scalar_one_or_none()
        if token
        else None
    )
    role = await access.join(db, project, principal.id) if project is not None else None
    if project is None or role is None:
        raise HTTPException(
            404, "Ссылка недействительна: владелец закрыл доступ или выдал новую ссылку"
        )
    await db.commit()
    return {"id": str(project.id), "role": role}


# Предельная длина токена ссылки-приглашения.
_SHARE_TOKEN_MAX = 64


def _retry_settings(first: Message | None, text: str) -> tuple[str, int, str]:
    """Запрос, число слайдов и докладчик для повтора неудавшейся генерации.

    Берутся из первого сообщения проекта (форма создания), новая просьба
    дописывается к исходному запросу.
    """
    if first is None:
        return text, DEFAULT_SLIDES, ""
    original = first.text.strip()
    prompt = f"{original}\n\n{text.strip()}" if original else text
    meta = first.meta or {}
    return prompt, int(meta.get("slides", DEFAULT_SLIDES)), str(meta.get("speaker", ""))


class MessageIn(BaseModel):
    """Сообщение в чат.

    slide — слайд, открытый в редакторе; targets — элементы, выделенные мышью.
    """

    text: str = Field(min_length=1, max_length=4000)
    slide: int | None = Field(default=None, ge=1, le=100)
    targets: list[Target] = Field(default_factory=list, max_length=MAX_TARGETS)


async def _retry_generation(
    db: AsyncSession, project: Project, first: Message | None, text: str
) -> Run:
    """Повтор неудавшейся генерации с исходными материалами и новой просьбой.

    Берутся файлы, вставленный текст доклада, число слайдов и докладчик.
    """
    srcs = list(
        (
            await db.execute(select(Source).where(Source.project_id == project.id))
        ).scalars()
    )
    prompt, slides, speaker = _retry_settings(first, text)
    # Короткий запрос без файлов — тема: уточнение не должно переводить
    # повтор в режим «по документу», даже если текст стал длиннее.
    original = first.text.strip() if first else ""
    topic = not srcs and len(original) <= TOPIC_MAX_CHARS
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
            slides=slides,
            speaker=speaker,
            topic=topic,
        )
    )
    return run


async def _queue_edit(
    db: AsyncSession,
    project: Project,
    current: tuple[int, Deck],
    body: MessageIn,
    picked: list[Resolved],
) -> Run:
    """Правка готовой презентации словами: задание для generator."""
    revision, deck = current
    run = Run(project_id=project.id, kind="edit", status="queued", revision=revision)
    db.add(run)
    await db.commit()
    await bus.enqueue(
        EditJob(
            run_id=str(run.id),
            project_id=str(project.id),
            instruction=body.text,
            deck=deck,
            revision=revision,
            focus_slide=body.slide,
            targets=[r.target for r in picked],
        )
    )
    return run


@router.post(
    "/projects/{project_id}/messages",
    status_code=201,
    responses={
        403: _NO_RIGHTS,
        404: _NO_PROJECT,
        409: {"description": BUSY},
        422: {"description": "Пустое сообщение"},
    },
)
async def post_message(
    project_id: str, body: MessageIn, db: Db, principal: Me
) -> dict[str, Any]:
    """Сообщение в чат.

    Правка готовой презентации словами или повтор генерации, если её ещё нет.
    """
    project, role = await _open(db, principal, project_id)
    _require(role, "editor")
    if not body.text.strip():
        raise HTTPException(422, "Напишите, что нужно сделать")
    # Блокировка проекта: два одновременных сообщения не создадут два запуска.
    await db.execute(select(Project).where(Project.id == project.id).with_for_update())
    if await service.active_run(db, project.id):
        raise HTTPException(409, BUSY)
    first = (
        await db.execute(
            select(Message)
            .where(Message.project_id == project.id, Message.role == "user")
            .order_by(Message.created_at)
            .limit(1)
        )
    ).scalar_one_or_none()
    deck_row = await db.get(DeckRow, project.id)
    deck = Deck.model_validate(deck_row.document) if deck_row else None
    # Выделенное ищем в текущем документе: удалённые элементы пропадают.
    picked = resolve(deck, body.targets) if deck else []
    meta: dict[str, Any] = {"targets": [r.label() for r in picked]} if picked else {}
    msg = await service.add_message(db, project.id, "user", body.text.strip(), meta)
    if deck_row is None or deck is None:
        run = await _retry_generation(db, project, first, body.text)
    else:
        run = await _queue_edit(db, project, (deck_row.revision, deck), body, picked)
    view = service.message_view(msg)
    await bus.publish(str(project.id), {"t": "message", "message": view})
    await bus.publish(
        str(project.id),
        {
            "t": "run",
            "run_id": str(run.id),
            "kind": run.kind,
            "status": "queued",
            "stage": 0,
            "message": "",
        },
    )
    return view


# --- Экспорт ---


class ExportRequest(BaseModel):
    """Формат файла и куда его отдать: скачать или загрузить на Яндекс Диск."""

    format: ExportFormat = "pptx"
    destination: Literal["download", "yandex_disk"] = "download"


@router.post(
    "/projects/{project_id}/exports",
    responses={404: _NO_PROJECT, 409: {"description": NOT_READY}},
)
async def request_export(
    project_id: str, db: Db, principal: Me, body: ExportRequest | None = None
) -> dict[str, Any]:
    """Готовый файл (PPTX, PDF или DOCX) для текущей ревизии или запуск сборки.

    О готовности сообщит WebSocket (событие export).
    """
    body = body or ExportRequest()
    fmt, to_disk = body.format, body.destination == "yandex_disk"
    project, _ = await _open(db, principal, project_id)
    if to_disk and await db.get(YandexDisk, principal.id) is None:
        raise HTTPException(409, "Подключите Яндекс Диск")
    deck_row = await db.get(DeckRow, project.id)
    if deck_row is None:
        raise HTTPException(409, NOT_READY)
    ready = (
        await db.execute(
            select(Export)
            .where(
                Export.project_id == project.id,
                Export.revision == deck_row.revision,
                Export.format == fmt,
                Export.s3_key.endswith(export_suffix(fmt)),
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if ready:
        if to_disk:
            disk.spawn(project.id, ready.id, principal.id)
            return {"ready": False, "uploading": True, "format": fmt}
        return {"ready": True, "export_id": str(ready.id), "format": fmt}
    run = Run(
        project_id=project.id,
        kind="export",
        status="queued",
        revision=deck_row.revision,
    )
    db.add(run)
    await db.commit()
    if to_disk:
        await disk.remember(str(run.id), principal.id)
    await bus.enqueue(
        ExportJob(
            run_id=str(run.id),
            project_id=str(project.id),
            deck=Deck.model_validate(deck_row.document),
            revision=deck_row.revision,
            format=fmt,
        )
    )
    return {"ready": False, "run_id": str(run.id), "format": fmt}


@router.get(
    "/exports/{export_id}/file", responses={404: {"description": "Файл не найден"}}
)
async def download_export(export_id: str, db: Db, principal: Me) -> StreamingResponse:
    """Скачивание собранного файла (PPTX, PDF или DOCX)."""
    try:
        export = await db.get(Export, uuid.UUID(export_id))
    except ValueError:
        export = None
    if export is None:
        raise HTTPException(404, "Файл не найден")
    project, _ = await _open(db, principal, str(export.project_id))
    data = await storage.get(export.s3_key)
    filename = quote(_safe_name(project.title)[:80] or "Презентация")
    disposition = f"attachment; filename*=UTF-8''{filename}.{export.format}"
    return StreamingResponse(
        iter([data]),
        media_type=EXPORT_MIME[export.format],
        headers={"Content-Disposition": disposition},
    )


# --- Яндекс Диск ---


def _with_param(path: str, key: str, value: str) -> str:
    """Путь с добавленным параметром запроса."""
    return f"{path}{'&' if '?' in path else '?'}{key}={value}"


@router.get("/integrations/yandex")
async def yandex_status(db: Db, principal: Me) -> dict[str, Any]:
    """Настроен ли Диск на сервере и подключён ли он у посетителя."""
    link = await db.get(YandexDisk, principal.id)
    return {
        "available": yandex.configured(),
        "connected": link is not None,
        "login": link.login if link else "",
    }


def _local_path(path: str) -> str:
    r"""Путь внутри сайта; всё, что браузер может принять за чужой адрес, — «/».

    «//host» и «/\\host» браузеры открывают как адрес другого сайта.
    """
    if not path.startswith("/") or path.startswith(("//", "/\\")):
        return "/"
    if any(c in path for c in "\\\r\n\t"):
        return "/"
    return path


@router.get(
    "/integrations/yandex/login",
    responses={503: {"description": YANDEX_OFF}},
)
async def yandex_login(
    request: Request,
    principal: Me,
    next_path: Annotated[str, Query(alias="next")] = "/",
) -> RedirectResponse:
    """Уводит на страницу входа Яндекса.

    После согласия Яндекс вернёт пользователя в callback.
    """
    if not yandex.configured():
        raise HTTPException(503, YANDEX_OFF)
    next_path = _local_path(next_path)
    host = request.headers.get("x-forwarded-host") or request.headers.get(
        "host", "localhost"
    )
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    url = await yandex.start(principal.id, next_path, yandex.redirect_uri(host, proto))
    return RedirectResponse(url, status_code=302)


@router.get("/integrations/yandex/callback")
async def yandex_callback(
    db: Db, state: str = "", code: str = "", error: str = ""
) -> RedirectResponse:
    """Возврат с Яндекса: сохраняет токены Диска и возвращает на страницу.

    Владелец берётся из state, а не из cookie: state одноразовый, случайный
    и живёт 10 минут, поэтому токены попадают к тому, кто начал вход. Cookie
    на возврате с Яндекса может не прийти (так ведут себя некоторые встроенные
    браузеры), а новую cookie callback не ставит.
    """
    saved = await yandex.take_state(state) if state else None
    principal = (
        await db.get(Principal, uuid.UUID(saved["principal"])) if saved else None
    )
    if saved is None or principal is None:
        return RedirectResponse("/?yandex=error", status_code=302)
    status = await _connect_disk(db, principal, saved, (code, error))
    return RedirectResponse(
        _with_param(saved["next"], "yandex", status), status_code=302
    )


async def _disk_login(token: str) -> str:
    """Логин на Яндексе для подписи «Диск подключён»; не узнали — пусто."""
    try:
        return await yandex.login(token)
    except yandex.DiskError:
        return ""


async def _connect_disk(
    db: AsyncSession,
    principal: Principal,
    saved: dict[str, Any],
    reply: tuple[str, str],
) -> str:
    """Сохраняет токены Диска; итог для страницы: connected, denied или error."""
    code, error = reply
    # Пользователь нажал «Отмена» или Яндекс вернул ошибку.
    if error or not code:
        return "denied"
    try:
        tokens = await yandex.exchange(code, saved["verifier"])
    except yandex.DiskError:
        return "error"
    account = await _disk_login(tokens.access)
    link = await db.get(YandexDisk, principal.id) or YandexDisk(
        principal_id=principal.id
    )
    link.login, link.expires_at = account, tokens.expires_at
    link.access_token, link.refresh_token = (
        yandex.seal(tokens.access),
        yandex.seal(tokens.refresh),
    )
    db.add(link)
    await db.commit()
    return "connected"


@router.delete("/integrations/yandex", status_code=204)
async def yandex_disconnect(db: Db, principal: Me) -> Response:
    """Отключает Диск: токены удаляются."""
    link = await db.get(YandexDisk, principal.id)
    if link is not None:
        await db.delete(link)
        await db.commit()
    return Response(status_code=204)


@router.get("/health")
async def health(db: Db) -> dict[str, str]:
    """Проверка связи с Redis и базой."""
    await bus.r.ping()
    await db.execute(select(1))
    return {"status": "ok", "time": datetime.now(UTC).isoformat()}
