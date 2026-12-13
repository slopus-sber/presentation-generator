// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { Item, Segment } from '../api/types'
import { parseNumber, plain } from '../lib/ops'
import { ItemTools } from './ItemTools'
import { field, type Actions, type KindProperties } from './slideParts'

// Таблица (render_pptx._table): первый пункт — шапка, остальные — строки. value — первый столбец,
// cells — остальные. Строки добавляются «+» под строкой, столбцы — «+» в шапке справа от столбца.

/** Столбцов после первого: больше на слайде 16:9 при кегле 18 pt не помещается (composer.TABLE_MAX_CELLS). */
const MAX_CELLS = 4

const cellsOf = (it: Item) => it.cells ?? []

type ColumnProps = { items: Item[]; c: number; actions: Actions }

/** Кнопки столбца в шапке: «+» добавляет столбец справа, «×» удаляет этот столбец во всех строках. */
function ColumnTools({ items, c, actions }: ColumnProps) {
  const { setItems } = actions
  const n = cellsOf(items[0] ?? { id: '', text: [], value: [] }).length
  const add = useCallback(() => {
    setItems(items.map((it) => ({ ...it, cells: cellsOf(it).toSpliced(c + 1, 0, []) })))
  }, [setItems, items, c])
  const remove = useCallback(() => {
    setItems(items.map((it) => ({ ...it, cells: cellsOf(it).toSpliced(c, 1) })))
  }, [setItems, items, c])
  return (
    <span className="item-tools">
      {n < MAX_CELLS && (
        <button type="button" className="item-add" title="Добавить столбец" aria-label={`Добавить столбец после ${String(c + 2)}-го`} onClick={add}>
          <span aria-hidden="true">+</span>
        </button>
      )}
      {n > 1 && (
        <button type="button" className="item-del" title="Удалить столбец" aria-label={`Удалить столбец ${c + 2}`} onClick={remove}>
          <span aria-hidden="true">×</span>
        </button>
      )}
    </span>
  )
}

export function Table({ slide, editing, actions }: KindProperties) {
  const [head, ...rows] = slide.items
  if (!head) {
    return null
  }
  const n = Math.max(1, cellsOf(head).length)
  const setCell = (i: number, c: number, v: Segment[]) => {
    const it = slide.items[i]
    if (it) {
      const cells = Array.from({ length: n }, (_, k) => cellsOf(it)[k] ?? [])
      cells[c] = v
      actions.setItem(i, { cells })
    }
  }
  const cell = (it: Item, i: number, c: number, label: string) => {
    const segs = cellsOf(it)[c] ?? []
    return field(editing, { segs, label, set: v => { setCell(i, c, v) }, placeholder: i === 0 ? 'Столбец' : '—', className: 'tcell' })
  }
  const first = (it: Item, i: number, label: string, placeholder: string) =>
    field(editing, { label, placeholder, segs: it.value, set: v => { actions.setItem(i, { value: v }) }, className: 'tcell' })
  return (
    <table className="stable">
      <thead>
        <tr>
          <th scope="col">{first(head, 0, 'Название первого столбца', 'Столбец')}</th>
          {Array.from({ length: n }, (_, c) => (
            <th key={c} scope="col" data-item={`${head.id}-${String(c)}`}>
              {cell(head, 0, c, `Название столбца ${c + 2}`)}
              {editing && <ColumnTools items={slide.items} c={c} actions={actions} />}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((it, r) => (
          <tr key={it.id} data-item={it.id}>
            <th scope="row">{first(it, r + 1, `Строка ${r + 1}`, 'Строка')}</th>
            {Array.from({ length: n }, (_, c) => (
              <td key={c} className={parseNumber(plain(cellsOf(it)[c] ?? [])) === null ? undefined : 'num'}>
                {cell(it, r + 1, c, `Строка ${r + 1}, столбец ${c + 2}`)}
                {editing && c === n - 1 && <ItemTools slide={slide} i={r + 1} num={r + 1} actions={actions} />}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
