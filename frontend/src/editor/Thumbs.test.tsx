// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { CheckEntry } from '../api/types'
import { slide } from '../test/factories'
import { CursorHub } from './cursorHub'
import { Thumbs } from './Thumbs'

class NoResize {
  observe() {
    // размеров в jsdom нет
  }
  unobserve() {
    // размеров в jsdom нет
  }
  disconnect() {
    // размеров в jsdom нет
  }
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', NoResize)
  Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true })
})

afterEach(() => {
  cleanup()
})

const SLIDES = [slide('a', 'title', [], 'Первый'), slide('b', 'bullets', [], 'Второй'), slide('c', 'bullets', [], 'Третий')]
const NONE = new Map<string, CheckEntry[]>()
const entry = (slideId: string): CheckEntry => ({ slide_id: slideId, slide: 2, item_id: null, part: 'title', cell: null, start: 0, end: 1, kind: 'number', text: '5', ok: false, note: '', quote: '' })
const FLAGGED = new Map([['b', [entry('b'), entry('b')]]])

/** Элемент списка по номеру; нет — тест падает с понятной ошибкой. */
function at(list: HTMLElement[], index: number): HTMLElement {
  const element = list[index]
  if (!element) {
    throw new Error(`Нет элемента ${String(index)}`)
  }
  return element
}

function setup(props: { current?: number; move?: boolean; flash?: string | null; unconfirmed?: Map<string, CheckEntry[]>; hub?: CursorHub } = {}) {
  const onSelect = vi.fn<(index: number) => void>()
  const onMove = vi.fn<(id: string, to: number) => void>()
  render(
    <Thumbs
      slides={SLIDES}
      current={props.current ?? 0}
      onSelect={onSelect}
      onMove={props.move === false ? undefined : onMove}
      flash={props.flash ?? null}
      cursors={props.hub ?? new CursorHub()}
      unconfirmed={props.unconfirmed ?? NONE}
    />,
  )
  return { onSelect, onMove, buttons: screen.getAllByRole('button') }
}

describe('Thumbs', () => {
  it('текущий слайд отмечен, клик выбирает слайд', () => {
    const { onSelect, buttons } = setup({ current: 1, flash: 'c' })
    expect(buttons[1]?.getAttribute('aria-current')).toBe('true')
    expect(buttons[1]?.className).toBe('thumb on')
    expect(buttons[2]?.className).toBe('thumb flash')
    expect(buttons[0]?.closest('li')?.className).toBe('')
    expect(buttons[1]?.closest('li')?.className).toBe('on')
    fireEvent.click(at(buttons, 2))
    expect(onSelect).toHaveBeenCalledWith(2)
  })

  it('стрелки выбирают соседний слайд в пределах списка', () => {
    const { onSelect, buttons } = setup({ current: 0 })
    fireEvent.keyDown(at(buttons, 0), { key: 'ArrowDown' })
    fireEvent.keyDown(at(buttons, 0), { key: 'ArrowUp' })
    fireEvent.keyDown(at(buttons, 0), { key: 'Enter' })
    expect(onSelect.mock.calls).toEqual([[1], [0]])
  })

  it('перетаскивание переставляет слайд; на своё место — ничего', () => {
    const { onMove, buttons } = setup()
    const [first, second, third] = [at(buttons, 0), at(buttons, 1), at(buttons, 2)]
    fireEvent.dragStart(first)
    fireEvent.dragOver(third)
    expect(third.closest('li')?.className).toBe('drop-target')
    fireEvent.drop(third)
    expect(onMove).toHaveBeenCalledWith('a', 1)
    fireEvent.dragStart(second)
    fireEvent.drop(second)
    fireEvent.dragStart(third)
    fireEvent.drop(first)
    expect(onMove.mock.calls).toEqual([['a', 1], ['c', 0]])
    fireEvent.dragOver(first)
    expect(first.closest('li')?.className).toBe('on')
  })

})

describe('Thumbs: подсказки и отметки', () => {
  it('без onMove перетаскивание выключено', () => {
    const { buttons } = setup({ move: false })
    expect(buttons[0]?.getAttribute('draggable')).toBe('false')
    expect(buttons[0]?.getAttribute('title')).toBeNull()
  })

  it('с onMove — подсказка про перетаскивание', () => {
    const { buttons } = setup()
    expect(buttons[0]?.getAttribute('draggable')).toBe('true')
    expect(buttons[0]?.getAttribute('title')).toBe('Перетащите, чтобы поменять порядок слайдов')
  })

  it('неподтверждённые значения: счётчик и подпись для экранного диктора', () => {
    setup({ unconfirmed: FLAGGED })
    expect(screen.getByLabelText('Слайд 2, не подтверждено: 2')).toBeDefined()
    expect(screen.getByLabelText('Слайд 1')).toBeDefined()
    expect(screen.getByTitle('Не подтверждено докладом: 2').textContent).toBe('2')
  })

  it('соавторы на слайде — по кружку на человека', () => {
    const hub = new CursorHub()
    setup({ hub })
    act(() => {
      hub.receive({ conn: 'c1', principal: 'p1', name: 'анна', slide: 'b', x: null, y: null, field: null, sel: null })
      hub.receive({ conn: 'c2', principal: 'p1', name: 'анна', slide: 'b', x: null, y: null, field: null, sel: null })
      hub.receive({ conn: 'c3', principal: 'p2', name: 'Борис', slide: 'b', x: null, y: null, field: null, sel: null })
    })
    const viewers = screen.getByTitle('Здесь: анна, Борис')
    expect([...viewers.children].map(x => x.textContent)).toEqual(['А', 'Б'])
  })
})
