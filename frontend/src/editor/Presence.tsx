// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { PresenceUser, Slide } from '../api/types'
import { avatarStyle } from '../lib/userColor'
import { useRemoteCursors } from './cursorHooks'
import type { CursorHub } from './cursorHub'

const ROLE = { owner: 'владелец', editor: 'редактирует', viewer: 'смотрит' } as const
const SHOWN = 4

interface Properties {
  users: PresenceUser[]
  me: string | undefined
  cursors: CursorHub
  slides: Slide[]
  onSelect: (index: number) => void
}

interface AvatarProperties {
  user: PresenceUser
  at: number
  onSelect: (index: number) => void
}

function describe(user: Readonly<PresenceUser>): string {
  return `${user.name} (${ROLE[user.role]})`
}

function Avatar({ user, at, onSelect }: Readonly<AvatarProperties>) {
  const go = useCallback(() => {
    onSelect(at)
  }, [onSelect, at])
  const letter = user.name.slice(0, 1).toUpperCase()
  const who = describe(user)
  if (at < 0) {
    return (
      <span className="avatar" style={avatarStyle(user.principal)} title={who}>
        {letter}
      </span>
    )
  }
  return (
    <button type="button" className="avatar" style={avatarStyle(user.principal)} title={`${who}, слайд ${String(at + 1)}. Нажмите, чтобы перейти к нему`} aria-label={`Перейти к слайду, где ${user.name}`} onClick={go}>
      {letter}
    </button>
  )
}

// Кто ещё открыл презентацию сейчас. Одного человека в нескольких вкладках показываем один раз; себя не показываем.
// Нажатие на аватар открывает слайд, на котором сейчас этот человек.
export function Presence({ users, me, cursors, slides, onSelect }: Readonly<Properties>) {
  const remote = useRemoteCursors(cursors)
  const others = [...new Map(users.filter(user => user.principal !== me).map(user => [user.principal, user])).values()]
  if (others.length === 0) {
    return false
  }
  const slideOf = (principal: string) => {
    const id = remote.find(cursor => cursor.principal === principal && cursor.slide !== null)?.slide
    return slides.findIndex(slide => slide.id === id)
  }
  const label = `Сейчас в презентации: ${others.map(user => describe(user)).join(', ')}`
  return (
    <output className="presence" aria-label={label}>
      {others.slice(0, SHOWN).map(user => (
        <Avatar key={user.principal} user={user} at={slideOf(user.principal)} onSelect={onSelect} />
      ))}
      {others.length > SHOWN && (
        <span className="avatar more" title={label}>
          +{others.length - SHOWN}
        </span>
      )}
    </output>
  )
}
