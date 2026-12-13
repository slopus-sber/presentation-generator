// Copyright (c) 2026 SLOPUS Team
import { Route, Routes } from 'react-router'
import { Admin } from './Admin'
import { Auth } from './Auth'
import { Help } from './Help'
import { Landing } from './Landing'
import { ProjectPage } from './ProjectPage'
import { Projects } from './Projects'
import { SharedLink } from './SharedLink'

// Все страницы приложения.
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" Component={Landing} />
      <Route path="/p/:id" Component={ProjectPage} />
      <Route path="/s/:token" Component={SharedLink} />
      <Route path="/projects" Component={Projects} />
      <Route path="/login" Component={Auth} />
      <Route path="/help" Component={Help} />
      <Route path="/admin" Component={Admin} />
      <Route path="*" Component={Landing} />
    </Routes>
  )
}
