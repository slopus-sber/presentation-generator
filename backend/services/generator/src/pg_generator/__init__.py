"""Сервис generator.

Забирает задания из очереди Redis, публикует прогресс и отдаёт итог в очередь
результатов.

В PostgreSQL generator не пишет: итог задания сохраняет api.
"""

import asyncio
import logging
import os
from pathlib import Path

import redis.asyncio as redis
from pg_core.models import (
    CONTRACT_VERSION,
    DraftDeck,
    Job,
    JobEnvelope,
    JobResult,
    RunEvent,
    RunStatus,
)
from pg_core.queue import (
    FOREIGN_RETRY_SECONDS,
    JOBS_KEY,
    RESULTS_KEY,
    RUN_TTL,
    from_newer_contract,
    project_channel,
    run_key,
)
from pg_core.storage import Storage
from pydantic import ValidationError

from . import context, pipeline, render_pptx
from .llm import FallbackProvider, LLMError, LLMProvider, make_provider, socks_proxy

log = logging.getLogger("generator")

# Общий срок задания (по кейсу генерация — не дольше 25 минут). После него
# пользователь получает понятную ошибку, а не вечное «Готовим презентацию».
JOB_TIMEOUT_SECONDS = 20 * 60
RESULT_PUSH_ATTEMPTS = 5
FAILED_MESSAGE = "Не получилось выполнить запрос. Попробуйте ещё раз."
TIMEOUT_MESSAGE = (
    "Не успели подготовить презентацию за отведённое время. "
    "Попробуйте ещё раз или уменьшите число слайдов."
)


async def _push_result(r: redis.Redis, result: JobResult) -> None:
    """Кладёт итог в очередь; при сбое Redis повторяет, чтобы итог не потерялся."""
    payload = result.model_dump_json()
    for attempt in range(RESULT_PUSH_ATTEMPTS):
        try:
            await r.rpush(RESULTS_KEY, payload)
        except redis.RedisError:
            log.warning(
                "Не удалось отдать итог %s (попытка %s)", result.run_id, attempt
            )
            await asyncio.sleep(2**attempt)
        else:
            return
    log.error("Итог задания %s потерян: Redis недоступен", result.run_id)


def _env(name: str, default: str | None = None) -> str:
    """Переменная окружения; без значения и без default — остановка сервиса."""
    value = os.environ.get(name, default)
    if value is None:
        msg = f"Не задана переменная окружения {name} (см. .env.example)"
        raise SystemExit(msg)
    return value


def _user_error(kind: str, run_id: str, e: Exception) -> str:
    """Текст ошибки для пользователя.

    ValidationError — подкласс ValueError с английским текстом для
    разработчиков: пользователю вместо него — общая просьба повторить.
    """
    if isinstance(e, ValidationError):
        log.error("Сбой задания %s %s: %s", kind, run_id, e)
        return FAILED_MESSAGE
    return str(e)


async def _take_job(r: redis.Redis, raw: bytes | str) -> Job | None:
    """Задание из сообщения очереди; None — выполнять нечего.

    Задание новой версии контракта возвращается в очередь: его выполнит свежий
    generator (при обновлении старый и новый работают одновременно).
    """
    if from_newer_contract(raw):
        log.warning("Задание новой версии контракта: возвращаю в очередь")
        await r.lpush(JOBS_KEY, raw)
        await asyncio.sleep(FOREIGN_RETRY_SECONDS)
        return None
    job = _parse_job(raw)
    if job is not None and job.contract_version != CONTRACT_VERSION:
        log.error(
            "Задание %s с версией контракта %s, ожидалась %s",
            job.run_id,
            job.contract_version,
            CONTRACT_VERSION,
        )
        job = None
    return job


def _parse_job(raw: bytes | str) -> Job | None:
    """Задание из сообщения очереди; не разобралось — None и запись в журнал."""
    try:
        return JobEnvelope.model_validate_json(raw).job
    except ValidationError:
        log.exception("Не удалось разобрать задание")
        return None


