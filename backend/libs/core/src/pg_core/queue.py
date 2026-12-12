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


def run_key(run_id: str) -> str:
    """Последнее событие прогресса запуска.

    Нужно, чтобы показать его после перезагрузки страницы.
    """
    return f"pg:run:{run_id}"
