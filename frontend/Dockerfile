# syntax=docker/dockerfile:1

# --- build: собираем статику Vite ---
FROM node:22-alpine AS build

WORKDIR /app

# .npmrc задаёт реестр npm — копируем вместе с манифестами
COPY package.json package-lock.json .npmrc ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts

COPY . .
RUN npm run build

# --- runtime: отдаём dist/ через nginx ---
FROM nginx:1.27-alpine AS runtime

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
