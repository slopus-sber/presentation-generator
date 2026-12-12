import type { ReactNode } from 'react'
import type { Item, Segment, Slide } from '../api/types'
import { chartHorizontal, parseNumber, plain } from '../lib/ops'
import { comparisonStyle } from '../lib/slideTypography'
import { ItemTools } from './ItemTools'
import { field, plainLen, type Actions, type KindProps } from './slideParts'

// Виды слайдов, которые рисуются в области содержимого: диаграмма, доли, было → стало, шкала, этапы,
// блоки, главная цифра и текст в колонках.
// Вёрстка повторяет экспорт (backend render_pptx.py), чтобы в PowerPoint было то же, что в редакторе.

/** Доля полосы прогресса: проценты — от 100, остальные числа — от наибольшего. */
function share(it: Item, top: number) {
  const raw = plain(it.value)
  const v = parseNumber(raw) ?? 0
  const pct = (raw.includes('%') || raw.includes('процент')) && top <= 100
  let ratio = 0
  if (pct) {
    ratio = v / 100
  } else if (top > 0) {
    ratio = v / top
  }
  return Math.max(0, Math.min(1, ratio))
}

/** CSS-переменные раскладки (число колонок, высота столбца). */
const cssVars = (vars: Record<string, number>) => vars as React.CSSProperties

/** Поля пункта визуального вида: значение (цифра, дата, заголовок блока) и текст (подпись, описание). */
function itemFields(editing: boolean, actions: Actions) {
  const value = (it: Item, i: number, label: string, placeholder: string, className: string) =>
    field(editing, it.value, (v) => { actions.setItem(i, { value: v }) }, `${label} ${i + 1}`, placeholder, className, { tag: 'b' })
  const caption = (it: Item, i: number, label: string, placeholder: string, className: string, enter = false) =>
    field(editing, it.text, (v) => { actions.setItem(i, { text: v }) }, `${label} ${i + 1}`, placeholder, className, {
      // Пункт целиком удаляем, только если пусто и значение: иначе Backspace в пустой подписи стёр бы и цифру.
      onBackspaceEmpty: () => {
        if (!plainLen(it.value)) {
          actions.removeItem(i)
        }
      },
      ...(enter ? { onEnter: (segs: Segment[]) => { actions.addItemAfter(i, segs) } } : {}),
    })
  return { value, caption }
}

