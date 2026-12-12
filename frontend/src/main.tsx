import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'
import './index.css'
import { ErrorBoundary } from './components/ErrorBoundary'
import { SessionProvider } from './lib/session'
import { Auth } from './pages/Auth'
import { Landing } from './pages/Landing'
import { ProjectPage } from './pages/ProjectPage'
import { Projects } from './pages/Projects'
import { SharedLink } from './pages/SharedLink'

const root = document.querySelector('#root')
if (!root) {
  throw new Error('В index.html нет элемента #root')
}

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <SessionProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/p/:id" element={<ProjectPage />} />
          <Route path="/s/:token" element={<SharedLink />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/login" element={<Auth />} />
          <Route path="*" element={<Landing />} />
        </Routes>
      </BrowserRouter>
      </SessionProvider>
    </ErrorBoundary>
  </StrictMode>,
)
