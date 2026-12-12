import type { Deck, Item, Op, Segment, Slide, SlideKind } from '../api/types'

// Зеркало pg_core.ops: применение операции и построение обратной для отмены.
// Операции, которые сервер отклонил бы (нет слайда, повтор id), здесь ничего не меняют:
// так повторное применение неподтверждённой правки после переподключения не создаёт дублей.

export const MAX_TITLE = 200
export const MAX_ITEMS = { bullets: 5, kpi: 4 } as const

export const newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 12)

// Сюда попадает только значение неизвестного варианта: TypeScript не даст забыть новый case.
export function unreachable(op: never): never {
  throw new Error(`Неизвестный вариант: ${JSON.stringify(op)}`)
}

export function applyOp(deck: Deck, op: Op): Deck {
  const slides = [...deck.slides]
  const idx = (id: string) => slides.findIndex((s) => s.id === id)
  switch (op.type) {
    case 'update_slide': {
      const i = idx(op.slide.id)
      if (i >= 0) {
        slides[i] = op.slide
      }
      return { ...deck, slides }
    }
    case 'insert_slide':
      if (idx(op.slide.id) >= 0) {
        return deck
      }
      slides.splice(Math.max(0, Math.min(op.index, slides.length)), 0, op.slide)
      return { ...deck, slides }
    case 'delete_slide': {
      const i = idx(op.id)
      if (i >= 0 && slides.length > 1) {
        slides.splice(i, 1)
      }
      return { ...deck, slides }
    }
    case 'move_slide': {
      const i = idx(op.id)
      if (i < 0) {
        return deck
      }
      const [s] = slides.splice(i, 1)
      if (!s) {
        return deck
      }
      slides.splice(Math.max(0, Math.min(op.index, slides.length)), 0, s)
      return { ...deck, slides }
    }
    case 'set_title':
      return { ...deck, title: op.title.trim().slice(0, MAX_TITLE) || deck.title }
    case 'replace_slides':
      if (op.slides.length === 0) {
        return deck
      }
      return { ...deck, slides: op.slides, facts: { ...deck.facts, ...op.facts } }
    default:
      return unreachable(op)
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
      const slide = deck.slides[i]
      // удаление отсутствующего или единственного слайда ничего не меняет — обратная операция та же
      if (!slide || deck.slides.length <= 1) {
        return op
      }
      return { type: 'insert_slide', index: i, slide }
    }
    case 'move_slide':
      return { type: 'move_slide', id: op.id, index: deck.slides.findIndex((s) => s.id === op.id) }
    case 'set_title':
      return { type: 'set_title', title: deck.title }
    case 'replace_slides':
      return { type: 'replace_slides', slides: deck.slides, facts: deck.facts }
    default:
      return unreachable(op)
  }
}

// --- Текст слайдов ---

export const plain = (segs: Segment[]) => segs.map((s) => s.text).join('')
export const text = (t: string): Segment[] => (t ? [{ text: t }] : [])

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
  // Пустые поля показывают подсказки и не попадают в файл: заглушек вроде «0» на слайде нет
  const withItems = kind === 'bullets' || kind === 'kpi'
  return { ...base, title: [], items: withItems ? [item(''), item('')] : [] }
}

/** Смена типа слайда с переносом содержимого. */
export function convertSlide(s: Slide, kind: SlideKind): Slide {
  if (s.kind === kind) {
    return s
  }
  let items = s.items
  if (kind === 'bullets') {
    items = s.items.map((i) => ({ ...i, text: i.value.length > 0 ? [...i.value, { text: ' — ' }, ...i.text] : i.text, value: [] }))
    items = items.slice(0, MAX_ITEMS.bullets)
    if (items.length === 0) {
      items = blankSlide('bullets').items
    }
  } else if (kind === 'kpi') {
    // Цифру не выдумываем: пустое поле показывает подсказку и не попадает в файл
    items = s.items.slice(0, MAX_ITEMS.kpi)
    if (items.length < 2) {
      items = blankSlide('kpi').items
    }
  } else {
    items = []
  }
  const subtitle = kind === 'section' || kind === 'title' || kind === 'closing' ? s.subtitle : []
  return { ...s, kind, items, subtitle }
}
