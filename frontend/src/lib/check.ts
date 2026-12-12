// Copyright (c) 2026 SLOPUS Team
import type { CheckEntry, CheckReport, Deck, Segment, Slide } from '../api/types'
import { plain } from './ops'

// Отчёт проверки цифр, дат и фамилий по докладу (считает сервер, см. pg_core/factcheck.py).
// Отчёт относится к последней ревизии сервера. Пока свежая правка не подтверждена, текст поля
// мог измениться: такие записи не показываем, пока не придёт отчёт по новой версии.

function fieldSegs(slide: Slide, e: CheckEntry): Segment[] | null {
  if (e.part === 'title') {
    return slide.title
  }
  if (e.part === 'subtitle') {
    return slide.subtitle
  }
  const item = slide.items.find((i) => i.id === e.item_id)
  if (!item) {
    return null
  }
  if (e.part === 'value') {
    return item.value
  }
  if (e.part === 'text') {
    return item.text
  }
  return item.cells?.[e.cell ?? -1] ?? null
}

/** Записи отчёта, которые совпадают с текущим текстом слайдов, с номером слайда по текущему порядку. */
export function liveEntries(report: CheckReport | null, deck: Deck | null): CheckEntry[] {
  if (!report || !deck) {
    return []
  }
  const slides = new Map(deck.slides.map((s, i) => [s.id, { slide: s, n: i + 1 }]))
  const out: CheckEntry[] = []
  for (const e of report.entries) {
    const found = slides.get(e.slide_id)
    const segs = found ? fieldSegs(found.slide, e) : null
    if (found && segs && plain(segs).slice(e.start, e.end) === e.text) {
      out.push({ ...e, slide: found.n })
    }
  }
  return out
}

/** Неподтверждённые значения по слайдам. */
export function unconfirmedBySlide(entries: CheckEntry[]): Map<string, CheckEntry[]> {
  const m = new Map<string, CheckEntry[]>()
  for (const e of entries) {
    if (!e.ok) {
      m.set(e.slide_id, [...(m.get(e.slide_id) ?? []), e])
    }
  }
  return m
}

/** Ключ записи отчёта: одно значение в одном поле слайда. */
export const entryKey = (e: CheckEntry) => `${e.slide_id}:${e.item_id ?? ''}:${e.part}:${String(e.cell ?? '')}:${String(e.start)}`

export const KIND_LABEL: Record<CheckEntry['kind'], string> = { number: 'Число', date: 'Дата', name: 'Фамилия' }
