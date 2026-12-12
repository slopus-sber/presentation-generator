// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { Item, Segment, Slide } from '../api/types'
import { blankNote, KIND_ITEMS, parseNumber, plain, splitMixed } from '../lib/ops'
import { ItemTools } from './ItemTools'
import { field, itemFields, plainLen, type Actions, type KindProps } from './slideParts'

// Виды из слайдов-образцов шаблона: таблица, линейный график, пункты с галочками и шевронами,
// цифры с пояснением, диаграмма с выводами и цитата. Вёрстка повторяет render_pptx.py.

const cssVars = (vars: Record<string, number>) => vars as React.CSSProperties

/** Шкала графика, как в render_pptx._line: запас четверть размаха сверху и снизу, ноль — если близко. */
function lineScale(values: (number | null)[]) {
  const known = values.filter((v): v is number => v !== null)
  if (known.length === 0) {
    return () => 0.5
  }
  const lo = Math.min(...known)
  const hi = Math.max(...known)
  const pad = (hi - lo) * 0.25 || Math.abs(hi) * 0.25 || 1
  const min = lo >= 0 && lo - pad < 0 ? 0 : lo - pad
  const max = hi + pad
  return (v: number | null) => (v === null ? 0 : (v - min) / (max - min))
}

export function Line({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  const values = slide.items.map((it) => parseNumber(plain(it.value)))
  const y = lineScale(values)
  const n = slide.items.length
  const points = values.map((v, k) => `${String(k * 100 + 50)},${String((1 - y(v)) * 100)}`).join(' ')
  return (
    <div className="sline" style={cssVars({ '--n': n })}>
      <svg className="lpath" viewBox={`0 0 ${String(n * 100)} 100`} preserveAspectRatio="none" aria-hidden="true">
        <polyline points={points} vectorEffect="non-scaling-stroke" />
      </svg>
      {slide.items.map((it, i) => (
        <div key={it.id} className="pt" data-item={it.id} style={cssVars({ '--y': y(values[i] ?? null) })}>
          <span className="ldot" aria-hidden="true" />
          {value(it, i, 'Значение', '0', 'lval')}
          {caption(it, i, 'Период', 'период', 'llabel', true)}
          {editing && <ItemTools slide={slide} i={i} actions={actions} />}
        </div>
      ))}
    </div>
  )
}

/** Пункты с маркером слева: галочкой (образец 9) или шевроном (образец 10). */
function Marked({ slide, editing, actions, mark }: KindProps & { mark: 'check' | 'chevron' }) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <ul className={`smarked ${mark}`} style={cssVars({ '--n': slide.items.length })}>
      {slide.items.map((it, i) => (
        <li key={it.id} data-item={it.id} className="mrow">
          <span className={`mk${i % 2 ? ' alt' : ''}`} aria-hidden="true" />
          <div className="mbody">
            {(editing || plainLen(it.value) > 0) && value(it, i, 'Суть пункта', 'Пункт', 'mhead')}
            {(editing || plainLen(it.text) > 0) && caption(it, i, 'Пояснение', 'пояснение', 'mtext', true)}
          </div>
          {editing && <ItemTools slide={slide} i={i} actions={actions} />}
        </li>
      ))}
    </ul>
  )
}

export const Checklist = (p: KindProps) => <Marked {...p} mark="check" />
export const Chevrons = (p: KindProps) => <Marked {...p} mark="chevron" />

/** Поле пояснения: пустое пояснение хранит пустой фрагмент, чтобы не стать цифрой (ops.isNote). */
function noteField(editing: boolean, it: Item, i: number, actions: Actions, label: string, className: string) {
  const set = (v: Segment[]) => { actions.setItem(i, { text: v.length > 0 ? v : [{ text: '' }] }) }
  return field(editing, it.text, set, `${label} ${i + 1}`, label.toLowerCase(), className, {
    onBackspaceEmpty: () => { actions.removeItem(i) },
    onEnter: (segs) => { actions.addItemAfter(i, segs.length > 0 ? segs : [{ text: '' }]) },
  })
}

