"""Контекст проекта для повторных обращений к LLM (правки через чат).

Хранится в S3 рядом с исходниками: обезличенный текст с метками фактов,
реестр фактов и карта ПДн.
Карта ПДн шифруется ключом PII_KEY и расшифровывается только внутри generator.
"""

import base64
import hashlib
import json
import os

from cryptography.fernet import Fernet
from pg_core.models import DeckMode, Fact
from pg_core.storage import Storage
from pydantic import BaseModel

from .privacy import PiiMap


def _secret() -> str:
    """Ключ шифрования карты ПДн: PII_KEY, иначе SECRET_KEY; без ключа — ошибка."""
    secret = os.environ.get("PII_KEY") or os.environ.get("SECRET_KEY")
    if not secret:
        msg = "PII_KEY не задан: сгенерируй ключ и добавь его в .env (см. .env.example)"
        raise RuntimeError(msg)
    return secret


def require_key() -> None:
    """Проверка при старте generator: без ключа карту ПДн не зашифровать."""
    _secret()


def _fernet() -> Fernet:
    """Шифр для хранения обезличенных данных между этапами."""
    secret = _secret()
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest()))


class ProjectContext(BaseModel):
    """Сохранённый контекст проекта для правок через чат."""

    mode: DeckMode
    # Обезличенная задача пользователя.
    request: str
    # Обезличенный источник с метками «78,4⟦F-12⟧» (пусто в режиме «по теме»).
    text: str
    facts: dict[str, Fact]
    pii_encrypted: str

    @property
    def pii(self) -> PiiMap:
        """Расшифрованная карта ПДн."""
        return PiiMap.from_dict(
            json.loads(_fernet().decrypt(self.pii_encrypted.encode()))
        )

    @staticmethod
    def encrypt(pii: PiiMap) -> str:
        """Зашифрованная карта ПДн для хранения."""
        return (
            _fernet()
            .encrypt(json.dumps(pii.to_dict(), ensure_ascii=False).encode())
            .decode()
        )


def context_key(project_id: str) -> str:
    """Ключ контекста проекта в хранилище."""
    return f"projects/{project_id}/context.json"


async def save(storage: Storage, project_id: str, ctx: ProjectContext) -> None:
    """Сохраняет контекст проекта."""
    await storage.put(
        context_key(project_id), ctx.model_dump_json().encode(), "application/json"
    )


async def load(storage: Storage, project_id: str) -> ProjectContext | None:
    """Контекст проекта; у старых проектов его может не быть."""
    if not await storage.exists(context_key(project_id)):
        return None
    return ProjectContext.model_validate_json(
        await storage.get(context_key(project_id))
    )
