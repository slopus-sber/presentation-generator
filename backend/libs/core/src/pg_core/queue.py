"""Ключи и каналы Redis, общие для api и generator."""

JOBS_KEY = "pg:jobs"  # задания JobEnvelope (RPUSH → BLPOP), читает generator
RESULTS_KEY = "pg:results"  # итоги JobResult (RPUSH → BLPOP), читает api и пишет в PostgreSQL
RUN_TTL = 24 * 3600  # последнее событие прогресса хранится сутки


def project_channel(project_id: str) -> str:
    """Pub/sub канал проекта: прогресс генерации, операции, сообщения чата."""
    return f"pg:project:{project_id}"


def run_key(run_id: str) -> str:
    """Последнее событие прогресса запуска — чтобы показать его после перезагрузки страницы."""
    return f"pg:run:{run_id}"
