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
      if (idx(op.slide.id) >= 0) return deck // уже вставлен (повтор после переподключения)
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
      return { ...deck, title: op.title.trim().slice(0, 200) || deck.title }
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

export const KIND_LABEL: Record<SlideKind, string> = {
  title: 'Титульный',
  section: 'Раздел',
  bullets: 'Пункты',
  kpi: 'Ключевые цифры',
  statement: 'Крупная фраза',
  closing: 'Финальный',
  chart: 'Диаграмма',
  progress: 'Доли в процентах',
  compare: 'Было → стало',
  timeline: 'Шкала времени',
  process: 'Схема этапов',
  cards: 'Смысловые блоки',
  focus: 'Главная цифра',
}

/** Пункты слайда: сколько их может быть и как называть новый. Зеркало composer.SPECS. */
export const KIND_ITEMS: Partial<Record<SlideKind, { min: number; max: number; add: string; value?: string }>> = {
  bullets: { min: 1, max: 6, add: 'Добавить пункт' },
  kpi: { min: 2, max: 4, add: 'Добавить цифру', value: '0' },
  chart: { min: 2, max: 8, add: 'Добавить столбец', value: '0' },
  progress: { min: 2, max: 5, add: 'Добавить долю', value: '0 %' },
  compare: { min: 2, max: 2, add: 'Добавить значение', value: '0' },
  timeline: { min: 3, max: 5, add: 'Добавить событие', value: 'Дата' },
  process: { min: 3, max: 4, add: 'Добавить этап', value: 'Этап' },
  cards: { min: 3, max: 6, add: 'Добавить блок', value: 'Заголовок' },
  focus: { min: 2, max: 5, add: 'Добавить пояснение' },
}

/** Новый пункт для слайда этого вида. */
export function blankItem(kind: SlideKind): Item {
  return { id: newId(), text: [], value: text(KIND_ITEMS[kind]?.value ?? '') }
}

