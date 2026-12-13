// Copyright (c) 2026 SLOPUS Team
// Числа в тексте слайда — так же, как их читает генератор (pg_core.numbers).

/** Число из текста так же, как его читает генератор (pg_core.numbers.parse_value): «1 742,5 %» → 1742.5. */
export function parseNumber(raw: string): number | null {
  if (/^\d{1,2}\.\d{1,2}\.\d{2,4}$/u.test(raw.trim())) {
    return null
  }
  const m = /^\s*[-−]?(?:\d{1,3}(?:[\u0020\u00A0\u202F]\d{3})+|\d+)(?:[.,]\d+)?/u.exec(raw)
  if (!m) {
    return null
  }
  const n = Number(m[0].trim().replaceAll(/[\u0020\u00A0\u202F]/gu, '').replace(',', '.').replace('−', '-'))
  if (!Number.isFinite(n)) {
    return null
  }
  return n
}

/** Текст после числа в начале строки, строчными; нет числа — пусто. */
function numberTail(raw: string): string {
  const trimmed = raw.trim()
  const match = /^[-−]?(?:\d{1,3}(?:[\u0020\u00A0\u202F]\d{3})+|\d+)(?:[.,]\d+)?/u.exec(trimmed)
  if (!match) {
    return ''
  }
  return trimmed.slice(match[0].length).trim().toLowerCase()
}

/** Единица после числа для сравнения, как pg_core.numbers.unit_key: «98,7 %» → «%», «1,4 млрд» → «млрд». */
export function unitKey(raw: string): string {
  const tail = numberTail(raw)
  // Точки в конце снимаем циклом: регулярка /\.+$/ перебирает с возвратом на строках из точек
  let end = tail.length
  while (tail.endsWith('.', end)) {
    end -= 1
  }
  const unit = tail.slice(0, end)
  const same: [string, string][] = [
    ['процент', '%'],
    ['тыс', 'тыс'],
    ['миллиард', 'млрд'],
    ['миллион', 'млн'],
  ]
  return same.find(([p]) => unit.startsWith(p))?.[1] ?? unit
}
