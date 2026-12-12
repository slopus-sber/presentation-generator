// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Target } from '../api/types'
import { item, slide } from '../test/factories'
import { PickHint, TargetLayer } from './TargetLayer'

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
  Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true })
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: vi.fn(), configurable: true, writable: true })
})

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoResize)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 1
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const SLIDE = slide('s1', 'bullets', [item('a', '', 'Первый'), item('b', '', 'Второй')], 'Итоги')

function boxed(element: HTMLElement, left: number, top: number, width: number, height: number) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, top, width, height))
  return element
}

/** Слайд в документе: заголовок и два пункта с рамками на экране. */
function slideRoot(): HTMLElement {
  const host = boxed(document.createElement('div'), 0, 0, 200, 100)
  const root = document.createElement('div')
  const title = boxed(document.createElement('div'), 10, 10, 180, 20)
  title.className = 'stitle-box'
  const a = boxed(document.createElement('div'), 10, 40, 180, 20)
  a.dataset['item'] = 'a'
  const b = boxed(document.createElement('div'), 10, 70, 180, 20)
  b.dataset['item'] = 'b'
  root.append(title, a, b)
  host.append(root)
  document.body.append(host)
  return root
}

function layer(targets: Target[], picking: boolean) {
  const onToggle = vi.fn<(picked: Target[]) => void>()
  const onRemove = vi.fn<(t: Target) => void>()
  const view = render(<TargetLayer root={slideRoot()} slide={SLIDE} targets={targets} picking={picking} onToggle={onToggle} onRemove={onRemove} />)
  return { onToggle, onRemove, container: view.container }
}

const ITEM_A: Target = { slide_id: 's1', part: 'item', item_id: 'a' }
const WHOLE: Target = { slide_id: 's1', part: 'slide' }

describe('TargetLayer', () => {
  it('без выделения и вне режима выделения — ничего', () => {
    const { container } = layer([], false)
    expect(container.innerHTML).toBe('')
  })

  it('рамки выделенного: у слайда целиком — подпись, крестик снимает выделение', () => {
    const { onRemove, container } = layer([ITEM_A, WHOLE, { slide_id: 'other', part: 'title' }], false)
    const boxes = container.querySelectorAll<HTMLElement>('.tg-box')
    expect([...boxes].map(x => x.className)).toEqual(['tg-box whole', 'tg-box'])
    expect(boxes[1]?.style.top).toBe('40px')
    expect(screen.getByText('весь слайд').className).toBe('tg-tag')
    fireEvent.click(screen.getByLabelText('Снять выделение: пункт 1'))
    expect(onRemove).toHaveBeenCalledWith(ITEM_A)
  })

  it('щелчок выбирает элемент под мышью, на пустом месте — весь слайд', () => {
    const { onToggle, container } = layer([], true)
    expect(container.querySelector('.target-layer')?.className).toBe('target-layer picking')
    const catcher = container.querySelector('.tg-catcher')
    if (!catcher) {
      throw new Error('нет слоя для мыши')
    }
    act(() => {
      fireEvent.pointerDown(catcher, { button: 0, clientX: 20, clientY: 45, pointerId: 1 })
      fireEvent.pointerUp(catcher, { clientX: 20, clientY: 45, pointerId: 1 })
    })
    expect(onToggle).toHaveBeenLastCalledWith([ITEM_A])
    act(() => {
      fireEvent.pointerDown(catcher, { button: 0, clientX: 195, clientY: 95, pointerId: 1 })
      fireEvent.pointerUp(catcher, { clientX: 195, clientY: 95, pointerId: 1 })
    })
    expect(onToggle).toHaveBeenLastCalledWith([WHOLE])
    fireEvent.pointerDown(catcher, { button: 2, clientX: 20, clientY: 45, pointerId: 1 })
    fireEvent.pointerUp(catcher, { clientX: 20, clientY: 45, pointerId: 1 })
    expect(onToggle).toHaveBeenCalledTimes(2)
  })

})

describe('TargetLayer: рамка и подсказки', () => {
  it('протяжка рамкой выбирает всё, что она задела; подсветка показывает, что выделится', () => {
    const { onToggle, container } = layer([ITEM_A], true)
    const catcher = container.querySelector('.tg-catcher')
    if (!catcher) {
      throw new Error('нет слоя для мыши')
    }
    act(() => {
      fireEvent.pointerMove(catcher, { clientX: 20, clientY: 45 })
    })
    expect(screen.getByText('Снять: пункт 1')).toBeDefined()
    act(() => {
      fireEvent.pointerDown(catcher, { button: 0, clientX: 5, clientY: 35, pointerId: 1 })
      fireEvent.pointerMove(catcher, { clientX: 150, clientY: 80 })
    })
    expect(container.querySelector('.tg-band')).not.toBeNull()
    act(() => {
      fireEvent.pointerUp(catcher, { clientX: 150, clientY: 80, pointerId: 1 })
    })
    expect(onToggle).toHaveBeenLastCalledWith([ITEM_A, { slide_id: 's1', part: 'item', item_id: 'b' }])
    act(() => {
      fireEvent.pointerDown(catcher, { button: 0, clientX: 5, clientY: 35, pointerId: 1 })
      fireEvent.pointerLeave(catcher)
    })
    expect(container.querySelector('.tg-band')).toBeNull()
  })

  it('подсказка режима выделения и кнопка «Готово»', () => {
    const onDone = vi.fn<() => void>()
    render(<PickHint onDone={onDone} />)
    fireEvent.click(screen.getByText('Готово'))
    expect(onDone).toHaveBeenCalledOnce()
  })
})
