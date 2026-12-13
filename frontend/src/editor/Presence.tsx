// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { PresenceUser, Slide } from '../api/types'
import { avatarStyle } from '../lib/userColor'
import { useRemoteCursors } from './cursorHooks'
import type { CursorHub } from './cursorHub'

const ROLE = { owner: 'владелец', editor: 'редактирует', viewer: 'смотрит' } as const
const SHOWN = 4

type Props = { users: PresenceUser[]; me: string | undefined; cursors: CursorHub; slides: Slide[]; onSelect: (i: number) => void }

function Avatar({ user, at, onSelect }: { user: PresenceUser; at: number; onSelect: (i: number) => void }) {
  const go = useCallback(() => {
    onSelect(at)
  }, [onSelect, at])
  const letter = user.name.slice(0, 1).toUpperCase()
  const who = `${user.name} (${ROLE[user.role]})`
  if (at < 0) {
    return (
      <span className="avatar" style={avatarStyle(user.principal)} title={who}>
        {letter}
      </span>
    )
  }
  return (
    <button type="button" className="avatar" style={avatarStyle(user.principal)} title={`${who}, слайд ${at + 1}. Нажмите, чтобы перейти к нему`} aria-label={`Перейти к слайду, где ${user.name}`} onClick={go}>
      {letter}
    </button>
  )
}

// Кто ещё открыл презентацию сейчас. Одного человека в нескольких вкладках показываем один раз; себя не показываем.
// Нажатие на аватар открывает слайд, на котором сейчас этот человек.
export function Presence({ users, me, cursors, slides, onSelect }: Props) {
  const remote = useRemoteCursors(cursors)
  const others = [...new Map(users.filter((u) => u.principal !== me).map((u) => [u.principal, u])).values()]
  if (others.length === 0) {
    return null
  }
  const slideOf = (principal: string) => {
    const id = remote.find((c) => c.principal === principal && c.slide !== null)?.slide
    return slides.findIndex((s) => s.id === id)
  }
  const label = `Сейчас в презентации: ${others.map((u) => `${u.name} (${ROLE[u.role]})`).join(', ')}`
  return (
    <output className="presence" aria-label={label}>
      {others.slice(0, SHOWN).map((u) => (
        <Avatar key={u.principal} user={u} at={slideOf(u.principal)} onSelect={onSelect} />
      ))}
      {others.length > SHOWN && (
        <span className="avatar more" title={label}>
          +{others.length - SHOWN}
        </span>
      )}
    </output>
  )
}
