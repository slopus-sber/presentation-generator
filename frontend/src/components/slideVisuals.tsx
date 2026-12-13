// Copyright (c) 2026 SLOPUS Team
import type { ReactNode } from 'react'
import type { Item, Slide } from '../api/types'
import { parseNumber } from '../lib/numbers'
import { chartHorizontal, plain } from '../lib/ops'
import { comparisonStyle } from '../lib/slideTypography'
import { ItemTools } from './ItemTools'
import { Table } from './SlideTable'
import { Blocks, Checklist, Chevrons, Insights, Line, Quote } from './slideVisualsMore'
import { field, itemFields, plainLength, type KindProperties } from './slideParts'

// Виды слайдов, которые рисуются в области содержимого: диаграмма, доли, было → стало, шкала, этапы,
// блоки, главная цифра и текст в колонках.
// Вёрстка повторяет экспорт (backend render_pptx.py), чтобы в PowerPoint было то же, что в редакторе.

/** Доля полосы прогресса: проценты — от 100, остальные числа — от наибольшего. */
function share(it: Item, top: number) {
  const raw = plain(it.value)
  const v = parseNumber(raw) ?? 0
  const pct = (raw.includes('%') || raw.includes('процент')) && top <= 100
  if (pct) {
    return clamp01(v / 100)
  }
  if (top <= 0) {
    return 0
  }
  return clamp01(v / top)
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x))

/** Классы элемента: включённые части через пробел. */
const classes = (...parts: (string | false)[]) => parts.filter(Boolean).join(' ')

// Наименьшая видимая высота столбца — чтобы нулевое значение не пропадало совсем.
const MIN_BAR = 0.02

/** Высота столбца в долях самого высокого. */
function barHeight(value: number, top: number): number {
  if (top <= 0) {
    return 0
  }
  return Math.max(MIN_BAR, value / top)
}

/** CSS-переменные раскладки (число колонок, высота столбца). */
const cssVariables = (variables: Record<string, number>) => variables as React.CSSProperties

function Chart({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  const numbers = slide.items.map(it => parseNumber(plain(it.value)) ?? 0)
  const top = Math.max(0, ...numbers)
  return (
    <div className={classes('schart', chartHorizontal(slide.items) && 'horizontal')} style={cssVariables({ '--n': slide.items.length })}>
      {slide.items.map((it, index) => (
        <div key={it.id} className="col" data-item={it.id}>
          <div className="track">
            {value(it, index, { label: 'Значение', placeholder: '0', className: 'cval' })}
            <div className="bar" style={cssVariables({ '--v': barHeight(numbers[index] ?? 0, top) })} />
          </div>
          {caption(it, index, { label: 'Подпись столбца', placeholder: 'подпись', className: 'clabel' })}
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </div>
      ))}
    </div>
  )
}

/** Цвета секторов, как PIE_COLORS в render_pptx.py. */
const PIE_COLORS = ['#0083c7', '#2cb6b8', '#005a89', '#81b2fc', '#179dc1', '#006ca2']

/** Сектора круга сплошными цветами: conic-gradient с жёсткими границами, без переходов. */
function pieStyle(values: number[]): React.CSSProperties {
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0)
  if (total <= 0) {
    return { background: 'var(--light)' }
  }
  let start = 0
  const stops = values.map((v, index) => {
    const end = start + (Math.max(0, v) / total) * 100
    const color = PIE_COLORS[index % PIE_COLORS.length] ?? '#0083c7'
    const stop = `${color} ${String(start)}% ${String(end)}%`
    start = end
    return stop
  })
  return { background: `conic-gradient(${stops.join(', ')})` }
}

