# syntax=docker/dockerfile:1
# Сервис generator. Контекст сборки — каталог backend/ (uv workspace).

# --- build: ставим сервис и библиотеку core в .venv через uv ---
FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim AS build

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-editable --package pg-generator

# --- runtime: только интерпретатор и готовое окружение ---
FROM python:3.12-slim-bookworm AS runtime

# LibreOffice без GUI — для экспорта в PDF (pg_generator.convert), шрифт Geologica — из брендбука.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libreoffice-impress-nogui fontconfig \
    && rm -rf /var/lib/apt/lists/*
COPY services/generator/fonts/*.ttf /usr/local/share/fonts/geologica/
RUN fc-cache -f

RUN useradd --create-home --uid 1000 app && mkdir /data && chown app:app /data
WORKDIR /app
COPY --from=build --chown=app:app /app/.venv /app/.venv

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    TEMPLATE_PATH=/template/template.pptx \
    DATA_DIR=/data \
    SOFFICE_PATH=/usr/bin/soffice

USER app

CMD ["generator"]