function Chart({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  const numbers = slide.items.map((it) => parseNumber(plain(it.value)) ?? 0)
  const top = Math.max(0, ...numbers)
  return (
    <div className={`schart${chartHorizontal(slide.items) ? ' horizontal' : ''}`} style={cssVars({ '--n': slide.items.length })}>
      {slide.items.map((it, i) => (
        <div key={it.id} className="col" data-item={it.id}>
          <div className="track">
            {value(it, i, 'Значение', '0', 'cval')}
            <div className="bar" style={cssVars({ '--v': top > 0 ? Math.max(0.02, (numbers[i] ?? 0) / top) : 0 })} />
          </div>
          {caption(it, i, 'Подпись столбца', 'подпись', 'clabel')}
          {editing && <ItemTools slide={slide} i={i} actions={actions} />}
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
  const stops = values.map((v, i) => {
    const end = start + (Math.max(0, v) / total) * 100
    const color = PIE_COLORS[i % PIE_COLORS.length] ?? '#0083c7'
    const stop = `${color} ${start}% ${end}%`
    start = end
    return stop
  })
  return { background: `conic-gradient(${stops.join(', ')})` }
}

function Pie({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  const numbers = slide.items.map((it) => parseNumber(plain(it.value)) ?? 0)
  return (
    <div className="spie">
      <div className="disc" aria-hidden="true" style={pieStyle(numbers)} />
      <ul className="legend">
        {slide.items.map((it, i) => (
          <li key={it.id} data-item={it.id} className="part">
            <span className={`mark c${i % PIE_COLORS.length}`} aria-hidden="true" />
            {value(it, i, 'Доля', '0 %', 'pval')}
            {caption(it, i, 'Название части', 'часть целого', 'plabel', true)}
            {editing && <ItemTools slide={slide} i={i} actions={actions} />}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Progress({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  const top = Math.max(0, ...slide.items.map((it) => parseNumber(plain(it.value)) ?? 0))
  return (
    <div className="sprogress">
      {slide.items.map((it, i) => (
        <div key={it.id} className="row" data-item={it.id}>
          {caption(it, i, 'Что измерено', 'что измерено', 'plabel')}
          <div className="track">
            <div className="bar" style={cssVars({ '--share': Math.max(4, share(it, top) * 100) })} />
          </div>
          {value(it, i, 'Доля', '0 %', 'pval')}
          {editing && <ItemTools slide={slide} i={i} actions={actions} />}
        </div>
      ))}
    </div>
  )
}

function Compare({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <div className="scompare">
      {slide.items.slice(0, 2).map((it, i) => (
        <div key={it.id} style={comparisonStyle(it)} className={`side${i === 1 ? ' after' : ''}`} data-item={it.id}>
          {value(it, i, 'Значение', '0', 'mval')}
          {caption(it, i, 'Подпись', 'подпись', 'mcap')}
        </div>
      ))}
      <span className="arrow" aria-hidden="true" />
    </div>
  )
}

function Timeline({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <ol className="stimeline" style={cssVars({ '--n': slide.items.length })}>
      {slide.items.map((it, i) => (
        <li key={it.id} data-item={it.id} className="event">
          {value(it, i, 'Дата', 'Дата', 'tdate')}
          <span className="dot" aria-hidden="true" />
          {caption(it, i, 'Событие', 'событие', 'ttext', true)}
          {editing && <ItemTools slide={slide} i={i} actions={actions} />}
        </li>
      ))}
    </ol>
  )
}

function Process({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <ol className="sprocess" style={cssVars({ '--n': slide.items.length })}>
      {slide.items.map((it, i) => (
        <li key={it.id} data-item={it.id} className={`step s${i}`}>
          <span className="num">{String(i + 1).padStart(2, '0')}</span>
          {value(it, i, 'Название этапа', 'Этап', 'phead')}
          {caption(it, i, 'Описание этапа', 'описание', 'ptext', true)}
          {editing && <ItemTools slide={slide} i={i} actions={actions} />}
        </li>
      ))}
    </ol>
  )
}

/** Колонки сетки блоков: до трёх — в ряд, четыре — 2×2, больше — по три. */
function cardColumns(n: number) {
  if (n <= 3) {
    return n
  }
  return n === 4 ? 2 : 3
}

function Cards({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <ol className={`scards c${cardColumns(slide.items.length)}`}>
      {slide.items.map((it, i) => (
        <li key={it.id} data-item={it.id} className="block">
          <span className={`badge${i % 2 ? ' alt' : ''}`}>{i + 1}</span>
          {(editing || plainLen(it.value) > 0) && value(it, i, 'Заголовок блока', 'Заголовок', 'bhead')}
          {caption(it, i, 'Описание блока', 'описание', 'btext', true)}
          {editing && <ItemTools slide={slide} i={i} actions={actions} />}
        </li>
      ))}
    </ol>
  )
}

function Focus({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  const [main, ...points] = slide.items
  if (!main) {
    return null
  }
  return (
    <div className="sfocus">
      <div className="main" data-item={main.id}>
        {value(main, 0, 'Главная цифра', '0', 'fval')}
        {field(editing, main.text, (v) => { actions.setItem(0, { text: v }) }, 'Подпись к главной цифре', 'подпись', 'fcap')}
      </div>
      <ul className="points">
        {points.map((it, j) => (
          <li key={it.id} data-item={it.id} className={`point${j % 2 ? ' alt' : ''}`}>
            {caption(it, j + 1, 'Пояснение', 'пояснение', 'ftext', true)}
            {editing && <ItemTools slide={slide} i={j + 1} actions={actions} />}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Columns({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <div className={`scolumns c${Math.min(slide.items.length, 3)}`}>
      {slide.items.slice(0, 3).map((it, i) => (
        <div key={it.id} data-item={it.id} className="column">
          <span className={`mark${i % 2 ? ' alt' : ''}`} aria-hidden="true" />
          {(editing || plainLen(it.value) > 0) && value(it, i, 'Подзаголовок колонки', 'Подзаголовок', 'chead')}
          {caption(it, i, 'Текст колонки', 'текст', 'ctext')}
          {editing && <ItemTools slide={slide} i={i} actions={actions} />}
        </div>
      ))}
    </div>
  )
}

/** Виды, которые рисуются в области содержимого контентного макета. */
const VISUALS: Partial<Record<Slide['kind'], (p: KindProps) => ReactNode>> = {
  chart: Chart,
  pie: Pie,
  progress: Progress,
  compare: Compare,
  timeline: Timeline,
  process: Process,
  cards: Cards,
  focus: Focus,
  columns: Columns,
}


/** Визуальный вид слайда в области содержимого контентного макета; для остальных видов — ничего. */
export function SlideVisual({ slide, editing, actions }: KindProps) {
  const Visual = VISUALS[slide.kind]
  if (!Visual) {
    return null
  }
  return (
    <div className="svisual">
      <Visual slide={slide} editing={editing} actions={actions} />
    </div>
  )
}
