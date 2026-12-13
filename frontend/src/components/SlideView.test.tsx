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
const plainView = (s: Slide) => render(<SlideView slide={s} />).container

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
    expect(removed?.items.map(entry => entry.id)).toEqual(['i0', 'i2'])
  })
})

/** Последняя правка, ушедшая в onChange. */
function lastChange(): Slide {
  const [changed] = EDIT.onChange.mock.calls.at(-1) ?? []
  if (!changed) {
    throw new Error('правок не было')
  }
  return changed
}

function edited(container: HTMLElement, label: string): HTMLElement {
  const box = container.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!box) {
    throw new Error(`нет поля «${label}»`)
  }
  return box
}

describe('SlideView: клавиши в пунктах', () => {
  it('Enter в пункте добавляет следующий, Backspace в пустом — удаляет', () => {
    const { container } = editable('bullets')
    const second = edited(container, 'Пункт 2')
    second.focus()
    second.textContent = 'Второй'
    fireEvent.keyDown(second, { key: 'Enter' })
    expect(lastChange().items).toHaveLength(4)
    const third = edited(container, 'Пункт 3')
    third.textContent = ''
    fireEvent.keyDown(third, { key: 'Backspace' })
    expect(lastChange().items.map(entry => entry.id)).toEqual(['i0', 'i1'])
  })

  it('цифра и подпись KPI правятся отдельно; карточка с цифрой не удаляется Backspace', () => {
    const { container } = editable('kpi')
    const value = edited(container, 'Цифра 1')
    value.textContent = '99'
    fireEvent.blur(value)
    expect(lastChange().items[0]?.value).toEqual([{ text: '99' }])
    const caption = edited(container, 'Подпись к цифре 1')
    caption.textContent = ''
    fireEvent.keyDown(caption, { key: 'Backspace' })
    fireEvent.blur(caption)
    expect(lastChange().items).toHaveLength(3)
  })
})

describe('SlideView: титульные и кегли', () => {
  it('подзаголовок раздела: своя подсказка и правка; без правки пустой не показывается', () => {
    const { container } = editable('section')
    const sub = edited(container, 'Подзаголовок')
    expect(sub.dataset['placeholder']).toBe('Подзаголовок раздела')
    sub.textContent = 'Новый'
    fireEvent.blur(sub)
    expect(lastChange().subtitle).toEqual([{ text: 'Новый' }])
    expect(plainView({ ...sample('title', 1), subtitle: [] }).querySelector('.ssub-box')).toBeNull()
  })

  it('длинный заголовок титульного и тезиса — мельче кегль', () => {
    const long = 'Очень длинный заголовок слайда, который точно не помещается в одну строку макета'
    const title = plainView({ ...sample('title', 0), title: [seg(long)] })
    expect(title.querySelector('.stitle-box')?.className).toBe('stitle-box size-28')
    const statement = plainView({ ...sample('statement', 0), title: [seg(long)] })
    expect(statement.querySelector('.stitle-box')?.className).toBe('stitle-box size-36')
    expect(statement.querySelector('.slide')?.className).toBe('slide k-statement dark')
  })
})

describe('SlideView: масштаб и подгонка текста', () => {
  it('холст масштабируется под ширину, переполненный текст ужимается', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(480)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200)
    const canvas = plainView(sample('bullets', 2)).querySelector<HTMLElement>('.scanvas')
    expect(canvas?.style.transform).toBe('scale(0.5)')
    expect(canvas?.style.getPropertyValue('--unscale')).toBe('2')
    const box = canvas?.querySelector<HTMLElement>('.sbody-box')
    expect(box?.style.getPropertyValue('--fit')).toBe('0.50')
  })
})
