import type { Deck, Item, Op, Segment, Slide, SlideKind } from '../api/types'

// Зеркало pg_core.ops: применение операции и построение обратной для отмены.

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12)

export function applyOp(deck: Deck, op: Op): Deck {
  const slides = [...deck.slides]
  const idx = (id: string) => slides.findIndex((s) => s.id === id)
  switch (op.type) {
    case 'update_slide': {
      const i = idx(op.slide.id)
      if (i >= 0) slides[i] = op.slide
      return { ...deck, slides }
    }
    case 'insert_slide':
      slides.splice(Math.max(0, Math.min(op.index, slides.length)), 0, op.slide)
      return { ...deck, slides }
    case 'delete_slide': {
      const i = idx(op.id)
      if (i >= 0 && slides.length > 1) slides.splice(i, 1)
      return { ...deck, slides }
    }
    case 'move_slide': {
      const i = idx(op.id)
      if (i < 0) return deck
      const [s] = slides.splice(i, 1)
      slides.splice(Math.max(0, Math.min(op.index, slides.length)), 0, s)
      return { ...deck, slides }
    }
    case 'set_title':
      return { ...deck, title: op.title.trim() || deck.title }
    case 'replace_slides':
      return { ...deck, slides: op.slides, facts: { ...deck.facts, ...(op.facts ?? {}) } }
  }
}

export function inverseOp(deck: Deck, op: Op): Op {
  switch (op.type) {
    case 'update_slide':
      return { type: 'update_slide', slide: deck.slides.find((s) => s.id === op.slide.id) ?? op.slide }
    case 'insert_slide':
      return { type: 'delete_slide', id: op.slide.id }
    case 'delete_slide': {
      const i = deck.slides.findIndex((s) => s.id === op.id)
      return { type: 'insert_slide', index: i, slide: deck.slides[i] }
    }
    case 'move_slide':
      return { type: 'move_slide', id: op.id, index: deck.slides.findIndex((s) => s.id === op.id) }
    case 'set_title':
      return { type: 'set_title', title: deck.title }
    case 'replace_slides':
      return { type: 'replace_slides', slides: deck.slides }
  }
}

// --- Текст слайдов ---

export const plain = (segs: Segment[]) => segs.map((s) => s.text).join('')
export const text = (t: string): Segment[] => (t ? [{ text: t }] : [])

const DIGIT = /\d/

/** Цифры, которых нет в источнике: введены вручную или написаны нейросетью в режиме «по теме». */
export const hasUnverified = (segs: Segment[]) => segs.some((s) => !s.fact && DIGIT.test(s.text))

export function slideHasUnverified(s: Slide): boolean {
  return [s.title, s.subtitle, ...s.items.flatMap((i) => [i.text, i.value])].some(hasUnverified)
}

export const KIND_LABEL: Record<SlideKind, string> = {
  title: 'Титульный',
  section: 'Раздел',
  bullets: 'Пункты',
  kpi: 'Ключевые цифры',
  statement: 'Крупная фраза',
  closing: 'Финальный',
}

export function blankSlide(kind: SlideKind): Slide {
  const item = (t: string, v = ''): Item => ({ id: newId(), text: text(t), value: text(v) })
  const base = { id: newId(), kind, subtitle: [] as Segment[], items: [] as Item[], notes: '' }
  switch (kind) {
    case 'bullets':
      return { ...base, title: text('Новый слайд'), items: [item('Первый пункт'), item('Второй пункт')] }
    case 'kpi':
      return { ...base, title: text('Ключевые цифры'), items: [item('подпись к цифре', '0'), item('подпись к цифре', '0')] }
    case 'section':
      return { ...base, title: text('Новый раздел'), subtitle: text('Подзаголовок') }
    case 'statement':
      return { ...base, title: text('Главная мысль слайда') }
    default:
      return { ...base, title: text('Заголовок') }
  }
}

/** Смена типа слайда с переносом содержимого. */
export function convertSlide(s: Slide, kind: SlideKind): Slide {
  if (s.kind === kind) return s
  let items = s.items
  if (kind === 'bullets') {
    items = s.items.map((i) => ({ ...i, text: i.value.length ? [...i.value, { text: ' — ' }, ...i.text] : i.text, value: [] }))
    if (!items.length) items = blankSlide('bullets').items
  } else if (kind === 'kpi') {
    items = s.items.slice(0, 4).map((i) => (i.value.length ? i : { ...i, value: text('0') }))
    if (items.length < 2) items = blankSlide('kpi').items
  } else {
    items = []
  }
  const subtitle = kind === 'section' || kind === 'title' || kind === 'closing' ? s.subtitle : []
  return { ...s, kind, items, subtitle }
}
