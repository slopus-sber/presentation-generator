// Copyright (c) 2026 SLOPUS Team
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
import { ErrorBoundary } from './components/ErrorBoundary'
import { SessionProvider } from './lib/session'
import { AppRoutes } from './pages/AppRoutes'

const root = document.querySelector('#root')
if (!root) {
  throw new Error('В index.html нет элемента #root')
}

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <SessionProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
      </SessionProvider>
    </ErrorBoundary>
  </StrictMode>,
)