function Pie({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  const numbers = slide.items.map(it => parseNumber(plain(it.value)) ?? 0)
  return (
    <div className="spie">
      <div className="disc" aria-hidden="true" style={pieStyle(numbers)} />
      <ul className="legend">
        {slide.items.map((it, index) => (
          <li key={it.id} data-item={it.id} className="part">
            <span className={`mark c${String(index % PIE_COLORS.length)}`} aria-hidden="true" />
            {value(it, index, { label: 'Доля', placeholder: '0 %', className: 'pval' })}
            {caption(it, index, { label: 'Название части', placeholder: 'часть целого', className: 'plabel', enter: true })}
            {editing && <ItemTools slide={slide} i={index} actions={actions} />}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Progress({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  const top = Math.max(0, ...slide.items.map(it => parseNumber(plain(it.value)) ?? 0))
  return (
    <div className="sprogress" style={cssVariables({ '--n': slide.items.length })}>
      {slide.items.map((it, index) => (
        <div key={it.id} className="row" data-item={it.id}>
          {caption(it, index, { label: 'Что измерено', placeholder: 'что измерено', className: 'plabel' })}
          <div className="track">
            <div className="bar" style={cssVariables({ '--share': Math.max(4, share(it, top) * 100) })} />
          </div>
          {value(it, index, { label: 'Доля', placeholder: '0 %', className: 'pval' })}
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </div>
      ))}
    </div>
  )
}

function Compare({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <div className="scompare">
      {slide.items.slice(0, 2).map((it, index) => (
        <div key={it.id} style={comparisonStyle(it)} className={classes('side', index === 1 && 'after')} data-item={it.id}>
          {value(it, index, { label: 'Значение', placeholder: '0', className: 'mval' })}
          {caption(it, index, { label: 'Подпись', placeholder: 'подпись', className: 'mcap' })}
        </div>
      ))}
      <span className="arrow" aria-hidden="true" />
    </div>
  )
}

function Timeline({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <ol className="stimeline" style={cssVariables({ '--n': slide.items.length })}>
      {slide.items.map((it, index) => (
        <li key={it.id} data-item={it.id} className="event">
          {value(it, index, { label: 'Дата', placeholder: 'Дата', className: 'tdate' })}
          <span className="dot" aria-hidden="true" />
          {caption(it, index, { label: 'Событие', placeholder: 'событие', className: 'ttext', enter: true })}
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </li>
      ))}
    </ol>
  )
}

function Process({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <ol className="sprocess" style={cssVariables({ '--n': slide.items.length })}>
      {slide.items.map((it, index) => (
        <li key={it.id} data-item={it.id} className={`step s${String(index)}`}>
          <span className="num">{String(index + 1).padStart(2, '0')}</span>
          {value(it, index, { label: 'Название этапа', placeholder: 'Этап', className: 'phead' })}
          {caption(it, index, { label: 'Описание этапа', placeholder: 'описание', className: 'ptext', enter: true })}
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </li>
      ))}
    </ol>
  )
}

// Сетка блоков: по три в ряд, четыре — квадратом два на два.
const CARDS = { perRow: 3, square: 4, squareColumns: 2 }
// Текст в колонках: не больше трёх колонок.
const MAX_COLUMNS = 3

/** Колонки сетки блоков: до трёх — в ряд, четыре — 2×2, больше — по три. */
function cardColumns(n: number) {
  if (n === CARDS.square) {
    return CARDS.squareColumns
  }
  return Math.min(n, CARDS.perRow)
}

function Cards({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <ol className={`scards c${String(cardColumns(slide.items.length))}`}>
      {slide.items.map((it, index) => (
        <li key={it.id} data-item={it.id} className="block">
          <span className={classes('badge', index % 2 === 1 && 'alt')}>{index + 1}</span>
          {(editing || plainLength(it.value) > 0) && value(it, index, { label: 'Заголовок блока', placeholder: 'Заголовок', className: 'bhead' })}
          {caption(it, index, { label: 'Описание блока', placeholder: 'описание', className: 'btext', enter: true })}
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </li>
      ))}
    </ol>
  )
}

function Focus({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  const [main, ...points] = slide.items
  if (!main) {
    return false
  }
  return (
    <div className="sfocus">
      <div className="main" data-item={main.id}>
        {value(main, 0, { label: 'Главная цифра', placeholder: '0', className: 'fval' })}
        {field(editing, { segs: main.text, set: v => { actions.setItem(0, { text: v }) }, label: 'Подпись к главной цифре', placeholder: 'подпись', className: 'fcap' })}
      </div>
      <ul className="points">
        {points.map((it, index) => (
          <li key={it.id} data-item={it.id} className={classes('point', index % 2 === 1 && 'alt')}>
            {caption(it, index + 1, { label: 'Пояснение', placeholder: 'пояснение', className: 'ftext', enter: true })}
            {editing && <ItemTools slide={slide} i={index + 1} actions={actions} />}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Columns({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <div className={`scolumns c${String(Math.min(slide.items.length, MAX_COLUMNS))}`}>
      {slide.items.slice(0, MAX_COLUMNS).map((it, index) => (
        <div key={it.id} data-item={it.id} className="column">
          <span className={classes('mark', index % 2 === 1 && 'alt')} aria-hidden="true" />
          {(editing || plainLength(it.value) > 0) && value(it, index, { label: 'Подзаголовок колонки', placeholder: 'Подзаголовок', className: 'chead' })}
          {caption(it, index, { label: 'Текст колонки', placeholder: 'текст', className: 'ctext' })}
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </div>
      ))}
    </div>
  )
}

/** Виды, которые рисуются в области содержимого контентного макета. */
const VISUALS: Partial<Record<Slide['kind'], (p: KindProperties) => ReactNode>> = {
  chart: Chart,
  pie: Pie,
  progress: Progress,
  compare: Compare,
  timeline: Timeline,
  process: Process,
  cards: Cards,
  focus: Focus,
  columns: Columns,
  table: Table,
  line: Line,
  checklist: Checklist,
  chevrons: Chevrons,
  blocks: Blocks,
  insights: Insights,
  quote: Quote,
}

/** Визуальный вид слайда в области содержимого контентного макета; для остальных видов — ничего. */
export function SlideVisual({ slide, editing, actions }: Readonly<KindProperties>) {
  const Visual = VISUALS[slide.kind]
  if (!Visual) {
    return false
  }
  return (
    <div className="svisual">
      <Visual slide={slide} editing={editing} actions={actions} />
    </div>
  )
}
