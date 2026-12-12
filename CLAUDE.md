# presentation-generator

Монорепозиторий сервиса генерации презентаций. Этот файл — главная инструкция для агентов: читается при каждом запуске, поэтому здесь только то, что нужно всегда. Подробный контекст — в [`.claude/docs/`](.claude/docs/README.md).

## Структура

```
backend/        Python-бэкенд (uv, src-layout, пакет `backend`)
frontend/       React + TypeScript (Vite)
.claude/docs/   Проектная документация и контекст для агентов
CLAUDE.md       Этот файл
AGENTS.md       Ссылка на CLAUDE.md для других агентов
```

## Backend (`backend/`)

- Python 3.12, зависимости и окружение — только через **uv** (не pip/poetry).
- Код в `backend/src/backend/`, точка входа — `backend:main` (скрипт `backend`).

```bash
cd backend
uv sync              # установить зависимости
uv run backend       # запустить
uv add <pkg>         # добавить зависимость
```

## Frontend (`frontend/`)

- React 19 + TypeScript, сборщик Vite, линтер oxlint.
- npm-реестр задан в `frontend/.npmrc` (`registry=https://registry.npmjs.org/`). Не удаляй его: без него `npm install` уходит в реестр по умолчанию и зависает.

```bash
cd frontend
npm install
npm run dev          # dev-сервер
npm run build        # tsc + сборка в dist/
npm run lint         # oxlint
```

## Docker

- `backend/Dockerfile`: сборка через uv в `.venv`, рантайм `python:3.12-slim` от пользователя `app`, команда `backend`.
- `frontend/Dockerfile`: сборка Vite на `node:22-alpine`, раздача `dist/` через nginx (`frontend/nginx.conf`, SPA-fallback на `index.html`).
- `docker-compose.yml` в корне поднимает оба сервиса; фронтенд — на http://localhost:8080.

```bash
docker compose build
docker compose up
```

Переменные окружения лежат в `.env` в корне. Файл не коммитится, compose читает его автоматически и передаёт в `backend` через `env_file`. Новую переменную добавляй и в `.env`, и в `.env.example` (он коммитится как шаблон).

Если меняешь способ запуска приложения (команду, порт, переменные окружения), обнови Dockerfile и `docker-compose.yml`.

## Правила работы

- Все ответы и комментарии — на русском; идентификаторы в коде — на английском.
- Сообщения коммитов — на английском, короткие, около 5 слов, в повелительном наклонении, без тела: `Add Docker setup for services`.
- Push в `master` — только линейная история, без merge-коммитов:
  1. `git fetch origin` и проверить, есть ли в `origin/master` новые коммиты.
  2. Если есть — `git rebase origin/master`, разрешить конфликты, проверить сборку.
  3. `git push --force-with-lease origin master`. Если push отклонён — снова с шага 1, а не `--force`.
- Изменения бэкенда и фронтенда держи в своих папках; общие договорённости (API-контракты, архитектура) описывай в `.claude/docs/`.
- Узнал о проекте что-то важное для будущих агентов (решение, договорённость, неочевидная особенность)? Запиши в `.claude/docs/` отдельным файлом и добавь ссылку в [`.claude/docs/README.md`](.claude/docs/README.md). В этот файл добавляй только то, что нужно при каждом запуске.
- Перед завершением задачи проверь: бэкенд запускается (`uv run backend`), фронтенд собирается (`npm run build`).
