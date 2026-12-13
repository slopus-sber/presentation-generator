# syntax=docker/dockerfile:1
# Сервис api. Контекст сборки — каталог backend/ (uv workspace).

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
    uv sync --locked --no-build --no-dev --no-editable --no-install-workspace --package pg-api

COPY . .
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-build --no-dev --no-editable --package pg-api

# --- runtime: только интерпретатор и готовое окружение ---
# python:3.12-slim-bookworm
FROM python@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS runtime
LABEL maintainer="SLOPUS Team"

RUN useradd --create-home --uid 1000 app
WORKDIR /app
COPY --from=build --chown=app:app /app/.venv /app/.venv

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    API_HOST=0.0.0.0 \
    API_PORT=8000

USER app
EXPOSE 8000

# /health проверяет базу и Redis; curl в slim-образе нет — берём urllib.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ[\"API_PORT\"]}/api/health', timeout=4)"]

CMD ["api"]
