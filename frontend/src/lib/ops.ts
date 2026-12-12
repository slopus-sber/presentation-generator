// Copyright (c) 2026 SLOPUS Team
import type { Deck, Item, Op, Segment, Slide, SlideKind } from '../api/types'
import { AXIS_KINDS, EXPORT_MIN, KIND_ITEMS, MIXED_KINDS, NUMBER_KINDS } from './slide-kinds'

export { KIND_ITEMS, KIND_LABEL, MIXED_KINDS } from './slide-kinds'

// Зеркало pg_core.ops: применение операции и построение обратной для отмены.
// Операции, которые сервер отклонил бы (нет слайда, повтор id), здесь ничего не меняют:
// так повторное применение неподтверждённой правки после переподключения не создаёт дублей.

export const MAX_TITLE = 200

// Длина id слайдов и пунктов, как в pg_core.models.
const ID_LENGTH = 12

export const newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, ID_LENGTH)

// Сюда попадает только значение неизвестного варианта: TypeScript не даст забыть новый case.
export function unreachable(op: never): never {
  throw new Error(`Неизвестный вариант: ${JSON.stringify(op)}`)
}

const indexOf = (slides: Slide[], id: string) => slides.findIndex(s => s.id === id)
const clampIndex = (index: number, length: number) => Math.max(0, Math.min(index, length))

function updateSlide(deck: Deck, slide: Slide): Deck {
  const index = indexOf(deck.slides, slide.id)
  if (index < 0) {
    return { ...deck, slides: [...deck.slides] }
  }
  return { ...deck, slides: deck.slides.with(index, slide) }
}

function insertSlide(deck: Deck, slide: Slide, index: number): Deck {
  // уже вставлен (повтор после переподключения)
  if (indexOf(deck.slides, slide.id) >= 0) {
    return deck
  }
  return { ...deck, slides: deck.slides.toSpliced(clampIndex(index, deck.slides.length), 0, slide) }
}

function deleteSlide(deck: Deck, id: string): Deck {
  const index = indexOf(deck.slides, id)
  // Последний слайд не удаляется: в презентации всегда есть хотя бы один.
  if (index < 0 || deck.slides.length <= 1) {
    return { ...deck, slides: [...deck.slides] }
  }
  return { ...deck, slides: deck.slides.toSpliced(index, 1) }
}

function moveSlide(deck: Deck, id: string, index: number): Deck {
  const from = indexOf(deck.slides, id)
  const s = deck.slides[from]
  if (from < 0 || !s) {
    return deck
  }
  const rest = deck.slides.toSpliced(from, 1)
  return { ...deck, slides: rest.toSpliced(clampIndex(index, rest.length), 0, s) }
}

function replaceSlides(deck: Deck, op: Extract<Op, { type: 'replace_slides' }>): Deck {
  // Пустой список — ошибка ассистента: документ не трогаем.
  if (op.slides.length === 0) {
    return deck
  }
  return { ...deck, slides: op.slides, facts: { ...deck.facts, ...op.facts } }
}

export function applyOp(deck: Deck, op: Op): Deck {
  switch (op.type) {
    case 'update_slide': {
      return updateSlide(deck, op.slide)
    }
    case 'insert_slide': {
      return insertSlide(deck, op.slide, op.index)
    }
    case 'delete_slide': {
      return deleteSlide(deck, op.id)
    }
    case 'move_slide': {
      return moveSlide(deck, op.id, op.index)
    }
    case 'set_title': {
      return { ...deck, title: op.title.trim().slice(0, MAX_TITLE) || deck.title }
    }
    case 'replace_slides': {
      return replaceSlides(deck, op)
    }
    default: {
      return unreachable(op)
    }
  }
}

export function inverseOp(deck: Deck, op: Op): Op {
  switch (op.type) {
    case 'update_slide': {
      return { type: 'update_slide', slide: deck.slides.find(s => s.id === op.slide.id) ?? op.slide }
    }
    case 'insert_slide': {
      return { type: 'delete_slide', id: op.slide.id }
    }
    case 'delete_slide': {
      const index = deck.slides.findIndex(s => s.id === op.id)
      const slide = deck.slides[index]
      // удаление отсутствующего или единственного слайда ничего не меняет — обратная операция та же
      if (!slide || deck.slides.length <= 1) {
        return op
      }
      return { index, slide, type: 'insert_slide' }
    }
    case 'move_slide': {
      return { type: 'move_slide', id: op.id, index: deck.slides.findIndex(s => s.id === op.id) }
    }
    case 'set_title': {
      return { type: 'set_title', title: deck.title }
    }
    case 'replace_slides': {
      return { type: 'replace_slides', slides: deck.slides, facts: deck.facts }
    }
    default: {
      return unreachable(op)
    }
  }
}

// --- Текст слайдов ---

export const plain = (segs: Segment[]) => segs.map(s => s.text).join('')
export function text(t: string): Segment[] {
  if (!t) {
    return []
  }
  return [{ text: t }]
}

/** Новый пустой пункт: поля показывают подсказки, заглушек вроде «0» нет. */
export function blankItem(): Item {
  return { id: newId(), text: [], value: [] }
}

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
  return Number.isFinite(n) ? n : null
}

/**
 * Пояснение на слайде «цифры и пояснения» или «диаграмма с выводами»: пункт без цифры с подписью.
 * Новое пустое пояснение отличается от пустой цифры тем, что у него есть пустой фрагмент текста.
 */
