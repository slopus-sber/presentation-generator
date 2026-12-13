// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { Item, Segment, Slide } from '../api/types'
import { parseNumber } from '../lib/numbers'
import { blankNote, KIND_ITEMS, plain, splitMixed } from '../lib/ops'
import { ItemTools } from './ItemTools'
import { barHeight, classes } from './slide-classes'
import { field, itemFields, plainLength, type Actions, type KindProperties } from './slideParts'

// Виды из слайдов-образцов шаблона: таблица, линейный график, пункты с галочками и шевронами,
// цифры с пояснением, диаграмма с выводами и цитата. Вёрстка повторяет render_pptx.py.

const cssVariables = (variables: Record<string, number>) => variables as React.CSSProperties

// Запас шкалы графика сверху и снизу — четверть размаха (render_pptx.LINE_PAD).
const LINE_PAD = 0.25
// Шаг точек графика в единицах viewBox: точка — в середине своего шага.
const POINT_STEP = 100

/** Шкала графика, как в render_pptx._line: запас четверть размаха сверху и снизу, ноль — если близко. */
function lineScale(values: (number | null)[]) {
  const known = values.filter((v): v is number => v !== null)
  if (known.length === 0) {
    return () => 0.5
  }
  const lo = Math.min(...known)
  const hi = Math.max(...known)
  const pad = (hi - lo) * LINE_PAD || Math.abs(hi) * LINE_PAD || 1
  let min = lo - pad
  if (lo >= 0 && min < 0) {
    // Положительные значения рядом с нулём — ось от нуля.
    min = 0
  }
  const max = hi + pad
  return (v: number | null | undefined) => {
    if (typeof v !== 'number') {
      return 0
    }
    return (v - min) / (max - min)
  }
}

