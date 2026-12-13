// Copyright (c) 2026 SLOPUS Team
// Заготовки документа для тестов: слайды, пункты и презентация с понятными значениями по умолчанию.
import type { Deck, Item, Segment, Slide, SlideKind } from '../api/types'

export function seg(text: string, fact?: string): Segment {
  if (fact === undefined) {
    return { text }
  }
  return { text, fact }
}

// Пустая строка — пустое поле, без сегментов.
function segs(text: string): Segment[] {
  if (text === '') {
    return []
  }
  return [seg(text)]
}

export function item(id: string, value = '', text = '', cells?: string[]): Item {
  const made: Item = { id, value: segs(value), text: segs(text) }
  if (cells) {
    made.cells = cells.map(cell => segs(cell))
  }
  return made
}

export function slide(id: string, kind: SlideKind = 'bullets', items: Item[] = [], title = ''): Slide {
  return { id, kind, items, title: segs(title), subtitle: [], notes: '' }
}

export function deck(slides: Slide[], title = 'Презентация'): Deck {
  return { slides, title, schema_version: 1, mode: 'grounded', facts: {}, warnings: [], pii_hidden: 0 }
}
