// Copyright (c) 2026 SLOPUS Team
import type { Deck, Item, Op, Segment, Slide, SlideKind } from '../api/types'

// Зеркало pg_core.ops: применение операции и построение обратной для отмены.
// Операции, которые сервер отклонил бы (нет слайда, повтор id), здесь ничего не меняют:
// так повторное применение неподтверждённой правки после переподключения не создаёт дублей.

export const MAX_TITLE = 200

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
      // уже вставлен (повтор после переподключения)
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
  chart: 'Диаграмма',
  pie: 'Круговая диаграмма',
  progress: 'Доли в процентах',
  compare: 'Было → стало',
  timeline: 'Шкала времени',
  process: 'Схема этапов',
  cards: 'Смысловые блоки',
  focus: 'Главная цифра',
  columns: 'Текст в колонках',
  table: 'Таблица',
  line: 'График',
  checklist: 'Пункты с галочками',
  chevrons: 'Пункты со стрелками',
  blocks: 'Цифры и пояснения',
  insights: 'Диаграмма с выводами',
  quote: 'Цитата',
}

/**
 * Пункты слайда: сколько их может быть и как называть новый. Зеркало composer.SPECS;
 * у списка не больше 5 пунктов — по брендбуку (composer._BULLETS_MAX).
 */
