// Copyright (c) 2026 SLOPUS Team
import type { Item, Segment, Slide } from '../api/types'
import { plain } from './ops'
import { AXIS, BLOCKS, BULLETS, CARDS, CHART, COLUMNS, COMPARE, FOCUS, KPI, MARKED, PROGRESS, QUOTE, STEPS, TABLE, TIMELINE, TITLE } from './slide-geometry'

// Холст 960 × 540: 1 px до масштабирования соответствует 1 pt в render_pptx.py.
// Рамка содержимого макета 5. Все размеры ниже в пунктах, без округления до пикселей.
// Числа в таблицах по видам слайдов повторяют render_pptx.py: сантиметры — через cm().
const WIDTH = 828
const HEIGHT = 342.625
const LINE = 1.2
const MIN_PT = 18
const PT_PER_INCH = 72
const CM_PER_INCH = 2.54
// Средняя ширина буквы и ширина буквы в самом длинном слове — в долях кегля.
const CHAR_WIDTH = 0.64
const WIDE_CHAR = 0.68
const cm = (value: number) => value * PT_PER_INCH / CM_PER_INCH
// Длина в символах (кодовых точках), как len() в render_pptx.py.
const lengthOf = (text: string) => (text.match(/[\s\S]/gu) ?? []).length

/** Значение по условию: для одного случая или для другого. */
function either<T>(condition: boolean, yes: T, no: T): T {
  if (condition) {
    return yes
  }
  return no
}

