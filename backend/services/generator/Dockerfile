# syntax=docker/dockerfile:1
# Сервис generator. Контекст сборки — каталог backend/ (uv workspace).

# --- build: ставим сервис и библиотеку core в .venv через uv ---
# База — с Docker Hub, а не ghcr.io: в CI её отдаёт зеркало dh-mirror.gitverse.ru,
# ghcr.io из облака GitVerse качается очень медленно. uv ставим из PyPI.
# python:3.12-slim-bookworm
FROM python@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS build

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PIP_DISABLE_PIP_VERSION_CHECK=1
# uv 0.13+: с --no-build всё равно собирает пакеты workspace, сторонние — только из wheel.
RUN pip install --no-cache-dir --only-binary :all: "uv==0.13.15"

WORKDIR /app
# Сначала только манифесты: слой с зависимостями берётся из кэша, пока не меняется uv.lock.
COPY pyproject.toml uv.lock ./
COPY libs/core/pyproject.toml libs/core/
COPY services/api/pyproject.toml services/api/
COPY services/generator/pyproject.toml services/generator/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-build --no-dev --no-editable --no-install-workspace --package pg-generator

COPY . .
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-build --no-dev --no-editable --package pg-generator

# --- runtime: только интерпретатор и готовое окружение ---
# python:3.12-slim-bookworm
FROM python@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS runtime
LABEL maintainer="SLOPUS Team"

# LibreOffice без GUI — для экспорта в PDF (pg_generator.convert), шрифт Geologica — из брендбука.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libreoffice-impress-nogui fontconfig \
    && rm -rf /var/lib/apt/lists/*
COPY services/generator/fonts/*.ttf /usr/local/share/fonts/geologica/
RUN fc-cache -f \
    && useradd --create-home --uid 1000 app
WORKDIR /app
COPY --from=build --chown=app:app /app/.venv /app/.venv

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    SOFFICE_PATH=/usr/bin/soffice

USER app

# HTTP у воркера нет: проверяем, что доступен Redis, из которого он берёт задания.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD ["python", "-c", "import os, redis; redis.from_url(os.environ.get('REDIS_URL', 'redis://localhost:6379/0'), socket_timeout=4).ping()"]

CMD ["generator"]
