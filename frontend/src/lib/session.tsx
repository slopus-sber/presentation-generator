import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../api/http'
import type { User } from '../api/types'
import { SessionContext } from './sessionContext'

// Сессия: гость или пользователь. Гостевая cookie выдаётся сервером при первом запросе.
export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    api
      .me()
      .then((r) =>{  setUser(r.user); })
      .catch(() =>{  setUser(null); })
      .finally(() =>{  setReady(true); })
  }, [])
  return <SessionContext.Provider value={{ user, ready, setUser }}>{children}</SessionContext.Provider>
}
