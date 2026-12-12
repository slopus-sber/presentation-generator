// Copyright (c) 2026 SLOPUS Team
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// В dev-режиме /api (HTTP и WebSocket) проксируется на сервис api (uv run api, порт 8000; другой адрес — API_URL)
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/api': { target: process.env['API_URL'] ?? 'http://127.0.0.1:8000', ws: true } },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx', 'src/vite-env.d.ts'],
      // Отчёт кладём в корень репозитория с путями от корня (frontend/src/…):
      // SonarQube читает coverage/lcov.info из корня (sonar-project.properties).
      reportsDirectory: '../coverage',
      reporter: ['text-summary', ['lcov', { projectRoot: '..' }]],
    },
  },
})