export const isNote = (it: Item) => !plain(it.value).trim() && it.text.length > 0

/** Новый пустой пункт-пояснение (см. isNote). */
export const blankNote = (): Item => ({ ...blankItem(), text: [{ text: '' }] })

/** Номера пунктов-цифр и пунктов-пояснений в порядке слайда. */
export function splitMixed(items: Item[]) {
  const numbers: number[] = []
  const notes: number[] = []
  for (const [index, it] of items.entries()) {
    if (isNote(it)) {
      notes.push(index)
    } else {
      numbers.push(index)
    }
  }
  return { numbers, notes }
}

/** Есть ли в пункте хоть какой-то текст, включая ячейки таблицы. */
const filled = (it: Item) => [it.value, it.text, ...(it.cells ?? [])].some(p => plain(p).trim())

const AS_LIST = 'В скачанной презентации этот слайд станет обычным списком: '

/** Пункты, которые попадут в рисунок (render_pptx._drawn_items). */
function drawnItems(slide: Slide): Item[] {
  const items = slide.items.filter(it => filled(it))
  if (MIXED_KINDS.has(slide.kind)) {
    return items.filter(it => plain(it.value).trim())
  }
  if (slide.kind === 'quote') {
    return items.filter(it => plain(it.text).trim())
  }
  return items
}

/** Почему значения нельзя нарисовать; null — можно. */
function valuesProblem(kind: SlideKind, items: Item[]): string | null {
  const bad = items.find(it => parseNumber(plain(it.value).trim()) === null)
  if (NUMBER_KINDS.has(kind) && bad) {
    return `${AS_LIST}значение «${plain(bad.value).trim() || 'пусто'}» — не число. Начните значение с цифры.`
  }
  const mixedUnits = new Set(items.map(it => unitKey(plain(it.value)))).size > 1
  if (mixedUnits && AXIS_KINDS.has(kind)) {
    return `${AS_LIST}у столбцов разные единицы измерения. Приведите значения к одной единице.`
  }
  if (kind !== 'pie') {
    return null
  }
  if (mixedUnits) {
    return `${AS_LIST}у частей разные единицы измерения. Приведите значения к одной единице.`
  }
  if (items.some(it => (parseNumber(plain(it.value).trim()) ?? 0) <= 0)) {
    return `${AS_LIST}у каждой части круга должно быть положительное значение.`
  }
  return null
}

/** Чего не хватает таблице (шапки) или главной цифре (значения); null — всё есть. */
function layoutProblem(kind: SlideKind, items: Item[]): string | null {
  const [first] = items
  if (kind === 'table' && !(first?.cells ?? []).some(c => plain(c).trim())) {
    return `${AS_LIST}впишите названия столбцов в шапку таблицы.`
  }
  if (kind === 'focus' && !plain(first?.value ?? []).trim()) {
    return `${AS_LIST}впишите главную цифру.`
  }
  return null
}

/** Почему слайд в PPTX выйдет обычным списком (как решает render_pptx._visual_ok); null — выйдет как в редакторе. */
export function exportFallback(slide: Slide): string | null {
  const min = EXPORT_MIN[slide.kind]
  if (min === undefined) {
    return null
  }
  const items = drawnItems(slide)
  if (items.length < min) {
    return `${AS_LIST}заполните больше пунктов.`
  }
  return layoutProblem(slide.kind, items) ?? valuesProblem(slide.kind, items)
}

/** Единица после числа для сравнения, как pg_core.numbers.unit_key: «98,7 %» → «%», «1,4 млрд» → «млрд». */
export function unitKey(raw: string): string {
  const m = /^[-−]?(?:\d{1,3}(?:[\u0020\u00A0\u202F]\d{3})+|\d+)(?:[.,]\d+)?/u.exec(raw.trim())
  const tail = (m ? raw.trim().slice(m[0].length) : '').trim().toLowerCase()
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

/** Столбцы диаграммы лежат горизонтально, если их много или подписи длинные (как в экспорте). */
// Когда столбцы диаграммы ложатся горизонтально (как render_pptx._bar_chart).
const HORIZONTAL = { bars: 5, label: 16, value: 9 }

export function chartHorizontal(items: Item[]) {
  return items.length > HORIZONTAL.bars || items.some(it => plain(it.text).trim().length > HORIZONTAL.label || plain(it.value).trim().length > HORIZONTAL.value)
}

/** Сколько пустых пунктов у нового слайда: минимум вида, но не меньше двух (у цитаты — один). */
function blankCount(kind: SlideKind): number {
  const spec = KIND_ITEMS[kind]
  if (!spec) {
    return 0
  }
  if (kind === 'quote') {
    return Math.max(spec.min, 1)
  }
  return Math.max(spec.min, 2)
}

export function blankSlide(kind: SlideKind): Slide {
  // Пустые поля показывают подсказки и не попадают в файл: заглушек вроде «0» на слайде нет
  const items = Array.from({ length: blankCount(kind) }, () => blankItem())
  let shaped = items
  if (kind === 'table') {
    // У таблицы сразу два столбца после первого: шапка и строки с пустыми ячейками
    shaped = items.map(it => ({ ...it, cells: [[], []] }))
  }
  if (MIXED_KINDS.has(kind)) {
    // последний пункт — пояснение, остальные — цифры
    shaped = [...items.slice(0, -1), blankNote()]
  }
  return { kind, id: newId(), title: [], subtitle: [], items: shaped, notes: '' }
}
