"""Связь с generator и между экземплярами api через Redis.

- задания: RPUSH в pg:jobs;
- события для браузеров: PUBLISH в канал проекта, каждый экземпляр api пересылает их в свои WebSocket-соединения;
- итоги заданий: фоновая задача читает pg:results и сохраняет их в PostgreSQL (results.py).
"""

import json
import os
from typing import Any

import redis.asyncio as redis
from pg_core.models import JobEnvelope
from pg_core.queue import JOBS_KEY, project_channel

r = redis.from_url(os.environ.get("REDIS_URL", "redis://localhost:6379/0"), socket_timeout=30)


async def enqueue(job) -> None:
    await r.rpush(JOBS_KEY, JobEnvelope(job=job).model_dump_json())


async def publish(project_id: str, event: dict[str, Any]) -> None:
    await r.publish(project_channel(project_id), json.dumps(event, ensure_ascii=False, default=str))
