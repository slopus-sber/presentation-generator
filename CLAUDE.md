# presentation-generator

Монорепозиторий сервиса генерации презентаций. Этот файл — главная инструкция для агентов: читается при каждом запуске, поэтому здесь только то, что нужно всегда. Подробный контекст — в [`.claude/docs/`](.claude/docs/README.md).

## Что строим

Хакатонный кейс Министерства образования Свердловской области: ИИ-ассистент, который превращает текст доклада в **редактируемый PPTX строго по брендбуку министерства**.

Нельзя нарушать:

- оформление только из шаблона `МинОбр_кейс/Шаблон презентации (стандарт).pptx`: его макеты, шрифт Geologica, фирменная палитра, логотип из макета;
- каждая цифра и дата на слайде берётся из исходного доклада и прослеживается до него — LLM не выдумывает и не меняет факты;
- генерация не дольше 25 минут, интерфейс — для сотрудника без технической подготовки;
- в LLM уходят только обезличенные данные.

Перед работой над генерацией прочитай [case.md](.claude/docs/case.md). Правила оформления и устройство шаблона — в [brandbook.md](.claude/docs/brandbook.md) и [template.md](.claude/docs/template.md).

## Структура

```
backend/        Python-бэкенд: uv workspace из двух сервисов и общей библиотеки
  libs/core/          pg_core — модель документа, операции правки, контракты очереди, клиент S3
  services/api/       pg_api — FastAPI: аккаунты, проекты, чат, WebSocket правок, PostgreSQL
  services/generator/ pg_generator — разбор файлов, обезличивание, факты, LLM, правки, сборка PPTX
  tests/              тесты ядра и генератора (pytest)
frontend/       React + TypeScript (Vite)
samples/        Синтетические доклады для проверки генерации
МинОбр_кейс/    Материалы заказчика: бриф, брендбук, шаблон PPTX, легаси-артефакты (только чтение)
.claude/docs/   Проектная документация и контекст для агентов
CLAUDE.md       Этот файл
AGENTS.md       Ссылка на CLAUDE.md для других агентов
```

## Backend (`backend/`)

- Python 3.12, зависимости и окружение — только через **uv** (не pip/poetry). Один workspace, общий `uv.lock`.
- `api` — владелец данных: PostgreSQL (SQLAlchemy async + Alembic, миграции применяются при старте), REST и WebSocket. `generator` в БД не пишет: берёт задания из Redis (`pg:jobs`), публикует прогресс в канал проекта, итог кладёт в `pg:results`, файлы — в RustFS (S3). Подробнее — [system.md](.claude/docs/system.md).
- Код, нужный обоим сервисам (модель документа, операции, контракты, клиент S3), кладём в `libs/core`, а не копируем.
- Новая миграция — файл в `services/api/src/pg_api/migrations/versions/`.

```bash
cd backend
uv sync                                   # установить зависимости всех пакетов
docker compose up -d postgres redis rustfs   # инфраструктура (из корня репозитория)
set -a; . ../.env; set +a                 # переменные из .env
uv run api                                # сервис api на :8000
uv run generator                          # сервис generator (в отдельном терминале)
uv run pytest                             # тесты
uv add --package pg-generator <pkg>       # зависимость в конкретный пакет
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

- `backend/services/api/Dockerfile` и `backend/services/generator/Dockerfile`: контекст сборки — `backend/`, uv ставит один пакет и `pg-core` в `.venv`, рантайм `python:3.12-slim` от пользователя `app`.
- `frontend/Dockerfile`: сборка Vite на `node:22-alpine`, раздача `dist/` через nginx; `frontend/nginx.conf` проксирует `/api/` и WebSocket `/api/ws/` на сервис `api`.
- `docker-compose.yml` поднимает postgres, redis, rustfs, api, generator и frontend; шаблон PPTX монтируется в generator. Фронтенд — на http://localhost:8080.

```bash
docker compose build
docker compose up
```

Переменные окружения лежат в `.env` в корне. Файл не коммитится, compose читает его автоматически и передаёт в `api` и `generator` через `env_file`; адреса инфраструктуры compose задаёт сам. Новую переменную добавляй и в `.env`, и в `.env.example` (он коммитится как шаблон). Секреты (`LLM_API_KEY`, `SECRET_KEY`, `PII_KEY`) — только в `.env`.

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
- Перед завершением задачи проверь: тесты проходят (`uv run pytest`), сервисы запускаются (`uv run api`, `uv run generator`), фронтенд собирается (`npm run build`).