export function Line({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  const values = slide.items.map(it => parseNumber(plain(it.value)))
  const y = lineScale(values)
  const n = slide.items.length
  const points = values.map((v, k) => `${String(k * POINT_STEP + POINT_STEP / 2)},${String((1 - y(v)) * 100)}`).join(' ')
  return (
    <div className="sline" style={cssVariables({ '--n': n })}>
      <svg className="lpath" viewBox={`0 0 ${String(n * 100)} 100`} preserveAspectRatio="none" aria-hidden="true">
        <polyline points={points} vectorEffect="non-scaling-stroke" />
      </svg>
      {slide.items.map((it, index) => (
        <div key={it.id} className="pt" data-item={it.id} style={cssVariables({ '--y': y(values[index]) })}>
          <span className="ldot" aria-hidden="true" />
          {value(it, index, { label: 'Значение', placeholder: '0', className: 'lval' })}
          {caption(it, index, { label: 'Период', placeholder: 'период', className: 'llabel', enter: true })}
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </div>
      ))}
    </div>
  )
}

/** Пункты с маркером слева: галочкой (образец 9) или шевроном (образец 10). */
function Marked({ slide, editing, actions, mark }: Readonly<KindProperties & { mark: 'check' | 'chevron' }>) {
  const { value, caption } = itemFields(editing, actions)
  return (
    <ul className={`smarked ${mark}`} style={cssVariables({ '--n': slide.items.length })}>
      {slide.items.map((it, index) => (
        <li key={it.id} data-item={it.id} className="mrow">
          <span className={classes('mk', index % 2 === 1 && 'alt')} aria-hidden="true" />
          <div className="mbody">
            {(editing || plainLength(it.value) > 0) && value(it, index, { label: 'Суть пункта', placeholder: 'Пункт', className: 'mhead' })}
            {(editing || plainLength(it.text) > 0) && caption(it, index, { label: 'Пояснение', placeholder: 'пояснение', className: 'mtext', enter: true })}
          </div>
          {editing && <ItemTools slide={slide} i={index} actions={actions} />}
        </li>
      ))}
    </ul>
  )
}

export const Checklist = (p: KindProperties) => <Marked {...p} mark="check" />
export const Chevrons = (p: KindProperties) => <Marked {...p} mark="chevron" />

/** Текст пояснения: пустое пояснение хранит пустой фрагмент, чтобы не стать цифрой (ops.isNote). */
function noteText(segs: Segment[]): Segment[] {
  if (segs.length > 0) {
    return segs
  }
  return [{ text: '' }]
}

interface NoteLook { label: string; className: string }

/** Поле пояснения со своим Enter (новое пояснение) и Backspace в пустом поле (удалить). */
function noteField({ editing, actions }: { editing: boolean; actions: Actions }, it: Item, index: number, { label, className }: NoteLook) {
  const set = (v: Segment[]) => { actions.setItem(index, { text: noteText(v) }) }
  return field(editing, { set, className, segs: it.text, label: `${label} ${String(index + 1)}`, placeholder: label.toLowerCase(), extra: {
    onBackspaceEmpty: () => { actions.removeItem(index) },
    onEnter: segs => { actions.addItemAfter(index, noteText(segs)) },
  } })
}

/** Кнопка «Добавить пояснение», когда пояснений ещё нет: «+» у цифр добавляет цифры. */
function AddNote({ slide, actions, label }: Readonly<{ slide: Slide; actions: Actions; label: string }>) {
  const { setItems } = actions
  const add = useCallback(() => {
    setItems([...slide.items, blankNote()])
  }, [setItems, slide.items])
  const room = slide.items.length < (KIND_ITEMS[slide.kind]?.max ?? 0)
  if (!room) {
    return false
  }
  return (
    <button type="button" className="add-note" onClick={add}>
      + {label}
    </button>
  )
}

/** Цифры в блоках слева, пояснения одним блоком справа (образцы 7 и 11). */
export function Blocks({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  const { numbers, notes } = splitMixed(slide.items)
  const showNotes = notes.length > 0 || editing
  return (
    <div className={classes('sblocks', !showNotes && 'solo')}>
      <div className="nums">
        {numbers.map(index => {
          const it = slide.items[index]
          return it && (
            <div key={it.id} className="nblock" data-item={it.id}>
              {value(it, index, { label: 'Цифра', placeholder: '0', className: 'bval' })}
              {caption(it, index, { label: 'Подпись к цифре', placeholder: 'подпись', className: 'bcap' })}
              {editing && <ItemTools slide={slide} i={index} actions={actions} />}
            </div>
          )
        })}
      </div>
      {showNotes && (
        <ol className={classes('notes', notes.length > 1 && 'numbered')}>
          {notes.map(index => {
            const it = slide.items[index]
            return it && (
              <li key={it.id} data-item={it.id}>
                {noteField({ editing, actions }, it, index, { label: 'Пояснение', className: 'ntext' })}
                {editing && <ItemTools slide={slide} i={index} actions={actions} />}
              </li>
            )
          })}
          {editing && notes.length === 0 && <AddNote slide={slide} actions={actions} label="Пояснение" />}
        </ol>
      )}
    </div>
  )
}

/** Диаграмма слева, выводы с галочками справа (образец 6). */
export function Insights({ slide, editing, actions }: Readonly<KindProperties>) {
  const { value, caption } = itemFields(editing, actions)
  const { numbers, notes } = splitMixed(slide.items)
  const nums = numbers.map(index => parseNumber(plain(slide.items[index]?.value ?? [])) ?? 0)
  const top = Math.max(0, ...nums)
  return (
    <div className="sinsights">
      <div className="schart" style={cssVariables({ '--n': Math.max(1, numbers.length) })}>
        {numbers.map((index, k) => {
          const it = slide.items[index]
          return it && (
            <div key={it.id} className="col" data-item={it.id}>
              <div className="track">
                {value(it, index, { label: 'Значение', placeholder: '0', className: 'cval' })}
                <div className="bar" style={cssVariables({ '--v': barHeight(nums[k] ?? 0, top) })} />
              </div>
              {caption(it, index, { label: 'Подпись столбца', placeholder: 'подпись', className: 'clabel' })}
              {editing && <ItemTools slide={slide} i={index} actions={actions} />}
            </div>
          )
        })}
      </div>
      <ul className="smarked check">
        {notes.map(index => {
          const it = slide.items[index]
          return it && (
            <li key={it.id} data-item={it.id} className="mrow">
              <span className="mk" aria-hidden="true" />
              <div className="mbody">{noteField({ editing, actions }, it, index, { label: 'Вывод', className: 'mtext' })}</div>
              {editing && <ItemTools slide={slide} i={index} actions={actions} />}
            </li>
          )
        })}
        {editing && notes.length === 0 && <AddNote slide={slide} actions={actions} label="Вывод" />}
      </ul>
    </div>
  )
}

/** Цитата крупным белым текстом на синей заливке; автор — под ней (render_pptx._quote). */
export function Quote({ slide, editing, actions }: Readonly<KindProperties>) {
  const [it] = slide.items
  if (!it) {
    return false
  }
  return (
    <figure className="squote" data-fit="">
      <span className="qmark" aria-hidden="true" />
      <blockquote>
        {field(editing, { segs: it.text, set: v => { actions.setItem(0, { text: v }) }, label: 'Цитата', placeholder: 'Текст цитаты', className: 'qtext' })}
      </blockquote>
      {(editing || plainLength(it.value) > 0) && (
        <figcaption>{field(editing, { segs: it.value, set: v => { actions.setItem(0, { value: v }) }, label: 'Автор цитаты', placeholder: 'Кто сказал или откуда цитата', className: 'qauthor' })}</figcaption>
      )}
    </figure>
  )
}
