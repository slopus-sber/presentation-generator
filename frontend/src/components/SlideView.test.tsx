// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Slide, SlideKind } from '../api/types'
import { item, seg, slide } from '../test/factories'
import { SlideView } from './SlideView'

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
  EDIT.onChange.mockClear()
})

const KINDS: SlideKind[] = [
  'title', 'section', 'bullets', 'kpi', 'statement', 'closing', 'chart', 'pie', 'progress', 'compare', 'timeline',
  'process', 'cards', 'focus', 'columns', 'table', 'line', 'checklist', 'chevrons', 'blocks', 'insights', 'quote',
]

const VALUES = ['72,6 %', '18,4 %', '5 %', '1 240', '3,5 млн', '9']

/** Слайд вида kind с n пунктами: цифры с единицами, подписи, ячейки таблицы, пояснения у смешанных видов. */
function sample(kind: SlideKind, n: number): Slide {
  const items = Array.from({ length: n }, (_, index) => {
    const value = kind === 'timeline' ? String(2020 + index) : (VALUES[index] ?? String(index))
    return item(`i${String(index)}`, value, `Подпись пункта ${String(index + 1)}`, ['12', `Ячейка ${String(index)}`])
  })
  if (kind === 'blocks' || kind === 'insights') {
    items.push(item('note', '', 'Пояснение без цифры'))
  }
  return { ...slide(`${kind}-${String(n)}`, kind, items, 'Итоги работы за 2025 год'), subtitle: [seg('Подзаголовок')], notes: 'Заметки' }
}

const html = (s: Slide) => render(<SlideView slide={s} n={3} />).container.innerHTML

describe('SlideView: просмотр', () => {
  // Снимок фиксирует разметку всех видов: при рефакторинге компонентов она не должна меняться.
  it.each(KINDS)('%s', (kind) => {
    expect([2, 4].map(n => html(sample(kind, n)))).toMatchSnapshot()
  })

  it('пустой слайд и слайд без номера', () => {
    expect(html(slide('e', 'bullets', [], ''))).toMatchSnapshot()
    expect(render(<SlideView slide={sample('title', 0)} />).container.innerHTML).toMatchSnapshot()
  })
})

// Правки редактируемого слайда: один объект на файл, вызовы очищаются после каждого теста.
const EDIT = { onChange: vi.fn<(s: Slide) => void>() }

/** Редактируемый слайд: правки уходят в EDIT.onChange. */
function editable(kind: SlideKind, n = 3) {
  const view = render(<SlideView slide={sample(kind, n)} n={2} edit={EDIT} />)
  return { onChange: EDIT.onChange, container: view.container, getByLabelText: view.getByLabelText }
}

describe('SlideView: правка', () => {
  it.each(['bullets', 'kpi', 'table', 'blocks', 'chart', 'quote'] as const)('%s: поля правки и кнопки пунктов', (kind) => {
    expect(editable(kind).container.innerHTML).toMatchSnapshot()
  })

  it('правка заголовка уходит в onChange', () => {
    const { onChange, container } = editable('bullets')
    const title = container.querySelector<HTMLElement>('.stitle')
    expect(title).not.toBeNull()
    if (title) {
      title.textContent = 'Новый заголовок'
      fireEvent.blur(title)
    }
    expect(onChange).toHaveBeenCalled()
    const [changed] = onChange.mock.calls.at(-1) ?? []
    expect(changed?.title.map(x => x.text).join('')).toBe('Новый заголовок')
  })
})

describe('SlideView: пункты', () => {
  it('кнопки «добавить» и «удалить» меняют пункты', () => {
    const { onChange, getByLabelText } = editable('bullets')
    fireEvent.click(getByLabelText('Добавить пункт после номера 1'))
    const [added] = onChange.mock.calls.at(-1) ?? []
    expect(added?.items).toHaveLength(4)
    fireEvent.click(getByLabelText('Удалить пункт 2'))
    const [removed] = onChange.mock.calls.at(-1) ?? []
    expect(removed?.items.map(i => i.id)).toEqual(['i0', 'i2'])
  })
})
