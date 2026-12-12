// Copyright (c) 2026 SLOPUS Team
import type { DraftDeck, Item, Segment, Slide } from '../api/types'
import { plain } from '../lib/ops'

// Живая отрисовка генерации: черновик слайдов (DraftDeck) печатается на экране посимвольно.
// Модель пишет поля слайда не по порядку (ключи JSON идут по алфавиту: пункты раньше заголовка),
// поэтому печатаем только дописанные слайды: слайд дописан, когда модель начала следующий.

// Этапы генерации, пока generator не прислал свои (pg_core.models.STAGES).
export const DEFAULT_STAGES = ['Читаем материалы', 'Разбираем содержание', 'Продумываем структуру', 'Составляем слайды', 'Проверяем слайды', 'Открываем редактор']

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Невидимый знак в конце печатаемого поля: по нему находим место курсора на слайде.
export const CARET = '​'

// pending — слайд ещё пишется моделью (рисуем заготовку), hidden — дописан, но очередь печати
// до него не дошла, typing — печатается, done — напечатан.
export type LiveState = 'pending' | 'hidden' | 'typing' | 'done'

export type LiveView = {
  // Порядок показа: титульный, содержательные, финальный.
  slides: Slide[]
  states: LiveState[]
  // Слайд, на котором сейчас курсор; null — всё напечатано.
  cursor: number | null
  // Сколько символов можно напечатать сейчас и сколько уже напечатано.
  target: number
}

const TITLE_ID = 'live-title'
const CLOSING_ID = 'live-closing'
const CLOSING_TEXT = 'Спасибо за внимание!'

const seg = (text: string): Segment[] => (text === '' ? [] : [{ text }])

function emptySlide(id: string, kind: Slide['kind']): Slide {
  return { id, kind, title: [], subtitle: [], items: [], notes: '' }
}

/** Слайды для показа и порядок их печати по черновику. */
export function liveDeck(draft: DraftDeck | null, planned: number) {
  const content = draft?.slides ?? []
  const complete = draft?.complete ?? false
  const total = Math.max(draft?.total ?? planned, content.length)
  const ready = complete || draft?.writing === true ? content.length : Math.max(0, content.length - 1)
  const title: Slide = { ...emptySlide(TITLE_ID, 'title'), title: seg(complete ? (draft?.title ?? '') : ''), subtitle: seg(draft?.speaker ?? '') }
  const placeholders = Array.from({ length: total - content.length }, (_, i) => emptySlide(`live-pending-${String(i)}`, 'bullets'))
  const closing: Slide = { ...emptySlide(CLOSING_ID, 'closing'), title: seg(CLOSING_TEXT) }
  const slides = [title, ...content, ...placeholders, closing]
  // Печатаем содержание, потом название (модель пишет его последним) и финальный слайд.
  const order = Array.from({ length: ready }, (_, i) => i + 1)
  if (complete) {
    order.push(0, slides.length - 1)
  }
  return { slides, order, complete }
}

type Field = 'title' | 'subtitle'

function fieldLength(s: Slide): number {
  return plain(s.title).length + plain(s.subtitle).length + s.items.reduce((n, it) => n + plain(it.value).length + plain(it.text).length, 0)
}

// Обрезает слайд до left символов в порядке: заголовок, подзаголовок, пункты (значение, подпись).
// Пункты, до которых печать не дошла, не показываются: они «добавляются» по одному.
function cut(slide: Slide, budget: number): { slide: Slide; used: number; typing: boolean } {
  let left = budget
  let typing = false
  const take = (segs: Segment[]): Segment[] => {
    const text = plain(segs)
    if (typing) {
      return []
    }
    if (left >= text.length) {
      left -= text.length
      return segs
    }
    const part = text.slice(0, left) + CARET
    left = 0
    typing = true
    return [{ text: part }]
  }
  const out: Slide = { ...slide }
  for (const f of ['title', 'subtitle'] as Field[]) {
    out[f] = take(slide[f])
  }
  const items: Item[] = []
  for (const it of slide.items) {
    if (typing) {
      break
    }
    const value = take(it.value)
    const text = take(it.text)
    items.push({ ...it, value, text })
  }
  out.items = items
  // Заметки появляются целиком, когда слайд напечатан.
  out.notes = typing ? '' : slide.notes
  return { slide: out, used: budget - left, typing }
}

/** Что видно на экране, когда напечатано budget символов. */
export function reveal(draft: DraftDeck | null, planned: number, budget: number): LiveView {
  const { slides, order } = liveDeck(draft, planned)
  const states: LiveState[] = slides.map(() => 'pending')
  const view = [...slides]
  let left = Math.max(0, budget)
  let cursor: number | null = null
  let target = 0
  for (const i of order) {
    const s = slides[i]
    if (!s) {
      continue
    }
    const len = fieldLength(s)
    target += len
    if (left <= 0 && len > 0) {
      states[i] = 'hidden'
      view[i] = { ...s, title: [], subtitle: [], items: [], notes: '' }
      continue
    }
    const r = cut(s, left)
    left -= r.used
    view[i] = r.slide
    states[i] = r.typing ? 'typing' : 'done'
    if (r.typing && cursor === null) {
      cursor = i
    }
  }
  return { slides: view, states, cursor: cursor ?? idleCursor(states), target }
}

// Печатать нечего: курсор «думает» над первым недописанным слайдом. Пока не готов ни один
// слайд — над титульным (первым), хотя печатается он последним: иначе в начале выделен второй.
function idleCursor(states: LiveState[]): number | null {
  const waiting = (st: LiveState) => st === 'pending' || st === 'hidden'
  const next = states.findIndex((st, i) => waiting(st) && i > 0)
  if (next !== -1 && states.includes('done')) {
    return next
  }
  const first = states.findIndex((st) => waiting(st))
  return first === -1 ? null : first
}
