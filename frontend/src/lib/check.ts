// Copyright (c) 2026 SLOPUS Team
import type { CheckEntry, CheckReport, Deck, Segment, Slide } from '../api/types'
import { plain } from './ops'

// Отчёт проверки цифр, дат и фамилий по докладу (считает сервер, см. pg_core/factcheck.py).
// Отчёт относится к последней ревизии сервера. Пока свежая правка не подтверждена, текст поля
// мог измениться: такие записи не показываем, пока не придёт отчёт по новой версии.

function fieldSegs(slide: Slide, entry: CheckEntry): Segment[] | undefined {
  if (entry.part === 'title') {
    return slide.title
  }
  if (entry.part === 'subtitle') {
    return slide.subtitle
  }
  const item = slide.items.find(candidate => candidate.id === entry.item_id)
  if (!item) {
    return undefined
  }
  if (entry.part === 'value') {
    return item.value
  }
  if (entry.part === 'text') {
    return item.text
  }
  return item.cells?.[entry.cell ?? -1]
}

/** Записи отчёта, которые совпадают с текущим текстом слайдов, с номером слайда по текущему порядку. */
export function liveEntries(report: CheckReport | null, deck: Deck | null): CheckEntry[] {
  if (!report || !deck) {
    return []
  }
  const slides = new Map(deck.slides.map((slide, index) => [slide.id, { slide, number: index + 1 }]))
  const live: CheckEntry[] = []
  for (const entry of report.entries) {
    const found = slides.get(entry.slide_id)
    if (found !== undefined && stillMatches(found.slide, entry)) {
      live.push({ ...entry, slide: found.number })
    }
  }
  return live
}

// Текст записи всё ещё стоит в своём поле слайда.
function stillMatches(slide: Slide, entry: CheckEntry): boolean {
  const segs = fieldSegs(slide, entry)
  return segs !== undefined && plain(segs).slice(entry.start, entry.end) === entry.text
}

/** Неподтверждённые значения по слайдам. */
export function unconfirmedBySlide(entries: CheckEntry[]): Map<string, CheckEntry[]> {
  const bySlide = new Map<string, CheckEntry[]>()
  for (const entry of entries) {
    if (!entry.ok) {
      bySlide.set(entry.slide_id, [...(bySlide.get(entry.slide_id) ?? []), entry])
    }
  }
  return bySlide
}

/** Ключ записи отчёта: одно значение в одном поле слайда. */
export const entryKey = (entry: CheckEntry) => `${entry.slide_id}:${entry.item_id ?? ''}:${entry.part}:${String(entry.cell ?? '')}:${String(entry.start)}`

export const KIND_LABEL: Record<CheckEntry['kind'], string> = { number: 'Число', date: 'Дата', name: 'Фамилия' }
