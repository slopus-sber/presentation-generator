"""Общие настройки тестов."""

import os

# pg_api.db требует DATABASE_URL при импорте; тесты к базе не подключаются.
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://localhost/presentations_test")
