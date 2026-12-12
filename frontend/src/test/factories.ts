// Copyright (c) 2026 SLOPUS Team
// Заготовки документа для тестов: слайды, пункты и презентация с понятными значениями по умолчанию.
import type { Deck, Item, Segment, Slide, SlideKind } from '../api/types'

export const seg = (text: string, fact?: string): Segment => (fact === undefined ? { text } : { text, fact })

export function item(id: string, value = '', text = '', cells?: string[]): Item {
  const out: Item = { id, value: value ? [seg(value)] : [], text: text ? [seg(text)] : [] }
  if (cells) {
    out.cells = cells.map((c) => (c ? [seg(c)] : []))
  }
  return out
}

export function slide(id: string, kind: SlideKind = 'bullets', items: Item[] = [], title = ''): Slide {
  return { id, kind, title: title ? [seg(title)] : [], subtitle: [], items, notes: '' }
}

export function deck(slides: Slide[], title = 'Презентация'): Deck {
  return { schema_version: 1, title, mode: 'grounded', slides, facts: {}, warnings: [], pii_hidden: 0 }
}
