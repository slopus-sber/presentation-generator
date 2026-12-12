// Copyright (c) 2026 SLOPUS Team
import { createContext, useContext } from 'react'
import type { User } from '../api/types'

export type SessionValue = { user: User | null; ready: boolean; setUser: (u: User | null) => void }

export const SessionContext = createContext<SessionValue>({ user: null, ready: false, setUser: () => {} })

export const useSession = () => useContext(SessionContext)
