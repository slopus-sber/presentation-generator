// Copyright (c) 2026 SLOPUS Team
import type { Item, Segment, Slide } from '../api/types'
import { plain } from './ops'

// Холст 960 × 540: 1 px до масштабирования соответствует 1 pt в render_pptx.py.
// Рамка содержимого макета 5. Все размеры ниже в пунктах, без округления до пикселей.
const WIDTH = 828
const HEIGHT = 342.625
const LINE = 1.2
const MIN_PT = 18
const cm = (value: number) => value * 72 / 2.54
const lengthOf = (text: string) => Array.from(text).length

/** Как в _text: короткие предлоги и союзы остаются со следующим словом. */
export function slideText(segments: Segment[]) {
  return plain(segments).trim().replaceAll(/(?<![\p{L}\p{N}_-])([\p{L}\p{N}_«(]{1,2}) (?=\S)/gu, '$1\u00A0')
}

function lines(text: string, width: number, size: number) {
  const capacity = Math.max(1, width / (size * 0.64))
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
        used += (used > 0 ? 1 : 0) + chars
      }
    }
  }
  return count
}

/** Как fit_size и common_size: в группе выбираем кегль по самому тесному полю. */
function fit(texts: string[], width: number, height: number, start: number, min = MIN_PT, line = LINE) {
  let size = start
  for (const text of texts) {
    if (!text) {
      continue
    }
    const longest = text.split(/[ \t\n]+/u).reduce((n, word) => Math.max(n, lengthOf(word)), 0)
    while (size > min && (longest * size * 0.68 > width || lines(text, width, size) * size * line > height)) {
      size--
    }
  }
  return size
}

function tallest(texts: string[], width: number, size: number) {
  return Math.max(0, ...texts.filter(Boolean).map((text) => lines(text, width, size) * size * LINE))
}

function bullets(texts: string[]) {
  const items = texts.filter(Boolean)
  let size = items.length <= 3 ? 28 : 24
  while (size > MIN_PT) {
    let rows = 0
    for (const text of items) {
      rows += lines(text, WIDTH - cm(1.3), size)
    }
    if ((rows * LINE + items.length * 0.5) * size <= HEIGHT - cm(0.3)) {
      break
    }
    size--
  }
  return { body: size }
}

function columns(heads: string[], texts: string[]) {
  const n = Math.min(3, heads.length)
  const width = (WIDTH - cm(1.4) * (n - 1)) / n
  const head = fit(heads, width, cm(2.8), n < 3 ? 26 : 24)
  const headHeight = tallest(heads, width, head)
  const bodyOffset = cm(0.82) + (headHeight > 0 ? headHeight + cm(0.5) : 0)
  const body = fit(texts, width, HEIGHT - bodyOffset, n < 3 ? 24 : 22)
  const top = Math.max(0, (HEIGHT - bodyOffset - tallest(texts, width, body) - cm(0.4)) / 2)
  return { head, body, top, 'body-offset': bodyOffset }
}

function kpi(heads: string[], texts: string[]) {
  const n = heads.length
  const width = (WIDTH - cm(0.8) * (n - 1)) / n - cm(1)
  const few = n <= 3
  const long = heads.some((value) => lengthOf(value) > 8)
  const head = fit(heads, width, cm(2.6), long ? (few ? 32 : 26) : (few ? 44 : 34), 20)
  const body = MIN_PT
  const need = cm(1.4) + head * LINE + 6 + tallest(texts, width, body)
  const cardHeight = Math.max(cm(7.5), Math.min(HEIGHT - cm(0.5), need))
  return { head, body, 'card-height': cardHeight, top: cm(0.5) + Math.max(0, (HEIGHT - cardHeight) / 2 - cm(1)) }
}

function cards(heads: string[], texts: string[]) {
  const n = heads.length
  const cols = n === 4 ? 2 : Math.min(n, 3)
  const rows = Math.ceil(n / cols)
  const pad = cm(rows === 1 ? 0.6 : 0.45)
  const gap = cm(rows === 1 ? 0.8 : 0.5)
  const badgeGap = cm(rows === 1 ? 0.4 : 0.2)
  const width = (WIDTH - gap * (cols - 1)) / cols - 2 * pad
  const height = Math.min((HEIGHT - gap * (rows - 1)) / rows, cm(8)) - 2 * pad
  const head = fit(heads, width - cm(1.3) - badgeGap, cm(1.5), 22)
  const body = fit(texts, width, height - cm(1.3) - badgeGap, heads.some(Boolean) ? 18 : 20)
  return { head, body, pad, gap, 'badge-gap': badgeGap }
}

function steps(heads: string[]) {
  const width = (WIDTH - cm(heads.length - 1)) / heads.length - cm(1)
  const head = fit(heads, width, cm(2.4), 22)
  const headHeight = tallest(heads, width, head)
  return { head, 'head-height': headHeight, body: MIN_PT }
}

