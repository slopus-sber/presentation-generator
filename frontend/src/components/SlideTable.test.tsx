// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Item, Slide } from '../api/types'
import { item, slide } from '../test/factories'
import { itemActions } from './slideParts'
import { Table } from './SlideTable'

const EDIT = { onChange: vi.fn<(s: Slide) => void>() }

function table(rows: Item[]): Slide {
  return slide('t', 'table', [item('h', 'Показатель', '', ['2024', '2025']), ...rows])
}

const ROWS = [item('r1', 'Школы', '', ['12', 'нет данных']), item('r2', 'Сады', '', ['7', '9'])]

function show(s: Slide, editing = true) {
  return render(<Table slide={s} editing={editing} actions={itemActions(s, EDIT)} />).container
}

function lastChange(): Slide {
  const [changed] = EDIT.onChange.mock.calls.at(-1) ?? []
  if (!changed) {
    throw new Error('правок не было')
  }
  return changed
}

const cellTexts = (s: Slide) => s.items.map(x => (x.cells ?? []).map(c => c.map(t => t.text).join('')))

afterEach(() => {
  cleanup()
  EDIT.onChange.mockClear()
})

describe('Table: просмотр', () => {
  it('шапка, строки и числовые ячейки по правому краю', () => {
    const container = show(table(ROWS), false)
    expect([...container.querySelectorAll('thead th')].map(x => x.textContent)).toEqual(['Показатель', '2024', '2025'])
    expect([...container.querySelectorAll('tbody td')].map(x => x.className)).toEqual(['num', '', 'num', 'num'])
    expect(container.querySelector('.item-tools')).toBeNull()
  })

  it('без шапки таблицы нет', () => {
    expect(show(slide('t', 'table', []), false).innerHTML).toBe('')
  })
})

describe('Table: правка', () => {
  it('правка ячейки меняет только её, пропущенные ячейки строки дополняются пустыми', () => {
    const container = show(table([item('r1', 'Школы', '', ['12'])]))
    const box = container.querySelector<HTMLElement>('[aria-label="Строка 1, столбец 3"]')
    if (!box) {
      throw new Error('нет ячейки')
    }
    box.textContent = '15'
    fireEvent.blur(box)
    expect(cellTexts(lastChange())[1]).toEqual(['12', '15'])
  })

  it('столбец добавляется справа и удаляется во всех строках', () => {
    show(table(ROWS))
    fireEvent.click(screen.getByLabelText('Добавить столбец после 2-го'))
    expect(cellTexts(lastChange())).toEqual([['2024', '', '2025'], ['12', '', 'нет данных'], ['7', '', '9']])
    fireEvent.click(screen.getByLabelText('Удалить столбец 3'))
    expect(cellTexts(lastChange())).toEqual([['2024'], ['12'], ['7']])
  })

  it('на пределе столбцов «+» нет, у единственного столбца нет «×»', () => {
    const wide = slide('w', 'table', [item('h', 'A', '', ['1', '2', '3', '4']), item('r', 'B', '', ['1', '2', '3', '4'])])
    show(wide)
    expect(screen.queryByLabelText(/^Добавить столбец/u)).toBeNull()
    cleanup()
    show(slide('n', 'table', [item('h', 'A', '', ['1']), item('r', 'B', '', ['2'])]))
    expect(screen.queryByLabelText(/^Удалить столбец/u)).toBeNull()
  })

  it('подсказки: в шапке — «Столбец», в строках — прочерк', () => {
    const container = show(table([item('r1', '', '', ['', ''])]))
    expect(container.querySelector<HTMLElement>('[aria-label="Название столбца 2"]')?.dataset['placeholder']).toBe('Столбец')
    expect(container.querySelector<HTMLElement>('[aria-label="Строка 1, столбец 2"]')?.dataset['placeholder']).toBe('—')
  })
})
