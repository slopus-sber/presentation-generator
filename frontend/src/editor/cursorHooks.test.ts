// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useCursorLayout, useLocalCursor } from './cursorHooks'
import { CursorHub, type RemoteCursor } from './cursorHub'

class NoResize {
  observe() {
    // размеров в jsdom нет
  }
  disconnect() {
    // размеров в jsdom нет
  }
}

/** Слайд 200×100 с двумя полями текста. */
function stage(): HTMLElement {
  const box = document.createElement('div')
  box.innerHTML = '<div data-f="">Заголовок</div><div data-f="">Пункт</div>'
  document.body.append(box)
  vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100))
  return box
}

function remote(extra: Partial<RemoteCursor>): RemoteCursor {
  return { conn: 'c2', principal: 'u2', name: 'Борис', slide: 's1', x: null, y: null, field: null, sel: null, ...extra }
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoResize)
  Object.defineProperty(Range.prototype, 'getClientRects', { value: () => [], configurable: true })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('useLocalCursor', () => {
  it('сообщает слайд, указатель в долях слайда и уход указателя', () => {
    const hub = new CursorHub()
    const update = vi.spyOn(hub, 'update')
    const box = stage()
    renderHook(() => {
      useLocalCursor(hub, 's1', box)
    })
    expect(update).toHaveBeenCalledWith({ slide: 's1', field: null, sel: null })
    box.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 25 }))
    expect(update).toHaveBeenLastCalledWith({ x: 0.25, y: 0.25 })
    box.dispatchEvent(new MouseEvent('pointerleave'))
    expect(update).toHaveBeenLastCalledWith({ x: null, y: null })
  })

  it('скрытая вкладка прячет всё; без слайда слушать нечего', () => {
    const hub = new CursorHub()
    const update = vi.spyOn(hub, 'update')
    const box = stage()
    const { unmount } = renderHook(() => {
      useLocalCursor(hub, 's1', box)
    })
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(update).toHaveBeenLastCalledWith({ x: null, y: null, field: null, sel: null })
    unmount()
    update.mockClear()
    box.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: 10 }))
    expect(update).not.toHaveBeenCalled()
    renderHook(() => {
      useLocalCursor(hub, null, null)
    })
    expect(update).toHaveBeenCalledTimes(1)
  })
})

describe('useCursorLayout', () => {
  it('указатель и выделение участника на том же слайде', () => {
    const hub = new CursorHub()
    const box = stage()
    const { result } = renderHook(() => useCursorLayout(hub, 's1', box))
    act(() => {
      hub.receive(remote({ x: 0.5, y: 0.25, field: 1, sel: [0, 0] }))
    })
    const [one] = result.current
    expect(one?.name).toBe('Борис')
    expect(one?.pointer).toMatchObject({ left: '50%', top: '25%' })
    expect(one?.field).toMatchObject({ left: 0, top: 0 })
    expect(one?.marks).toHaveLength(1)
    expect(one?.marks[0]?.caret).toBe(true)
  })

  it('вне поля и вне слайда — без рамки и указателя; другой слайд не показывается', () => {
    const hub = new CursorHub()
    const box = stage()
    const { result } = renderHook(() => useCursorLayout(hub, 's1', box))
    act(() => {
      hub.receive(remote({}))
      hub.receive(remote({ conn: 'c3', slide: 's2', x: 0.1, y: 0.1 }))
    })
    expect(result.current).toEqual([{ conn: 'c2', name: 'Борис', marks: [] }])
  })
})
