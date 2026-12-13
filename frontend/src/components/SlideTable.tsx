// Copyright (c) 2026 SLOPUS Team
import { useCallback } from 'react'
import type { Item, Segment } from '../api/types'
import { parseNumber } from '../lib/numbers'
import { plain, tableFits } from '../lib/ops'
import { ItemTools } from './ItemTools'
import { field, type Actions, type KindProperties } from './slideParts'

// Таблица (render_pptx._table): первый пункт — шапка, остальные — строки. value — первый столбец,
// cells — остальные. Строки добавляются «+» под строкой, столбцы — «+» в шапке справа от столбца.

/** Столбцов после первого: больше на слайде 16:9 при кегле 18 pt не помещается (composer.TABLE_MAX_CELLS). */
const MAX_CELLS = 4

const cellsOf = (it: Item) => it.cells ?? []

interface ColumnProperties {
  items: Item[]
  c: number
  actions: Actions
}

/** Ячейка с числом выравнивается по правому краю. */
function numberCell(segs: Segment[]): { className?: string } {
  if (parseNumber(plain(segs)) === null) {
    return {}
  }
  return { className: 'num' }
}

function cellPlaceholder(index: number): string {
  if (index === 0) {
    return 'Столбец'
  }
  return '—'
}

/** Кнопки столбца в шапке: «+» добавляет столбец справа, «×» удаляет этот столбец во всех строках. */
function ColumnTools({ items, c, actions }: Readonly<ColumnProperties>) {
  const { setItems } = actions
  const n = cellsOf(items[0] ?? { id: '', text: [], value: [] }).length
  const add = useCallback(() => {
    setItems(items.map(it => ({ ...it, cells: cellsOf(it).toSpliced(c + 1, 0, []) })))
  }, [setItems, items, c])
  const remove = useCallback(() => {
    setItems(items.map(it => ({ ...it, cells: cellsOf(it).toSpliced(c, 1) })))
  }, [setItems, items, c])
  return (
    <span className="item-tools">
      {n < MAX_CELLS && tableFits(n + 1, items.length - 1) && (
        <button type="button" className="item-add" title="Добавить столбец" aria-label={`Добавить столбец после ${String(c + 2)}-го`} onClick={add}>
          <span aria-hidden="true">+</span>
        </button>
      )}
      {n > 1 && (
        <button type="button" className="item-del" title="Удалить столбец" aria-label={`Удалить столбец ${String(c + 2)}`} onClick={remove}>
          <span aria-hidden="true">×</span>
        </button>
      )}
    </span>
  )
}

/** Поля таблицы: ячейка столбца c и первый столбец строки index (0 — шапка). */
function tableFields({ slide, editing, actions }: Readonly<KindProperties>, n: number) {
  const setCell = (index: number, c: number, segs: Segment[]) => {
    const it = slide.items[index]
    if (it) {
      const cells = Array.from({ length: n }, (_, k) => cellsOf(it)[k] ?? [])
      cells[c] = segs
      actions.setItem(index, { cells })
    }
  }
  const cell = (it: Item, index: number, c: number, label: string) => {
    const segs = cellsOf(it)[c] ?? []
    return field(editing, {
      segs,
      label,
      set: next => {
        setCell(index, c, next)
      },
      placeholder: cellPlaceholder(index),
      className: 'tcell',
    })
  }
  const first = (it: Item, index: number, label: string, placeholder: string) =>
    field(editing, {
      label,
      placeholder,
      segs: it.value,
      set: segs => {
        actions.setItem(index, { value: segs })
      },
      className: 'tcell',
    })
  return { cell, first }
}

export function Table(properties: Readonly<KindProperties>) {
  const { slide, editing, actions } = properties
  const [head, ...rows] = slide.items
  if (!head) {
    return false
  }
  const n = Math.max(1, cellsOf(head).length)
  const { cell, first } = tableFields(properties, n)
  return (
    <table className="stable">
      <thead>
        <tr>
          <th scope="col">{first(head, 0, 'Название первого столбца', 'Столбец')}</th>
          {Array.from({ length: n }, (_, c) => (
            <th key={c} scope="col" data-item={`${head.id}-${String(c)}`}>
              {cell(head, 0, c, `Название столбца ${String(c + 2)}`)}
              {editing && <ColumnTools items={slide.items} c={c} actions={actions} />}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((it, r) => (
          <tr key={it.id} data-item={it.id}>
            <th scope="row">{first(it, r + 1, `Строка ${String(r + 1)}`, 'Строка')}</th>
            {Array.from({ length: n }, (_, c) => (
              <td key={c} {...numberCell(cellsOf(it)[c] ?? [])}>
                {cell(it, r + 1, c, `Строка ${String(r + 1)}, столбец ${String(c + 2)}`)}
                {editing && c === n - 1 && <ItemTools slide={slide} i={r + 1} position={r + 1} actions={actions} />}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
