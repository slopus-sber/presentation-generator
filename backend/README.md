# backend

uv workspace бэкенда presentation-generator:

| Пакет | Команда | Что делает |
|---|---|---|
| `libs/core` (`pg_core`) | — | модель документа, операции правки, контракты очереди, клиент S3 |
| `services/api` (`pg_api`) | `uv run api` | REST и WebSocket, аккаунты и гости, проекты, чат, экспорт; PostgreSQL + Alembic |
| `services/generator` (`pg_generator`) | `uv run generator` | очередь Redis → разбор файлов → обезличивание → факты → LLM → документ / правка / PPTX |

```bash
uv sync
docker compose up -d postgres redis rustfs   # из корня репозитория
set -a; . ../.env; set +a
uv run api        # и в другом терминале:
uv run generator
uv run pytest
```

Переменные: `LLM_*`, `SECRET_KEY`, `PII_KEY`, `DATABASE_URL`, `REDIS_URL`, `S3_*`, `TEMPLATE_PATH` (см. `.env.example`). Устройство — `.claude/docs/system.md`.
