// Copyright (c) 2026 SLOPUS Team
// Цвет участника совместной правки: один и тот же у аватара, курсора и выделения.
const COLORS = ['#0083c7', '#2cb6b8', '#f97316', '#13375b', '#9b5de5', '#e5487a'] as const

export function userColor(key: string): string {
  let h = 0
  for (const ch of key) {
    h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  }
  return COLORS[h % COLORS.length] ?? COLORS[0]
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
