"""Ключи и каналы Redis, общие для api и generator."""

import json

from .models import CONTRACT_VERSION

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


# Сообщение новой версии контракта, попавшее к устаревшему экземпляру, возвращается
# в начало очереди; пауза даёт забрать его совместимому экземпляру.
FOREIGN_RETRY_SECONDS = 1.0


def from_newer_contract(raw: bytes | str) -> bool:
    """Сообщение очереди (задание в обёртке или итог) — от более новой версии контракта.

    Так бывает, пока при обновлении старый и новый экземпляры работают вместе:
    такое сообщение нужно вернуть в очередь, а не выбросить. Более старую версию
    не обработает уже никто — её не возвращаем, чтобы она не ходила по кругу.
    """
    try:
        data = json.loads(raw)
    except ValueError:
        return False
    if isinstance(data, dict) and isinstance(data.get("job"), dict):
        data = data["job"]
    version = data.get("contract_version") if isinstance(data, dict) else None
    return isinstance(version, int) and version > CONTRACT_VERSION