async def _process(r: redis.Redis, raw: bytes | str, deps: pipeline.Deps) -> None:
    """Выполняет задание и кладёт итог в очередь результатов."""
    job = await _take_job(r, raw)
    if job is None:
        return

    async def progress(
        stage: int,
        message: str,
        status: RunStatus = "running",
        stages: list[str] | None = None,
        draft: DraftDeck | None = None,
    ) -> None:
        """Публикует ход запуска в канал проекта."""
        event = RunEvent(
            run_id=job.run_id,
            kind=job.kind,
            stage=stage,
            message=message,
            status=status,
        )
        if stages:
            event.stages = stages
        event.draft = draft
        payload = event.model_dump_json()
        await r.set(run_key(job.run_id), payload, ex=RUN_TTL)
        await r.publish(project_channel(job.project_id), payload)

    result = JobResult(
        kind=job.kind, run_id=job.run_id, project_id=job.project_id, ok=True
    )
    timeout = float(os.environ.get("GENERATOR_JOB_TIMEOUT", JOB_TIMEOUT_SECONDS))
    try:
        async with asyncio.timeout(timeout):
            if job.kind == "generate":
                result.deck, result.check_index = await pipeline.generate(
                    job, deps, progress
                )
            elif job.kind == "edit":
                result.deck, result.reply = await pipeline.edit(job, deps, progress)
                result.revision = job.revision
            else:
                result.export_format, result.revision = job.format, job.revision
                result.export_key = await pipeline.export(job, deps, progress)
    except TimeoutError:
        log.warning("Задание %s %s не уложилось в %s с", job.kind, job.run_id, timeout)
        result.ok, result.error = False, TIMEOUT_MESSAGE
    except (ValueError, LLMError) as e:
        result.ok, result.error = False, _user_error(job.kind, job.run_id, e)
    # Граница задания: любой сбой становится ответом пользователю, сервис живёт.
    # pylint: disable-next=broad-exception-caught
    except Exception:
        log.exception("Сбой задания %s %s", job.kind, job.run_id)
        result.ok, result.error = False, FAILED_MESSAGE
    await _push_result(r, result)


def _llm(prefix: str) -> LLMProvider:
    """Провайдер из переменных окружения с префиксом prefix (LLM_, LLM_FALLBACK_)."""
    base_url = _env(f"{prefix}BASE_URL")
    proxy = socks_proxy(
        base_url, _env("OPENROUTER_PROXY_HOST", ""), _env("OPENROUTER_PROXY_PORT", "")
    )
    if proxy:
        log.info("Запросы к %s идут через SOCKS-прокси", base_url)
    return make_provider(
        _env(f"{prefix}PROVIDER", "openai_compat"),
        base_url=base_url,
        api_key=_env(f"{prefix}API_KEY"),
        model=_env(f"{prefix}MODEL"),
        stream=_env("LLM_STREAM", "1"),
        user_agent=_env(f"{prefix}USER_AGENT", ""),
        session_header=_env(f"{prefix}SESSION_HEADER", ""),
        reasoning_effort=_env(f"{prefix}REASONING_EFFORT", ""),
        proxy=proxy,
    )


async def _serve() -> None:
    """Цикл чтения очереди заданий с ограничением параллельности."""
    context.require_key()
    r = redis.from_url(_env("REDIS_URL", "redis://localhost:6379/0"), socket_timeout=30)
    llm = _llm("LLM_")
    if os.environ.get("LLM_FALLBACK_BASE_URL"):
        llm = FallbackProvider(llm, _llm("LLM_FALLBACK_"))
    template = Path(_env("TEMPLATE_PATH", str(render_pptx.TEMPLATE)))
    if not await asyncio.to_thread(template.exists):
        msg = f"Не найден шаблон PPTX: {template}"
        raise SystemExit(msg)
    storage = Storage.from_env()
    await storage.ensure_bucket()
    deps = pipeline.Deps(llm=llm, storage=storage, template=template)
    concurrency = int(_env("GENERATOR_CONCURRENCY", "4"))
    log.info(
        "generator готов: шаблон %s, хранилище %s/%s",
        template,
        storage.endpoint,
        storage.bucket,
    )

    sem = asyncio.Semaphore(concurrency)
    tasks: set[asyncio.Task[None]] = set()

    def done(task: asyncio.Task[None]) -> None:
        """Освобождает место для следующего задания, когда задача кончилась."""
        tasks.discard(task)
        sem.release()

    while True:
        await sem.acquire()
        # Короткое ожидание: соединение не висит бесконечно.
        popped = await r.blpop([JOBS_KEY], timeout=5)
        if popped is None:
            sem.release()
            continue
        task = asyncio.create_task(_process(r, popped[1], deps))
        tasks.add(task)
        task.add_done_callback(done)


def main() -> None:
    """Точка входа: uv run generator."""
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    asyncio.run(_serve())
