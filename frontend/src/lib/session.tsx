// Copyright (c) 2026 SLOPUS Team
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api } from '../api/http'
import type { User } from '../api/types'
import { SessionContext } from './sessionContext'

// Сессия: гость или пользователь. Гостевая cookie выдаётся сервером при первом запросе.
export function SessionProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    void (async () => {
      try {
        const session = await api.me()
        setUser(session.user)
      } catch {
        setUser(null)
      } finally {
        setReady(true)
      }
    })()
  }, [])
  const value = useMemo(() => ({ user, ready, setUser }), [user, ready])
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}
