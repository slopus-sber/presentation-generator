# syntax=docker/dockerfile:1

# --- build: собираем статику Vite ---
# node:22-alpine
FROM node@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS build

WORKDIR /app

# .npmrc задаёт реестр npm — копируем вместе с манифестами
COPY package.json package-lock.json .npmrc ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts

COPY . .
RUN npm run build

# --- runtime: отдаём dist/ через nginx ---
# Образ nginx без root: порт 8080, пользователь nginx (uid 101)
# nginxinc/nginx-unprivileged:1.27-alpine
FROM nginxinc/nginx-unprivileged@sha256:65e3e85dbaed8ba248841d9d58a899b6197106c23cb0ff1a132b7bfe0547e4c0 AS runtime
LABEL maintainer="SLOPUS Team"

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

USER 101
# wget — из busybox базового alpine-образа.
HEALTHCHECK --interval=30s --timeout=5s \
    CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/"]
EXPOSE 8080