/** Число из текста так же, как его читает генератор (pg_core.numbers.parse_value): «1 742,5 %» → 1742.5. */
export function parseNumber(raw: string): number | null {
  if (/^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(raw.trim())) return null
  const m = raw.match(/^\s*[-−]?(?:\d{1,3}(?:[\u0020\u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?/)
  if (!m) return null
  const n = Number(m[0].trim().replace(/[\u0020\u00a0\u202f]/g, '').replace(',', '.').replace('−', '-'))
  return Number.isFinite(n) ? n : null
}

// Сколько заполненных пунктов нужно, чтобы экспорт нарисовал вид, а не список (render_pptx.MIN_ITEMS).
const EXPORT_MIN: Partial<Record<SlideKind, number>> = { chart: 2, progress: 1, compare: 2, timeline: 2, process: 2, cards: 1, focus: 1, kpi: 1 }

/** Почему слайд в PPTX выйдет обычным списком (как решает render_pptx._visual_ok); null — выйдет как в редакторе. */
export function exportFallback(slide: Slide): string | null {
  const min = EXPORT_MIN[slide.kind]
  if (min === undefined) return null
  const items = slide.items.filter((i) => plain(i.value).trim() || plain(i.text).trim())
  if (items.length < min) return 'В PPTX этот слайд выйдет списком: заполните больше пунктов.'
  if (slide.kind === 'chart' || slide.kind === 'progress') {
    const bad = items.find((i) => parseNumber(plain(i.value).trim()) === null)
    if (bad) return `В PPTX этот слайд выйдет списком: значение «${plain(bad.value).trim() || 'пусто'}» — не число. Начните значение с цифры.`
  }
  if (slide.kind === 'chart' && new Set(items.map((i) => unitKey(plain(i.value)))).size > 1)
    return 'В PPTX этот слайд выйдет списком: у столбцов разные единицы измерения. Приведите значения к одной единице.'
  if (slide.kind === 'focus' && !plain(items[0].value).trim()) return 'В PPTX этот слайд выйдет списком: впишите главную цифру.'
  return null
}

/** Единица после числа для сравнения, как pg_core.numbers.unit_key: «98,7 %» → «%», «1,4 млрд» → «млрд». */
export function unitKey(raw: string): string {
  const m = raw.trim().match(/^[-−]?(?:\d{1,3}(?:[\u0020\u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?/)
  const unit = (m ? raw.trim().slice(m[0].length) : '').trim().toLowerCase().replace(/\.+$/, '')
  const same: [string, string][] = [['процент', '%'], ['тыс', 'тыс'], ['миллиард', 'млрд'], ['миллион', 'млн']]
  return same.find(([p]) => unit.startsWith(p))?.[1] ?? unit
}

/** Столбцы диаграммы лежат горизонтально, если их много или подписи длинные (как в экспорте). */
export function chartHorizontal(items: Item[]) {
  return items.length > 5 || items.some((i) => plain(i.text).trim().length > 16)
}

export function blankSlide(kind: SlideKind): Slide {
  const item = (t: string, v = ''): Item => ({ id: newId(), text: text(t), value: text(v) })
  const base = { id: newId(), kind, subtitle: [] as Segment[], items: [] as Item[], notes: '' }
  switch (kind) {
    case 'bullets':
      return { ...base, title: text('Новый слайд'), items: [item('Первый пункт'), item('Второй пункт')] }
    case 'kpi':
      return { ...base, title: text('Ключевые цифры'), items: [item('подпись к цифре', '0'), item('подпись к цифре', '0')] }
    case 'chart':
      return { ...base, title: text('Диаграмма'), items: [item('Первый', '30'), item('Второй', '50'), item('Третий', '40')] }
    case 'progress':
      return { ...base, title: text('Доли'), items: [item('что измерено', '75 %'), item('что измерено', '40 %')] }
    case 'compare':
      return { ...base, title: text('Как изменился показатель'), items: [item('в прошлом году', '0'), item('в этом году', '0')] }
    case 'timeline':
      return { ...base, title: text('Ключевые даты'), items: [item('событие', 'Январь'), item('событие', 'Май'), item('событие', 'Сентябрь')] }
    case 'process':
      return { ...base, title: text('Как это устроено'), items: [item('описание шага', 'Шаг'), item('описание шага', 'Шаг'), item('описание шага', 'Шаг')] }
    case 'cards':
      return { ...base, title: text('Направления работы'), items: [item('описание', 'Блок'), item('описание', 'Блок'), item('описание', 'Блок')] }
    case 'focus':
      return { ...base, title: text('Главная цифра'), items: [item('подпись к цифре', '0'), item('Пояснение'), item('Пояснение')] }
    case 'section':
      return { ...base, title: text('Новый раздел'), subtitle: text('Подзаголовок') }
    case 'statement':
      return { ...base, title: text('Главная мысль слайда') }
    default:
      return { ...base, title: text('Заголовок') }
  }
}

/** Пункт как одна строка: «значение — текст». */
const merged = (i: Item): Item => ({
  ...i,
  text: i.value.length && plain(i.value).trim() ? (i.text.length ? [...i.value, { text: ' — ' }, ...i.text] : i.value) : i.text,
  value: [],
})

/** Смена типа слайда с переносом содержимого. */
export function convertSlide(s: Slide, kind: SlideKind): Slide {
  if (s.kind === kind) return s
  const spec = KIND_ITEMS[kind]
  // Виды без пунктов (крупная фраза, раздел, титул, финал) пункты не показывают, но хранят:
  // обратная смена вида вернёт их, а не пустой слайд.
  let items: Item[] = s.items
  if (kind === 'bullets') {
    items = s.items.map(merged).filter((i) => plain(i.text).trim()).slice(0, KIND_ITEMS.bullets!.max)
    if (!items.length) items = blankSlide('bullets').items
  } else if (spec) {
    const fromText = !s.items.some((i) => plain(i.value).trim()) // из обычного списка значения ещё не выделены
    items = s.items.slice(0, spec.max).map((i, k) => {
      if (kind === 'focus' && k > 0) return merged(i)
      if (fromText && spec.value !== undefined) return { ...i, value: text(kind === 'process' || kind === 'cards' ? '' : spec.value) }
      if (fromText && kind === 'focus') return { ...i, value: text('0') }
      if (kind === 'focus' && !plain(i.value).trim()) return { ...i, value: text('0') }
      return i
    })
    const blank = blankSlide(kind).items
    while (items.length < spec.min) items.push(blank[items.length] ?? blankItem(kind))
  }
  const subtitle = kind === 'section' || kind === 'title' || kind === 'closing' ? s.subtitle : []
  return { ...s, kind, items, subtitle }
}
