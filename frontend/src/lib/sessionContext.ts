// Copyright (c) 2026 SLOPUS Team
import { createContext, useContext } from 'react'
import type { User } from '../api/types'

export interface SessionValue {
  user: User | null
  ready: boolean
  setUser: (user: User | null) => void
}

// Вне SessionProvider сессии нет: менять нечего.
function noSession(): void {
  // пользователь не меняется
}

export const SessionContext = createContext<SessionValue>({ user: null, ready: false, setUser: noSession })

export const useSession = () => useContext(SessionContext)
