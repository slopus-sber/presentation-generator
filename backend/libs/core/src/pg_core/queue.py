"""Ключи и каналы Redis, общие для api и generator."""

# Задания JobEnvelope (RPUSH → BLPOP), читает generator.
JOBS_KEY = "pg:jobs"
# Итоги JobResult (RPUSH → BLPOP), читает api и пишет в PostgreSQL.
RESULTS_KEY = "pg:results"
# Последнее событие прогресса хранится сутки.
RUN_TTL = 24 * 3600


def project_channel(project_id: str) -> str:
    """Pub/sub канал проекта: прогресс генерации, операции, сообщения чата."""
    return f"pg:project:{project_id}"


# Подтверждённые правки клиента (cid → ревизия) хранятся час: повторная отправка
# после обрыва связи не применяется дважды.
APPLIED_TTL = 3600


def applied_key(project_id: str, cid: str) -> str:
    """Ревизия, с которой уже применена правка клиента cid."""
    return f"pg:applied:{project_id}:{cid[:64]}"


def run_key(run_id: str) -> str:
    """Последнее событие прогресса запуска.

    Нужно, чтобы показать его после перезагрузки страницы.
    """
    return f"pg:run:{run_id}"
