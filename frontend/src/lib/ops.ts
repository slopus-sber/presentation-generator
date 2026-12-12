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
const EXPORT_MIN: Partial<Record<SlideKind, number>> = { chart: 2, pie: 2, progress: 1, compare: 2, timeline: 2, process: 2, cards: 1, focus: 1, kpi: 1, columns: 1 }

/** Почему слайд в PPTX выйдет обычным списком (как решает render_pptx._visual_ok); null — выйдет как в редакторе. */
export function exportFallback(slide: Slide): string | null {
  const min = EXPORT_MIN[slide.kind]
  if (min === undefined) {
    return null
  }
  const items = slide.items.filter((i) => plain(i.value).trim() || plain(i.text).trim())
  if (items.length < min) {
    return 'В скачанной презентации этот слайд станет обычным списком: заполните больше пунктов.'
  }
  if (slide.kind === 'chart' || slide.kind === 'pie' || slide.kind === 'progress') {
    const bad = items.find((i) => parseNumber(plain(i.value).trim()) === null)
    if (bad) {
      return `В скачанной презентации этот слайд станет обычным списком: значение «${plain(bad.value).trim() || 'пусто'}» — не число. Начните значение с цифры.`
    }
  }
  if (slide.kind === 'chart' && new Set(items.map((i) => unitKey(plain(i.value)))).size > 1) {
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
  const count = spec ? Math.max(spec.min, 2) : 0
  return { id: newId(), kind, title: [], subtitle: [], items: Array.from({ length: count }, () => blankItem()), notes: '' }
}

/** Пункт как одна строка: «значение — текст». */
const merged = (i: Item): Item => ({
  ...i,
  text: plain(i.value).trim() ? (i.text.length > 0 ? [...i.value, { text: ' — ' }, ...i.text] : i.value) : i.text,
  value: [],
})

/** Смена типа слайда с переносом содержимого. */
export function convertSlide(s: Slide, kind: SlideKind): Slide {
  if (s.kind === kind) {
    return s
  }
  const spec = KIND_ITEMS[kind]
  // Виды без пунктов (крупная фраза, раздел, титул, финал) пункты не показывают, но хранят:
  // обратная смена вида вернёт их, а не пустой слайд.
  let items: Item[] = s.items
  if (kind === 'bullets') {
    items = s.items
      .map(merged)
      .filter((i) => plain(i.text).trim())
      .slice(0, KIND_ITEMS.bullets?.max)
    if (items.length === 0) {
      items = blankSlide('bullets').items
    }
  } else if (spec) {
    // Цифру не выдумываем: пустое значение показывает подсказку и не попадает в файл
    items = s.items.slice(0, spec.max).map((i, k) => (kind === 'focus' && k > 0 ? merged(i) : i))
    while (items.length < spec.min) {
      items.push(blankItem())
    }
  }
  const subtitle = kind === 'section' || kind === 'title' || kind === 'closing' ? s.subtitle : []
  return { ...s, kind, items, subtitle }
}