/** Кнопка «Добавить пояснение», когда пояснений ещё нет: «+» у цифр добавляет цифры. */
function AddNote({ slide, actions, label }: { slide: Slide; actions: Actions; label: string }) {
  const { setItems } = actions
  const add = useCallback(() => {
    setItems([...slide.items, blankNote()])
  }, [setItems, slide.items])
  if (slide.items.length >= (KIND_ITEMS[slide.kind]?.max ?? 0)) {
    return null
  }
  return (
    <button type="button" className="add-note" onClick={add}>
      + {label}
    </button>
  )
}

/** Цифры в блоках слева, пояснения одним блоком справа (образцы 7 и 11). */
export function Blocks({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  const { numbers, notes } = splitMixed(slide.items)
  const showNotes = notes.length > 0 || editing
  return (
    <div className={`sblocks${showNotes ? '' : ' solo'}`}>
      <div className="nums">
        {numbers.map((i) => {
          const it = slide.items[i]
          return it ? (
            <div key={it.id} className="nblock" data-item={it.id}>
              {value(it, i, 'Цифра', '0', 'bval')}
              {caption(it, i, 'Подпись к цифре', 'подпись', 'bcap')}
              {editing && <ItemTools slide={slide} i={i} actions={actions} />}
            </div>
          ) : null
        })}
      </div>
      {showNotes && (
        <ol className={`notes${notes.length > 1 ? ' numbered' : ''}`}>
          {notes.map((i) => {
            const it = slide.items[i]
            return it ? (
              <li key={it.id} data-item={it.id}>
                {noteField(editing, it, i, actions, 'Пояснение', 'ntext')}
                {editing && <ItemTools slide={slide} i={i} actions={actions} />}
              </li>
            ) : null
          })}
          {editing && notes.length === 0 && <AddNote slide={slide} actions={actions} label="Пояснение" />}
        </ol>
      )}
    </div>
  )
}

/** Диаграмма слева, выводы с галочками справа (образец 6). */
export function Insights({ slide, editing, actions }: KindProps) {
  const { value, caption } = itemFields(editing, actions)
  const { numbers, notes } = splitMixed(slide.items)
  const nums = numbers.map((i) => parseNumber(plain(slide.items[i]?.value ?? [])) ?? 0)
  const top = Math.max(0, ...nums)
  return (
    <div className="sinsights">
      <div className="schart" style={cssVars({ '--n': Math.max(1, numbers.length) })}>
        {numbers.map((i, k) => {
          const it = slide.items[i]
          return it ? (
            <div key={it.id} className="col" data-item={it.id}>
              <div className="track">
                {value(it, i, 'Значение', '0', 'cval')}
                <div className="bar" style={cssVars({ '--v': top > 0 ? Math.max(0.02, (nums[k] ?? 0) / top) : 0 })} />
              </div>
              {caption(it, i, 'Подпись столбца', 'подпись', 'clabel')}
              {editing && <ItemTools slide={slide} i={i} actions={actions} />}
            </div>
          ) : null
        })}
      </div>
      <ul className="smarked check">
        {notes.map((i) => {
          const it = slide.items[i]
          return it ? (
            <li key={it.id} data-item={it.id} className="mrow">
              <span className="mk" aria-hidden="true" />
              <div className="mbody">{noteField(editing, it, i, actions, 'Вывод', 'mtext')}</div>
              {editing && <ItemTools slide={slide} i={i} actions={actions} />}
            </li>
          ) : null
        })}
        {editing && notes.length === 0 && <AddNote slide={slide} actions={actions} label="Вывод" />}
      </ul>
    </div>
  )
}

/** Цитата крупным белым текстом на синей заливке; автор — под ней (render_pptx._quote). */
export function Quote({ slide, editing, actions }: KindProps) {
  const it = slide.items[0]
  if (!it) {
    return null
  }
  return (
    <figure className="squote" data-fit="">
      <span className="qmark" aria-hidden="true" />
      <blockquote>
        {field(editing, it.text, (v) => { actions.setItem(0, { text: v }) }, 'Цитата', 'Текст цитаты', 'qtext')}
      </blockquote>
      {(editing || plainLen(it.value) > 0) && (
        <figcaption>{field(editing, it.value, (v) => { actions.setItem(0, { value: v }) }, 'Автор цитаты', 'Кто сказал или откуда цитата', 'qauthor')}</figcaption>
      )}
    </figure>
  )
}