/** Как в _text: короткие предлоги и союзы остаются со следующим словом. */
export function slideText(segments: Segment[]) {
  return plain(segments).trim().replaceAll(/(?<![\p{L}\p{N}_-])([\p{L}\p{N}_«(]{1,2}) (?=\S)/gu, '$1 ')
}

function lines(text: string, width: number, size: number) {
  const capacity = Math.max(1, width / (size * CHAR_WIDTH))
  let count = 0
  for (const paragraph of text.split('\n')) {
    count++
    let used = 0
    for (const word of paragraph.split(/\s+/u).filter(Boolean)) {
      const chars = lengthOf(word)
      if (used > 0 && used + 1 + chars > capacity) {
        count++
        used = 0
      }
      if (chars > capacity) {
        const extra = Math.ceil(chars / capacity) - 1
        count += extra
        used = chars - extra * capacity
      } else {
        // Пробел перед словом, если слово не первое в строке.
        used += Number(used > 0) + chars
      }
    }
  }
  return count
}

interface FitSize {
  start: number
  min?: number
  line?: number
}

/** Как fit_size и common_size: в группе выбираем кегль по самому тесному полю. */
function fit(texts: string[], width: number, height: number, { start, min = MIN_PT, line = LINE }: FitSize) {
  let size = start
  for (const text of texts.filter(Boolean)) {
    const longest = Math.max(0, ...text.split(/[ \t\n]+/u).map(word => lengthOf(word)))
    while (size > min && (longest * size * WIDE_CHAR > width || lines(text, width, size) * size * line > height)) {
      size--
    }
  }
  return size
}

function tallest(texts: string[], width: number, size: number) {
  return Math.max(0, ...texts.filter(Boolean).map(text => lines(text, width, size) * size * LINE))
}

function sum(values: number[]) {
  let total = 0
  for (const value of values) {
    total += value
  }
  return total
}

function bullets(texts: string[]) {
  const items = texts.filter(Boolean)
  let size = either(items.length <= BULLETS.few, BULLETS.startFew, BULLETS.startMany)
  while (size > MIN_PT) {
    let rows = 0
    for (const text of items) {
      rows += lines(text, WIDTH - cm(BULLETS.indent), size)
    }
    if ((rows * LINE + items.length * BULLETS.gap) * size <= HEIGHT - cm(BULLETS.bottom)) {
      break
    }
    size--
  }
  return { body: size }
}

function columns(heads: string[], texts: string[]) {
  const n = Math.min(COLUMNS.max, heads.length)
  const width = (WIDTH - cm(COLUMNS.gap) * (n - 1)) / n
  const few = n < COLUMNS.max
  const head = fit(heads, width, cm(COLUMNS.headHeight), { start: either(few, COLUMNS.headFew, COLUMNS.headMany) })
  const headHeight = tallest(heads, width, head)
  let bodyOffset = cm(COLUMNS.bodyTop)
  if (headHeight > 0) {
    bodyOffset += headHeight + cm(COLUMNS.headGap)
  }
  const body = fit(texts, width, HEIGHT - bodyOffset, { start: either(few, COLUMNS.bodyFew, COLUMNS.bodyMany) })
  const top = Math.max(0, (HEIGHT - bodyOffset - tallest(texts, width, body) - cm(COLUMNS.bottom)) / 2)
  return { head, body, top, 'body-offset': bodyOffset }
}

function kpi(heads: string[], texts: string[]) {
  const n = heads.length
  const width = (WIDTH - cm(KPI.gap) * (n - 1)) / n - cm(KPI.inset)
  const few = n <= KPI.few
  const long = heads.some(value => lengthOf(value) > KPI.longChars)
  const start = either(long, either(few, KPI.longFew, KPI.longMany), either(few, KPI.shortFew, KPI.shortMany))
  const head = fit(heads, width, cm(KPI.valueHeight), { start, min: KPI.valueMin })
  const body = MIN_PT
  const need = cm(KPI.pad) + head * LINE + KPI.labelGap + tallest(texts, width, body)
  const cardHeight = Math.max(cm(KPI.minCard), Math.min(HEIGHT - cm(KPI.bottom), need))
  return { head, body, 'card-height': cardHeight, top: cm(KPI.bottom) + Math.max(0, (HEIGHT - cardHeight) / 2 - cm(KPI.lift)) }
}

function cards(heads: string[], texts: string[]) {
  const n = heads.length
  let cols = Math.min(n, CARDS.perRow)
  if (n === CARDS.square) {
    // Четыре карточки — квадратом два на два.
    cols = 2
  }
  const rows = Math.ceil(n / cols)
  const spacing = either(rows === 1, CARDS.oneRow, CARDS.manyRows)
  const pad = cm(spacing.pad)
  const gap = cm(spacing.gap)
  const badgeGap = cm(spacing.badgeGap)
  const width = (WIDTH - gap * (cols - 1)) / cols - 2 * pad
  const height = Math.min((HEIGHT - gap * (rows - 1)) / rows, cm(CARDS.maxHeight)) - 2 * pad
  const head = fit(heads, width - cm(CARDS.badge) - badgeGap, cm(CARDS.headHeight), { start: CARDS.headStart })
  const body = fit(texts, width, height - cm(CARDS.badge) - badgeGap, { start: either(heads.some(Boolean), CARDS.bodyWithHead, CARDS.bodyAlone) })
  return { head, body, pad, gap, 'badge-gap': badgeGap }
}

function steps(heads: string[]) {
  const width = (WIDTH - cm(heads.length - 1)) / heads.length - cm(STEPS.inset)
  const head = fit(heads, width, cm(STEPS.headHeight), { start: STEPS.headStart })
  const headHeight = tallest(heads, width, head)
  return { head, 'head-height': headHeight, body: MIN_PT }
}

/** Доля первого столбца таблицы: по самому длинному тексту столбцов, в пределах 22–40 %. */
function firstShare(longest: number[]): number {
  if (longest.length === 1) {
    return 1
  }
  return Math.max(TABLE.minShare, Math.min(TABLE.maxShare, (longest[0] ?? 0) / Math.max(1, sum(longest))))
}

/** Кегль таблицы, как в render_pptx._table: с 22 pt, пока строки не поместятся по высоте. */
function table(slide: Slide) {
  const rows = slide.items.map(it => [slideText(it.value), ...(it.cells ?? []).map(c => slideText(c))])
  const cols = Math.max(1, ...rows.map(r => r.length))
  const longest = Array.from({ length: cols }, (_, c) => Math.max(0, ...rows.map(r => lengthOf(r[c] ?? ''))))
  const share = firstShare(longest)
  const widths = [WIDTH * share, ...Array.from({ length: cols - 1 }, () => (WIDTH * (1 - share)) / (cols - 1))].map(w => w - cm(TABLE.cellPad))
  const rowHeight = (cells: string[], pt: number) =>
    Math.max(cm(TABLE.minRow), Math.max(...cells.map((t, c) => lines(t || ' ', widths[c] ?? WIDTH, pt) * pt * LINE)) + cm(TABLE.rowPad))
  let size = TABLE.start
  while (size > MIN_PT && sum(rows.map(r => rowHeight(r, size))) > HEIGHT) {
    size--
  }
  const row = Math.max(cm(TABLE.minRow), Math.min(cm(TABLE.maxRow), HEIGHT / Math.max(1, rows.length)))
  return { body: size, 'first-col': share * WIDTH, row }
}

/** Как _block_sizes и _texts_block: блоки цифр делят высоту поровну, подпись — то, что осталось под цифрой. */
function blocks(heads: string[], texts: string[]) {
  const values = heads.filter(Boolean)
  const caps = texts.filter((_, index) => (heads[index] ?? '') !== '')
  const notes = texts.filter((text, index) => (heads[index] ?? '') === '' && text !== '')
  const n = Math.max(1, values.length)
  const gap = cm(BLOCKS.gap)
  const left = notes.length > 0 ? WIDTH * BLOCKS.valueShare : WIDTH
  const blockHeight = (HEIGHT - gap * (n - 1)) / n
  const inner = left - cm(BLOCKS.valuePad)
  const head = fit(values, inner, blockHeight * BLOCKS.heightShare, { start: BLOCKS.headStart, min: BLOCKS.headMin })
  const body = fit(caps, inner, blockHeight - cm(BLOCKS.valuePad) - head * LINE, { start: BLOCKS.body })
  // пояснения: «1. …» при нескольких, между пунктами полкегля, как _body_size
  const numbered = notes.length > 1 ? notes.map((text, k) => `${String(k + 1)}. ${text}`) : notes
  const width = WIDTH - left - gap - cm(BLOCKS.notesPad)
  let point = BLOCKS.point
  while (point > MIN_PT && (sum(numbered.map(text => lines(text, width, point))) * LINE + numbered.length * 0.5) * point > HEIGHT - cm(BLOCKS.notesPad)) {
    point--
  }
  return { head, body, point }
}

/** Кегли видов из слайдов-образцов шаблона (render_pptx._table, _marked_rows, _blocks, _quote). */
function templateSizes(slide: Slide, heads: string[], texts: string[]): Record<string, number> {
  const n = heads.length
  const kind = slide.kind
  if (kind === 'table') {
    return table(slide)
  }
  if (kind === 'checklist' || kind === 'chevrons') {
    const row = Math.min(cm(MARKED.maxRow), HEIGHT / n)
    const width = WIDTH - cm(MARKED.inset)
    return { head: fit(heads, width, row * MARKED.headShare, { start: MARKED.headStart }), body: fit(texts, width, row * MARKED.bodyShare, { start: MARKED.bodyStart }) }
  }
  if (kind === 'blocks') {
    return blocks(heads, texts)
  }
  if (kind === 'quote') {
    return {
      head: fit(texts.slice(0, 1).map(t => `«${t}»`), cm(QUOTE.width), cm(QUOTE.height), { start: QUOTE.start, min: QUOTE.min }),
      body: QUOTE.body,
      title: fit([slideText(slide.title)], cm(QUOTE.titleWidth), cm(QUOTE.titleHeight), { start: QUOTE.titleStart, min: QUOTE.titleMin, line: 1 }),
    }
  }
  // график и диаграмма с выводами: подписи значений и осей — 18–20 pt, как в _line и _bar_chart
  return { head: either(kind === 'insights', AXIS.insightsHead, MIN_PT), body: MIN_PT, point: AXIS.point }
}

type Sizes = Record<string, number>
type Sizer = (heads: string[], texts: string[], slide: Slide) => Sizes

const fromTemplate: Sizer = (heads, texts, slide) => templateSizes(slide, heads, texts)

// Кегли по виду слайда; у титульного, финального, раздела, фразы, круга и сравнения — из CSS.
const SIZERS: Partial<Record<Slide['kind'], Sizer>> = {
  kpi,
  cards,
  columns: (heads, texts) => columns(heads.slice(0, COLUMNS.max), texts.slice(0, COLUMNS.max)),
  bullets: (_heads, texts) => bullets(texts),
  process: heads => steps(heads),
  chart: heads => ({ head: either(heads.length > CHART.manyBars, MIN_PT, CHART.labelPt), body: MIN_PT }),
  progress: (heads, texts) => ({
    head: fit(heads, cm(PROGRESS.valueWidth), cm(PROGRESS.valueHeight), { start: PROGRESS.valueStart, min: PROGRESS.valueMin }),
    body: fit(texts, WIDTH - cm(PROGRESS.labelPad), Math.min(cm(PROGRESS.maxRow), HEIGHT / heads.length) - cm(PROGRESS.rowPad), { start: PROGRESS.labelStart }),
  }),
  timeline: (heads, texts) => ({
    head: fit(heads, WIDTH / heads.length - cm(TIMELINE.gap), HEIGHT * TIMELINE.headShare - cm(TIMELINE.headPad), { start: TIMELINE.headStart, min: TIMELINE.headMin }),
    body: fit(texts, WIDTH / heads.length - cm(TIMELINE.gap), HEIGHT * TIMELINE.bodyShare - cm(TIMELINE.bodyPad), { start: TIMELINE.bodyStart }),
  }),
  focus: (heads, texts) => ({
    head: fit(heads.slice(0, 1), cm(FOCUS.width), HEIGHT * FOCUS.valueShare - cm(FOCUS.pad), { start: FOCUS.valueStart, min: FOCUS.valueMin }),
    body: fit(texts.slice(0, 1), cm(FOCUS.width), HEIGHT * FOCUS.textShare - cm(FOCUS.pad), { start: FOCUS.textStart }),
    point: fit(
      texts.slice(FOCUS.pointsFrom, FOCUS.pointsTo),
      WIDTH - cm(FOCUS.pointsPad),
      HEIGHT / Math.max(1, Math.min(heads.length - 1, FOCUS.pointsMax)) - cm(FOCUS.pointPad),
      { start: FOCUS.pointStart },
    ),
  }),
  table: fromTemplate,
  line: fromTemplate,
  checklist: fromTemplate,
  chevrons: fromTemplate,
  blocks: fromTemplate,
  insights: fromTemplate,
  quote: fromTemplate,
}

function sizes(slide: Slide): Sizes {
  const heads = slide.items.map(it => slideText(it.value))
  const texts = slide.items.map(it => slideText(it.text))
  if (heads.length === 0) {
    return {}
  }
  return SIZERS[slide.kind]?.(heads, texts, slide) ?? {}
}

function variables(values: Record<string, number>): React.CSSProperties {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => ['--slide-' + key, String(value) + 'px']))
}

export function comparisonStyle(item: Item) {
  const width = (WIDTH - cm(COMPARE.gap)) / 2 - cm(COMPARE.inset)
  return variables({
    head: fit([slideText(item.value)], width, cm(COMPARE.valueHeight), { start: COMPARE.valueStart, min: COMPARE.valueMin }),
    body: fit([slideText(item.text)], width, cm(COMPARE.textHeight), { start: COMPARE.textStart }),
  })
}

export function slideStyle(slide: Slide) {
  const values = sizes(slide)
  if (!['title', 'closing', 'section', 'statement', 'quote'].includes(slide.kind)) {
    values['title'] = fit([slideText(slide.title)], TITLE.width - cm(TITLE.widthPad), TITLE.height - cm(TITLE.heightPad), { start: TITLE.start, min: TITLE.min, line: 1 })
  }
  return variables(values)
}
