"""Сервис api: HTTP и WebSocket для браузера, владелец данных в PostgreSQL.

Задания для generator ставит в Redis, итоги забирает фоновой задачей
(results.consume).
"""

import asyncio
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from alembic import command
from alembic.config import Config
from fastapi import FastAPI

from . import admin, oauth, results, routes, ws

log = logging.getLogger("api")


def migrate() -> None:
    """Применяет миграции Alembic до последней."""
    cfg = Config()
    cfg.set_main_option("script_location", str(Path(__file__).parent / "migrations"))
    command.upgrade(cfg, "head")


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Бакет хранилища и фоновой приём итогов от generator на время работы."""
    await routes.storage.ensure_bucket()
    consumer = asyncio.create_task(results.consume())
    reaper = asyncio.create_task(results.reap())
    yield
    consumer.cancel()
    reaper.cancel()


app = FastAPI(title="presentation-generator api", version="1.0.0", lifespan=lifespan)
app.include_router(routes.router)
app.include_router(oauth.router)
app.include_router(ws.router)
app.include_router(admin.router)


def main() -> None:
    """Точка входа: uv run api."""
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    # Не записываем одноразовый код и state в журнал запросов.
    logging.getLogger("uvicorn.access").addFilter(
        lambda record: "/callback?" not in record.getMessage()
    )
    migrate()
    uvicorn.run(
        app,
        host=os.environ.get("API_HOST", "127.0.0.1"),
        port=int(os.environ.get("API_PORT", "8000")),
    )
