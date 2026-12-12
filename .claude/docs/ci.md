# CI: сборка Docker-образов на GitVerse

Репозиторий живёт на GitVerse (`gitverse.ru/yakovlev05/presentation-generator-slopus`). CI — GitVerse CI/CD, синтаксис почти как у GitHub Actions, но с отличиями ниже.

## Workflow

| Файл | Когда запускается | Что публикует |
|---|---|---|
| `.gitverse/workflows/backend-image.yaml` | push в `master` с изменениями в `backend/**`, или вручную | `presentation-generator-api`, `presentation-generator-generator` |
| `.gitverse/workflows/frontend-image.yaml` | push в `master` с изменениями в `frontend/**`, или вручную | `presentation-generator-frontend` |

Каждый образ получает два тега: SHA коммита и `latest`. Полное имя: `gitverse.ru/yakovlev05/presentation-generator-<service>:<tag>`.

## Особенности GitVerse (проверено по документации, декабрь 2026)

- Workflow лежат в `.gitverse/workflows/`, а не в `.github/workflows/`.
- Контекст называется `gitverse.*` (`gitverse.sha`, `gitverse.workspace`), а не `github.*`.
- На облачном раннере (`runs-on: ubuntu-latest`) нет docker.sock, поэтому `docker build` не работает. Образы собирает kaniko (`gcr.io/kaniko-project/executor`), доступ к реестру — через `$DOCKER_CONFIG/config.json`, который пишет workflow.
- Лимит облачного раннера — 30 минут на job, кэша между запусками нет.
- Сеть до `ghcr.io` и Docker Hub из облака GitVerse медленная: сборка бэкенда на базе `ghcr.io/astral-sh/uv` висела 8+ минут на распаковке. Поэтому базовые образы берём только с Docker Hub через зеркало (`--registry-mirror=dh-mirror.gitverse.ru`), а uv ставим из PyPI. Кэш слоёв kaniko (`--cache-repo`) не используем: QRATOR перед реестром GitVerse отвечает `413 Request Entity Too Large` на крупные слои (kaniko грузит слой одним PATCH), а после этого push образа падал с `403`.
- Встроенного токена для реестра нет. Имена секретов не могут начинаться с `GITHUB_`, `GITEA_`, `GITLAB_`, `GITVERSE_`.

## Настройка (один раз)

1. В профиле GitVerse → «Управление токенами» создать персональный токен с правом записи в пакеты.
2. В настройках репозитория → секреты CI/CD добавить:
   - `REGISTRY_TOKEN` — этот токен (обязательно);
   - `REGISTRY_USER` — логин в GitVerse (необязательно: по умолчанию берётся `gitverse.actor`, автор push).

Ошибка kaniko `Invalid auth configuration file` означает пустой логин в `config.json` — секрет не задан или пришёл пустым. Шаг «Подготовить доступ kaniko к реестру» теперь падает раньше с понятным сообщением.

## Пакеты во вкладке репозитория

Образ из CI публикуется в профиль владельца токена (`gitverse.ru/<владелец>/<образ>`). Сам к репозиторию он не привязывается: ни имя образа, ни OCI-метки на это не влияют. Привязать один раз вручную для каждого из трёх пакетов: страница пакета → **Редактировать** → выбрать репозиторий → **Сохранить**. После этого пакет появится во вкладке **Пакеты** репозитория, а новые версии останутся привязанными.

Встроенного токена для реестра (аналога `GITHUB_TOKEN`) в GitVerse CI нет: в контекстах есть только `gitverse`, `env`, `secrets`, `vars` и т. п. Поэтому нужен персональный токен с доступом к пакетам на **Запись** в секрете `REGISTRY_TOKEN`.

## Использование образов

```bash
docker login gitverse.ru
docker pull gitverse.ru/yakovlev05/presentation-generator-api:latest
```

Документация: [CI/CD FAQ](https://gitverse.ru/docs/cicd/faq/), [облачные раннеры](https://gitverse.ru/docs/cicd/docs/runners/cloud-hosted), [Docker-пакеты](https://gitverse.ru/docs/artifactory/packages-uc/docker-packages-uc/), [примеры workflow](https://gitverse.ru/actions/starter-workflows).