/** Кегль таблицы, как в render_pptx._table: с 22 pt, пока строки не поместятся по высоте. */
function table(slide: Slide) {
  const rows = slide.items.map((it) => [slideText(it.value), ...(it.cells ?? []).map((c) => slideText(c))])
  const cols = Math.max(1, ...rows.map((r) => r.length))
  const longest = Array.from({ length: cols }, (_, c) => Math.max(0, ...rows.map((r) => lengthOf(r[c] ?? ''))))
  const share = cols === 1 ? 1 : Math.max(0.22, Math.min(0.4, (longest[0] ?? 0) / Math.max(1, longest.reduce((a, b) => a + b, 0))))
  const widths = [WIDTH * share, ...Array.from({ length: cols - 1 }, () => (WIDTH * (1 - share)) / (cols - 1))].map((w) => w - cm(0.6))
  const rowHeight = (row: string[], size: number) =>
    Math.max(cm(1.25), Math.max(...row.map((t, c) => lines(t || ' ', widths[c] ?? WIDTH, size) * size * LINE)) + cm(0.4))
  let size = 22
  while (size > MIN_PT && rows.reduce((h, r) => h + rowHeight(r, size), 0) > HEIGHT) {
    size--
  }
  const row = Math.max(cm(1.25), Math.min(cm(1.7), HEIGHT / Math.max(1, rows.length)))
  return { body: size, 'first-col': share * WIDTH, row }
}

/** Кегли видов из слайдов-образцов шаблона (render_pptx._table, _marked_rows, _blocks, _quote). */
function templateSizes(slide: Slide, heads: string[], texts: string[]): Record<string, number> {
  const n = heads.length
  const kind = slide.kind
  if (kind === 'table') {
    return table(slide)
  }
  if (kind === 'checklist' || kind === 'chevrons') {
    const row = Math.min(cm(3.2), HEIGHT / n)
    const width = WIDTH - cm(2)
    return { head: fit(heads, width, row * 0.45, 24), body: fit(texts, width, row * 0.5, 20) }
  }
  if (kind === 'blocks') {
    const values = heads.filter(Boolean)
    return { head: fit(values, WIDTH * 0.38 - cm(1.2), (HEIGHT / Math.max(1, values.length)) * 0.5, 40, 24), body: 20, point: 24 }
  }
  if (kind === 'quote') {
    return {
      head: fit(texts.slice(0, 1).map((t) => `«${t}»`), cm(27.5), cm(9), 36, 24),
      body: 20,
      title: fit([slideText(slide.title)], cm(26.1), cm(3), 32, 24, 1),
    }
  }
  // график и диаграмма с выводами: подписи значений и осей — 18–20 pt, как в _line и _bar_chart
  return { head: kind === 'insights' ? 20 : MIN_PT, body: MIN_PT, point: 20 }
}

type Sizes = Record<string, number>
type Sizer = (heads: string[], texts: string[], slide: Slide) => Sizes

const fromTemplate: Sizer = (heads, texts, slide) => templateSizes(slide, heads, texts)

// Кегли по виду слайда; у титульного, финального, раздела, фразы, круга и сравнения — из CSS.
const SIZERS: Partial<Record<Slide['kind'], Sizer>> = {
  columns: (heads, texts) => columns(heads.slice(0, 3), texts.slice(0, 3)),
  kpi,
  bullets: (_heads, texts) => bullets(texts),
  cards,
  process: (heads) => steps(heads),
  chart: (heads) => ({ head: heads.length > 5 ? MIN_PT : 20, body: MIN_PT }),
  progress: (heads, texts) => ({
    head: fit(heads, cm(5), cm(2), 32, 20),
    body: fit(texts, WIDTH - cm(5.6), Math.min(cm(3), HEIGHT / heads.length) - cm(1.45), 20),
  }),
  timeline: (heads, texts) => ({
    head: fit(heads, WIDTH / heads.length - cm(0.5), HEIGHT * 0.42 - cm(0.9), 28, 18),
    body: fit(texts, WIDTH / heads.length - cm(0.5), HEIGHT * 0.58 - cm(1), 20),
  }),
  focus: (heads, texts) => ({
    head: fit(heads.slice(0, 1), cm(9.5), HEIGHT * 0.55 - cm(1), 72, 32),
    body: fit(texts.slice(0, 1), cm(9.5), HEIGHT * 0.45 - cm(1), 22),
    point: fit(texts.slice(1, 5), WIDTH - cm(13.6), HEIGHT / Math.max(1, Math.min(heads.length - 1, 4)) - cm(0.3), 22),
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
  const heads = slide.items.map((it) => slideText(it.value))
  const texts = slide.items.map((it) => slideText(it.text))
  if (heads.length === 0) {
    return {}
  }
  return SIZERS[slide.kind]?.(heads, texts, slide) ?? {}
}

function variables(values: Record<string, number>): React.CSSProperties {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => ['--slide-' + key, String(value) + 'px']))
}

export function comparisonStyle(item: Item) {
  const width = (WIDTH - cm(3.6)) / 2 - cm(1.8)
  return variables({
    head: fit([slideText(item.value)], width, cm(3.6), 60, 28),
    body: fit([slideText(item.text)], width, cm(3.3), 22),
  })
}

export function slideStyle(slide: Slide) {
  const values = sizes(slide)
  if (!['title', 'closing', 'section', 'statement', 'quote'].includes(slide.kind)) {
    values['title'] = fit([slideText(slide.title)], 738.619 - cm(0.5), 104.375 - cm(0.26), 44, 24, 1)
  }
  return variables(values)
}
