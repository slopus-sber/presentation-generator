// Copyright (c) 2026 SLOPUS Team
import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Slide } from '../api/types'
import { item, seg, slide } from '../test/factories'
import { field, itemActions, itemFields, plainLength } from './slideParts'

let changes: Slide[] = []
const edit = {
  onChange: (next: Slide) => {
    changes.push(next)
  },
}

function last(): Slide {
  const next = changes.at(-1)
  if (!next) {
    throw new Error('правок не было')
  }
  return next
}

const texts = (s: Slide) => s.items.map(x => x.text.map(t => t.text).join(''))

beforeEach(() => {
  changes = []
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('itemActions: правка пунктов', () => {
  const bullets = slide('s1', 'bullets', [item('a', '', 'Первый'), item('b', '', 'Второй')])

  it('setItem меняет только свой пункт; несуществующий — без правки', () => {
    const actions = itemActions(bullets, edit)
    actions.setItem(1, { text: [seg('Новый')] })
    expect(texts(last())).toEqual(['Первый', 'Новый'])
    actions.setItem(5, { text: [seg('мимо')] })
    expect(changes).toHaveLength(1)
  })

  it('addItemAfter сохраняет текст и добавляет пустой пункт; на пределе — только сохраняет', () => {
    itemActions(bullets, edit).addItemAfter(0, [seg('Первый!')])
    expect(texts(last())).toEqual(['Первый!', '', 'Второй'])
    const full = slide('s2', 'bullets', ['a', 'b', 'c', 'd', 'e'].map(id => item(id, '', id)))
    itemActions(full, edit).addItemAfter(4, [seg('E')])
    expect(texts(last())).toEqual(['a', 'b', 'c', 'd', 'E'])
  })

  it('insertAfter и removeItem держат пределы вида', () => {
    itemActions(bullets, edit).insertAfter(0)
    expect(last().items).toHaveLength(3)
    itemActions(bullets, edit).removeItem(1)
    expect(texts(last())).toEqual(['Первый'])
    itemActions(slide('s3', 'bullets', [item('a')]), edit).removeItem(0)
    expect(changes).toHaveLength(2)
  })

  it('новая строка таблицы — с пустыми ячейками по числу столбцов', () => {
    const table = slide('t', 'table', [item('h', '', '', ['A', 'B']), item('r1', '', '', ['1', '2']), item('r2', '', '', ['3', '4'])])
    itemActions(table, edit).insertAfter(2)
    expect(last().items[3]?.cells).toEqual([[], []])
  })

  it('без режима правки ничего не меняется', () => {
    const actions = itemActions(bullets)
    actions.setItems([])
    actions.setItem(0, { text: [] })
    actions.addItemAfter(0, [])
    actions.insertAfter(0)
    actions.removeItem(1)
    expect(changes).toEqual([])
  })
})

function shown(node: ReactNode) {
  return render(<div>{node}</div>).container
}

describe('field и itemFields', () => {
  it('без правки — просто текст с классом поля', () => {
    const container = shown(field(false, { segs: [seg('Итоги')], set: vi.fn<(value: unknown) => void>(), label: 'Заголовок', placeholder: '—', className: 'stitle' }))
    const box = container.querySelector('.stitle')
    expect(box?.textContent).toBe('Итоги')
    expect(box instanceof HTMLElement && box.dataset['f']).toBe('')
  })

  it('при правке — поле с подписью по номеру пункта', () => {
    const actions = itemActions(slide('s', 'kpi', [item('a', '5', 'школ'), item('b', '7', 'детсадов')]), edit)
    const { value, caption } = itemFields(true, actions)
    const one = item('a', '5', 'школ')
    const container = shown(
      <>
        {value(one, 0, { label: 'Цифра', placeholder: '0', className: 'kval' })}
        {caption(one, 0, { label: 'Подпись', placeholder: 'подпись', className: 'cap', enter: true })}
      </>,
    )
    expect(container.querySelector('b[aria-label="Цифра 1"]')).toBeTruthy()
    expect(container.querySelector('[aria-label="Подпись 1"]')).toBeTruthy()
  })

  it('plainLength — длина текста без пробелов по краям', () => {
    expect(plainLength([seg('  да ')])).toBe(2)
    expect(plainLength([])).toBe(0)
  })
})
