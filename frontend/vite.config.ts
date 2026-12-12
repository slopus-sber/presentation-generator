// Copyright (c) 2026 SLOPUS Team
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// В dev-режиме /api (HTTP и WebSocket) проксируется на сервис api (uv run api, порт 8000; другой адрес — API_URL)
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/api': { target: process.env['API_URL'] ?? 'http://127.0.0.1:8000', ws: true } },
  },
})
