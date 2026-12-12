# syntax=docker/dockerfile:1
# Сервис api. Контекст сборки — каталог backend/ (uv workspace).

# --- build: ставим сервис и библиотеку core в .venv через uv ---
# База — с Docker Hub, а не ghcr.io: в CI её отдаёт зеркало dh-mirror.gitverse.ru,
# ghcr.io из облака GitVerse качается очень медленно. uv ставим из PyPI.
FROM python:3.12-slim-bookworm AS build

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PIP_DISABLE_PIP_VERSION_CHECK=1
RUN pip install --no-cache-dir "uv>=0.8,<1"

WORKDIR /app
# Сначала только манифесты: слой с зависимостями берётся из кэша, пока не меняется uv.lock.
COPY pyproject.toml uv.lock ./
COPY libs/core/pyproject.toml libs/core/
COPY services/api/pyproject.toml services/api/
COPY services/generator/pyproject.toml services/generator/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-editable --no-install-workspace --package pg-api

COPY . .
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-editable --package pg-api

# --- runtime: только интерпретатор и готовое окружение ---
FROM python:3.12-slim-bookworm AS runtime

RUN useradd --create-home --uid 1000 app && mkdir /data && chown app:app /data
WORKDIR /app
COPY --from=build --chown=app:app /app/.venv /app/.venv

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    API_HOST=0.0.0.0 \
    API_PORT=8000 \
    DATA_DIR=/data

USER app
EXPOSE 8000

CMD ["api"]
