// Copyright (c) 2026 SLOPUS Team
import type { DraftDeck, Item, Segment, Slide } from '../api/types'
import { plain } from '../lib/ops'

// Живая отрисовка генерации: черновик слайдов (DraftDeck) печатается на экране посимвольно.
// Модель пишет поля слайда не по порядку (ключи JSON идут по алфавиту: пункты раньше заголовка),
// поэтому печатаем только дописанные слайды: слайд дописан, когда модель начала следующий.

// Этапы генерации, пока generator не прислал свои (pg_core.models.STAGES).
export const DEFAULT_STAGES = ['Читаем материалы', 'Разбираем содержание', 'Продумываем структуру', 'Составляем слайды', 'Проверяем слайды', 'Открываем редактор']

export const reducedMotion = () => globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches

// Невидимый знак в конце печатаемого поля: по нему находим место курсора на слайде.
export const CARET = '​'

// pending — слайд ещё пишется моделью (рисуем заготовку), hidden — дописан, но очередь печати
// до него не дошла, typing — печатается, done — напечатан.
export type LiveState = 'pending' | 'hidden' | 'typing' | 'done'

export interface LiveView {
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

function seg(text: string): Segment[] {
  if (text === '') {
    return []
  }
  return [{ text }]
}

function emptySlide(id: string, kind: Slide['kind']): Slide {
  return { id, kind, title: [], subtitle: [], items: [], notes: '' }
}

// Сколько слайдов черновика дописано: последний ещё пишется, пока модель не начала следующий.
function readyCount(draft: Readonly<DraftDeck>): number {
  if (draft.complete || draft.writing) {
    return draft.slides.length
  }
  return Math.max(0, draft.slides.length - 1)
}

// Титульный слайд: название модель пишет последним, поэтому до конца ответа оно пустое.
function titleSlide(draft: Readonly<DraftDeck>): Slide {
  const slide = { ...emptySlide(TITLE_ID, 'title'), subtitle: seg(draft.speaker) }
  if (draft.complete) {
    slide.title = seg(draft.title)
  }
  return slide
}

const NO_DRAFT: DraftDeck = { title: '', speaker: '', slides: [], writing: false, complete: false, total: 0 }

/** Слайды для показа и порядок их печати по черновику. */
export function liveDeck(draft: DraftDeck | null, planned: number) {
  const current = draft ?? { ...NO_DRAFT, total: planned }
  const content = current.slides
  const total = Math.max(current.total, content.length)
  const placeholders = Array.from({ length: total - content.length }, (_, index) => emptySlide(`live-pending-${String(index)}`, 'bullets'))
  const closing: Slide = { ...emptySlide(CLOSING_ID, 'closing'), title: seg(CLOSING_TEXT) }
  const slides = [titleSlide(current), ...content, ...placeholders, closing]
  // Печатаем содержание, потом название (модель пишет его последним) и финальный слайд.
  const order = Array.from({ length: readyCount(current) }, (_, index) => index + 1)
  if (current.complete) {
    order.push(0, slides.length - 1)
  }
  return { slides, order, complete: current.complete }
}

function fieldLength(s: Slide): number {
  return plain(s.title).length + plain(s.subtitle).length + s.items.reduce((n, it) => n + plain(it.value).length + plain(it.text).length, 0)
}

// Обрезает слайд до left символов в порядке: заголовок, подзаголовок, пункты (значение, подпись).
// Пункты, до которых печать не дошла, не показываются: они «добавляются» по одному.
function cut(slide: Slide, budget: number): { slide: Slide; used: number; typing: boolean } {
  // Состояние печати меняется внутри take: держим его в объекте, а не в замкнутых переменных.
  const state = { left: budget, typing: false }
  const take = (segs: Segment[]): Segment[] => {
    const text = plain(segs)
    if (state.typing) {
      return []
    }
    if (state.left >= text.length) {
      state.left -= text.length
      return segs
    }
    const part = text.slice(0, state.left) + CARET
    state.left = 0
    state.typing = true
    return [{ text: part }]
  }
  const out: Slide = { ...slide, title: take(slide.title), subtitle: take(slide.subtitle) }
  const items: Item[] = []
  for (const item of slide.items) {
    if (state.typing) {
      break
    }
    const value = take(item.value)
    const text = take(item.text)
    items.push({ ...item, value, text })
  }
  out.items = items
  // Заметки появляются целиком, когда слайд напечатан.
  out.notes = slide.notes
  if (state.typing) {
    out.notes = ''
  }
  return { slide: out, used: budget - state.left, typing: state.typing }
}

// Слайд в очереди печати: до него не дошли (hidden), печатается (typing) или напечатан (done).
function showSlide(slide: Slide, left: number, length: number): { slide: Slide; used: number; state: LiveState } {
  if (left <= 0 && length > 0) {
    return { slide: { ...slide, title: [], subtitle: [], items: [], notes: '' }, used: 0, state: 'hidden' }
  }
  const shown = cut(slide, left)
  if (shown.typing) {
    return { slide: shown.slide, used: shown.used, state: 'typing' }
  }
  return { slide: shown.slide, used: shown.used, state: 'done' }
}

/** Что видно на экране, когда напечатано budget символов. */
export function reveal(draft: DraftDeck | null, planned: number, budget: number): LiveView {
  const { slides, order } = liveDeck(draft, planned)
  const states: LiveState[] = slides.map(() => 'pending')
  const view = [...slides]
  let left = Math.max(0, budget)
  let cursor: number | null = null
  let target = 0
  for (const index of order) {
    const slide = slides[index]
    if (slide !== undefined) {
      const length = fieldLength(slide)
      target += length
      const shown = showSlide(slide, left, length)
      left -= shown.used
      view[index] = shown.slide
      states[index] = shown.state
      if (shown.state === 'typing' && cursor === null) {
        cursor = index
      }
    }
  }
  return { states, target, slides: view, cursor: cursor ?? idleCursor(states) }
}

// Печатать нечего: курсор «думает» над первым недописанным слайдом. Пока не готов ни один
// слайд — над титульным (первым), хотя печатается он последним: иначе в начале выделен второй.
function idleCursor(states: LiveState[]): number | null {
  const waiting = (st: LiveState) => st === 'pending' || st === 'hidden'
  const next = states.findIndex((state, index) => waiting(state) && index > 0)
  if (next !== -1 && states.includes('done')) {
    return next
  }
  const first = states.findIndex(state => waiting(state))
  if (first === -1) {
    return null
  }
  return first
}
