// Copyright (c) 2026 SLOPUS Team
// Цвет участника совместной правки: один и тот же у аватара, курсора и выделения.
const COLORS = ['#0083c7', '#2cb6b8', '#f97316', '#13375b', '#9b5de5', '#e5487a'] as const

// Множитель строкового хеша (как у String.hashCode в Java): цвета распределяются ровно.
const HASH_BASE = 31

export function userColor(key: string): string {
  let hash = 0
  for (const symbol of key) {
    hash = (hash * HASH_BASE + (symbol.codePointAt(0) ?? 0)) >>> 0
  }
  return COLORS[hash % COLORS.length] ?? COLORS[0]
}

const styles = new Map<string, { background: string }>()

/** Фон аватара; один объект на участника, чтобы не перерисовывать аватары. */
export function avatarStyle(key: string): { background: string } {
  let style = styles.get(key)
  if (!style) {
    style = { background: userColor(key) }
    styles.set(key, style)
  }
  return style
}