export const KIND_ITEMS: Partial<Record<SlideKind, { min: number; max: number; add: string }>> = {
  bullets: { min: 1, max: 5, add: 'Добавить пункт' },
  kpi: { min: 2, max: 4, add: 'Добавить цифру' },
  chart: { min: 2, max: 8, add: 'Добавить столбец' },
  pie: { min: 2, max: 6, add: 'Добавить часть' },
  progress: { min: 2, max: 5, add: 'Добавить долю' },
  compare: { min: 2, max: 2, add: 'Добавить значение' },
  timeline: { min: 3, max: 5, add: 'Добавить событие' },
  process: { min: 3, max: 4, add: 'Добавить этап' },
  cards: { min: 3, max: 6, add: 'Добавить блок' },
  focus: { min: 2, max: 5, add: 'Добавить пояснение' },
  columns: { min: 2, max: 3, add: 'Добавить колонку' },
  // первый пункт таблицы — шапка, строк данных 2–7
  table: { min: 3, max: 8, add: 'Добавить строку' },
  line: { min: 3, max: 12, add: 'Добавить точку' },
  checklist: { min: 2, max: 5, add: 'Добавить пункт' },
  chevrons: { min: 2, max: 4, add: 'Добавить пункт' },
  blocks: { min: 2, max: 7, add: 'Добавить блок' },
  insights: { min: 3, max: 9, add: 'Добавить пункт' },
  quote: { min: 1, max: 1, add: 'Добавить цитату' },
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

// Сколько заполненных пунктов нужно, чтобы экспорт нарисовал вид, а не список (render_pptx.MIN_ITEMS).
const EXPORT_MIN: Partial<Record<SlideKind, number>> = { chart: 2, pie: 2, progress: 1, compare: 2, timeline: 2, process: 2, cards: 1, focus: 1, kpi: 1, columns: 1, table: 2, line: 2, checklist: 1, chevrons: 1, blocks: 1, insights: 2, quote: 1 }

/** Виды, где пункты с цифрой рисуются, а пункты без цифры — пояснения рядом (render_pptx.MIXED). */
export const MIXED_KINDS: ReadonlySet<SlideKind> = new Set(['blocks', 'insights'])

/**
 * Пояснение на слайде «цифры и пояснения» или «диаграмма с выводами»: пункт без цифры с подписью.
 * Новое пустое пояснение отличается от пустой цифры тем, что у него есть пустой фрагмент текста.
 */
export const isNote = (i: Item) => !plain(i.value).trim() && i.text.length > 0

/** Новый пустой пункт-пояснение (см. isNote). */
export const blankNote = (): Item => ({ ...blankItem(), text: [{ text: '' }] })

/** Номера пунктов-цифр и пунктов-пояснений в порядке слайда. */
export function splitMixed(items: Item[]) {
  const numbers: number[] = []
  const notes: number[] = []
  items.forEach((it, i) => {
    ;(isNote(it) ? notes : numbers).push(i)
  })
  return { numbers, notes }
}

/** Есть ли в пункте хоть какой-то текст, включая ячейки таблицы. */
const filled = (i: Item) => [i.value, i.text, ...(i.cells ?? [])].some((p) => plain(p).trim())

/** Почему слайд в PPTX выйдет обычным списком (как решает render_pptx._visual_ok); null — выйдет как в редакторе. */
export function exportFallback(slide: Slide): string | null {
  const min = EXPORT_MIN[slide.kind]
  if (min === undefined) {
    return null
  }
  let items = slide.items.filter(filled)
  if (MIXED_KINDS.has(slide.kind)) {
    items = items.filter((i) => plain(i.value).trim())
  }
  if (slide.kind === 'quote') {
    items = items.filter((i) => plain(i.text).trim())
  }
  if (items.length < min) {
    return 'В скачанной презентации этот слайд станет обычным списком: заполните больше пунктов.'
  }
  if (slide.kind === 'table') {
    return (items[0]?.cells ?? []).some((c) => plain(c).trim()) ? null : 'В скачанной презентации этот слайд станет обычным списком: впишите названия столбцов в шапку таблицы.'
  }
  if (slide.kind === 'chart' || slide.kind === 'pie' || slide.kind === 'progress' || slide.kind === 'line' || slide.kind === 'insights') {
    const bad = items.find((i) => parseNumber(plain(i.value).trim()) === null)
    if (bad) {
      return `В скачанной презентации этот слайд станет обычным списком: значение «${plain(bad.value).trim() || 'пусто'}» — не число. Начните значение с цифры.`
    }
  }
  if ((slide.kind === 'chart' || slide.kind === 'line' || slide.kind === 'insights') && new Set(items.map((i) => unitKey(plain(i.value)))).size > 1) {
    return 'В скачанной презентации этот слайд станет обычным списком: у столбцов разные единицы измерения. Приведите значения к одной единице.'
  }
  if (slide.kind === 'pie' && new Set(items.map((i) => unitKey(plain(i.value)))).size > 1) {
    return 'В скачанной презентации этот слайд станет обычным списком: у частей разные единицы измерения. Приведите значения к одной единице.'
  }
  if (slide.kind === 'pie' && items.some((i) => (parseNumber(plain(i.value).trim()) ?? 0) <= 0)) {
    return 'В скачанной презентации этот слайд станет обычным списком: у каждой части круга должно быть положительное значение.'
  }
  if (slide.kind === 'focus' && !plain(items[0]?.value ?? []).trim()) {
    return 'В скачанной презентации этот слайд станет обычным списком: впишите главную цифру.'
  }
  return null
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
export function chartHorizontal(items: Item[]) {
  return items.length > 5 || items.some((i) => plain(i.text).trim().length > 16 || plain(i.value).trim().length > 9)
}

export function blankSlide(kind: SlideKind): Slide {
  // Пустые поля показывают подсказки и не попадают в файл: заглушек вроде «0» на слайде нет
  const spec = KIND_ITEMS[kind]
  const count = spec ? Math.max(spec.min, kind === 'quote' ? 1 : 2) : 0
  const items = Array.from({ length: count }, () => blankItem())
  // У таблицы сразу два столбца после первого: шапка и строки с пустыми ячейками
  let shaped = kind === 'table' ? items.map((it) => ({ ...it, cells: [[], []] })) : items
  if (MIXED_KINDS.has(kind)) {
    // последний пункт — пояснение, остальные — цифры
    shaped = [...items.slice(0, -1), blankNote()]
  }
  return { id: newId(), kind, title: [], subtitle: [], items: shaped, notes: '' }
}
