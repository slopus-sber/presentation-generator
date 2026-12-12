"""Общие настройки тестов."""

import os

# pg_api.db требует DATABASE_URL при импорте; тесты к базе не подключаются.
os.environ.setdefault(
    "DATABASE_URL", "postgresql+asyncpg://localhost/presentations_test"
)
# Ключи без значений по умолчанию: в тестах — свои, случайные на каждый запуск.
os.environ.setdefault("SECRET_KEY", os.urandom(32).hex())
os.environ.setdefault("PII_KEY", os.urandom(32).hex())
