# CI: зеркало в GitHub и сборка Docker-образов

Репозиторий живёт на GitVerse (`gitverse.ru/yakovlev05/presentation-generator-slopus`) — туда пушим и там ведём историю. Собирать образы в GitVerse CI неудобно: облачный раннер без docker.sock (только kaniko), без кэша, медленная сеть до внешних реестров и лимит на объём пакетов. Поэтому GitVerse только зеркалирует `master` в ветку `main` на GitHub (`github.com/slopus-sber/presentation-generator`, основная ветка там — `main`), а образы собирает GitHub Actions.

## Workflow

| Файл | Где | Когда | Что делает |
|---|---|---|---|
| `.gitverse/workflows/mirror-github.yaml` | GitVerse | любой push в `master`, или вручную | `git push --force` текущего `master` в `main` на GitHub |
| `.github/workflows/backend-image.yml` | GitHub | push в `main` с изменениями в `backend/**`, или вручную | образы `presentation-generator-api`, `presentation-generator-generator` |
| `.github/workflows/frontend-image.yml` | GitHub | push в `main` с изменениями в `frontend/**`, или вручную | образ `presentation-generator-frontend` |

Push из зеркала сделан персональным токеном, а не `GITHUB_TOKEN`, поэтому `on: push` в GitHub срабатывает как обычно.

Каждый образ получает два тега: SHA коммита и `latest`. Полное имя: `ghcr.io/slopus-sber/presentation-generator-<service>:<tag>`. Кэш слоёв — GitHub Actions cache (`type=gha`).

## Правила

- Источник правды — GitVerse. В GitHub руками не коммитим: зеркало перезаписывается `--force`.
- Workflow для GitVerse — в `.gitverse/workflows/` (контекст `gitverse.*`), для GitHub — в `.github/workflows/` (контекст `github.*`). GitVerse не запускает `.github/workflows/`, GitHub — `.gitverse/workflows/`.
- В GitVerse имена секретов не могут начинаться с `GITHUB_`, `GITEA_`, `GITLAB_`, `GITVERSE_`.

## Настройка (один раз)

1. В GitHub создать fine-grained PAT на репозиторий `slopus-sber/presentation-generator` с правами **Contents: Read and write** и **Workflows: Read and write** (без второго GitHub отклонит push коммита, меняющего `.github/workflows/`). Если организация требует одобрения fine-grained токенов — одобрить его в настройках организации.
2. В GitVerse → настройки репозитория → секреты CI/CD добавить `MIRROR_TOKEN` с этим токеном.
3. Для публикации в ghcr.io секреты не нужны: workflow использует встроенный `GITHUB_TOKEN` с `packages: write`. Если организация запрещает это, в GitHub → Settings → Actions → General → Workflow permissions включить «Read and write permissions».
4. После первой публикации пакеты появятся в организации; чтобы `docker pull` работал без логина, сделать их публичными (страница пакета → Package settings → Change visibility).

## Использование образов

```bash
docker pull ghcr.io/slopus-sber/presentation-generator-api:latest
```

Для приватных пакетов сначала `docker login ghcr.io` (логин GitHub и PAT с `read:packages`).
