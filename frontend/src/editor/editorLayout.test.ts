// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import type { RunInfo, Slide } from '../api/types'
import { deck, slide } from '../test/factories'
import { canUndoAi, editorView, useOpenSlide } from './editorLayout'
import { initial } from './editorState'

const [A, B, C, D] = ['a', 'b', 'c', 'd'].map(id => slide(id))
const ABC = [A, B, C].filter(value => present(value))

function present(value: Slide | undefined): value is Slide {
  return value !== undefined
}

function list(...slides: (Slide | undefined)[]): Slide[] {
  return slides.filter(value => present(value))
}

const step = (label: string) => ({ ops: [], inverse: [], label })

function opened(start: Slide[], index: number) {
  const hook = renderHook(({ slides }) => useOpenSlide(slides), { initialProps: { slides: start } })
  act(() => {
    hook.result.current.select(index)
  })
  return hook
}

afterEach(() => {
  cleanup()
})

describe('useOpenSlide', () => {
  it('открывает выбранный слайд, номер не выходит за край', () => {
    const { result, rerender } = opened(ABC, 2)
    expect(result.current.index).toBe(2)
    rerender({ slides: list(A) })
    expect(result.current.index).toBe(0)
  })

  it('чужая вставка или удаление выше не сдвигает открытый слайд', () => {
    const { result, rerender } = opened(ABC, 1)
    rerender({ slides: list(D, A, B, C) })
    expect(result.current.index).toBe(2)
    rerender({ slides: list(B, C) })
    expect(result.current.index).toBe(0)
  })

  it('открытый слайд пропал (отменили дублирование) — открывается предыдущий', () => {
    const { result, rerender } = opened(list(A, B, D, C), 2)
    rerender({ slides: ABC })
    expect(result.current.index).toBe(1)
  })

  it('явный выбор вместе с правкой открывает выбранный номер', () => {
    const { result, rerender } = opened(ABC, 0)
    act(() => {
      result.current.select(1)
      rerender({ slides: list(A, D, B, C) })
    })
    expect(result.current.index).toBe(1)
  })

  it('до загрузки презентации номер 0', () => {
    const { result, rerender } = renderHook(({ slides }) => useOpenSlide(slides), { initialProps: { slides: list() } })
    expect(result.current.index).toBe(0)
    rerender({ slides: ABC })
    expect(result.current.index).toBe(0)
  })
})

describe('editorView', () => {
  const ready = { ...initial, deck: deck(ABC) }
  const run: RunInfo = { run_id: 'r', kind: 'edit', status: 'running', stage: 0, message: '' }

  it('презентация с открытым чатом', () => {
    const view = editorView({ ...ready, run }, { show: false, entered: true }, false, { chat: true, check: false })
    expect(view).toEqual({ showDeck: true, toolbar: true, idle: false, aiStrip: true, pageClass: 'page editor with-chat editor-enter', bodyClass: 'ebody' })
  })

  it('отчёт проверки занимает место справа только рядом со слайдами', () => {
    expect(editorView(ready, { show: false, entered: false }, true, { chat: false, check: true }).pageClass).toBe('page editor with-chat')
    expect(editorView(initial, { show: false, entered: false }, false, { chat: false, check: true })).toEqual({
      showDeck: false,
      toolbar: false,
      idle: true,
      aiStrip: false,
      pageClass: 'page editor',
      bodyClass: 'ebody no-deck',
    })
  })

  it('отменить из чата можно только правку ассистента', () => {
    expect(canUndoAi({ ...ready, undo: [step('правка ассистента')] })).toBe(true)
    expect(canUndoAi({ ...ready, undo: [step('правка ассистента'), step('заметки')] })).toBe(false)
    expect(canUndoAi(ready)).toBe(false)
  })

  it('во время живой генерации показывает её, а не заглушку', () => {
    const view = editorView(ready, { show: true, entered: false }, false, { chat: false, check: false })
    expect([view.showDeck, view.idle]).toEqual([false, false])
  })
})
