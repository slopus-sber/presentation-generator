import type { PresenceUser } from '../api/types'

const COLORS = ['#0083c7', '#2cb6b8', '#f99746', '#13375b', '#179dc1', '#81b2fc'].map((background) => ({ background }))
const ROLE = { owner: 'владелец', editor: 'редактирует', viewer: 'смотрит' } as const

function colorOf(key: string) {
  let h = 0
  for (const ch of key) {h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0}
  return COLORS[h % COLORS.length]
}

// Кто ещё открыл презентацию сейчас. Одного человека в нескольких вкладках показываем один раз; себя не показываем.
export function Presence({ users, me }: { users: PresenceUser[]; me: string | null }) {
  const others = [...new Map(users.filter((u) => u.principal !== me).map((u) => [u.principal, u])).values()]
  if (others.length === 0) {return null}
  const shown = others.slice(0, 4)
  const label = `Сейчас в презентации: ${others.map((u) => `${u.name} (${ROLE[u.role]})`).join(', ')}`
  return (
    <output className="presence" aria-label={label} title={label}>
      {shown.map((u) => (
        <span key={u.principal} className="avatar" style={colorOf(u.principal)} aria-hidden="true">
          {u.name.slice(0, 1).toUpperCase()}
        </span>
      ))}
      {others.length > shown.length && <span className="avatar more" aria-hidden="true">+{others.length - shown.length}</span>}
    </output>
  )
}
