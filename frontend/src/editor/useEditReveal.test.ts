// Copyright (c) 2026 SLOPUS Team
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Deck, RunInfo } from '../api/types'
import { deck, item, slide } from '../test/factories'
import { useAgentView, useEditReveal } from './useEditReveal'

const before = deck([slide('s1', 'bullets', [item('a', '', 'пункт')], 'Старый'), slide('s2', 'bullets', [], 'Второй')])
const after = deck([slide('s1', 'bullets', [item('a', '', 'пункт')], 'Старый'), slide('s2', 'bullets', [], 'Второй слайд')])

function mockMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce, media: query }))
}

beforeEach(() => {
  vi.useFakeTimers()
  mockMotion(false)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

interface Props { change: { at: number; before: Deck } | null; doc: Deck | null }

const renderReveal = (initial: Props) =>
  renderHook(({ change, doc }: Props) => useEditReveal(change, doc), { initialProps: initial })

describe('useEditReveal', () => {
  it('без правки ассистента показа нет', () => {
    const { result } = renderReveal({ change: null, doc: after })
    expect(result.current.frame).toBeUndefined()
  })

  it('показывает изменённый слайд и заканчивает показ', () => {
    const { result } = renderReveal({ change: { at: 1, before }, doc: after })
    expect(result.current.frame?.slideId).toBe('s2')
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(result.current.frame?.typing).toBe(true)
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(result.current.frame).toBeUndefined()
  })

  it('skip прекращает показ', () => {
    const { result } = renderReveal({ change: { at: 1, before }, doc: after })
    act(() => {
      result.current.skip()
    })
    expect(result.current.frame).toBeUndefined()
  })

  it('новая правка документа прекращает показ', () => {
    const { result, rerender } = renderReveal({ change: { at: 1, before }, doc: after })
    expect(result.current.frame).toBeDefined()
    rerender({ change: { at: 1, before }, doc: deck([...after.slides]) })
    expect(result.current.frame).toBeUndefined()
  })

})

describe('useEditReveal: когда показа нет', () => {
  it('без изменений нечего показывать', () => {
    const { result } = renderReveal({ change: { at: 1, before: after }, doc: after })
    expect(result.current.frame).toBeUndefined()
  })

  it('не показывает при отключённой анимации, в скрытой вкладке и во время слайд-шоу', () => {
    mockMotion(true)
    expect(renderReveal({ change: { at: 1, before }, doc: after }).result.current.frame).toBeUndefined()
    mockMotion(false)
    const show = document.createElement('dialog')
    show.className = 'slideshow'
    show.setAttribute('open', '')
    document.body.append(show)
    expect(renderReveal({ change: { at: 2, before }, doc: after }).result.current.frame).toBeUndefined()
    show.remove()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    expect(renderReveal({ change: { at: 3, before }, doc: after }).result.current.frame).toBeUndefined()
  })

  it('вкладку скрыли во время показа — показ заканчивается', () => {
    const { result } = renderReveal({ change: { at: 1, before }, doc: after })
    expect(result.current.frame).toBeDefined()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(result.current.frame).toBeUndefined()
  })
})

const run = (kind: RunInfo['kind']): RunInfo => ({ run_id: 'r', kind, status: 'running', stage: 0, message: '' })

describe('useAgentView', () => {
  it('открывает показываемый слайд и думает, пока правка не пришла', () => {
    const setCurrent = vi.fn<(index: number) => void>()
    const { result } = renderHook(() => useAgentView({ aiChange: { at: 1, before }, deck: after, run: null }, after.slides, setCurrent))
    expect(setCurrent).toHaveBeenCalledWith(1)
    expect(result.current.thinking).toBe(false)
    const waiting = renderHook(() => useAgentView({ aiChange: null, deck: after, run: run('edit') }, after.slides, setCurrent))
    expect(waiting.result.current.thinking).toBe(true)
  })

  it('select прекращает показ и открывает выбранный слайд', () => {
    const setCurrent = vi.fn<(index: number) => void>()
    const { result } = renderHook(() => useAgentView({ aiChange: { at: 1, before }, deck: after, run: run('generate') }, after.slides, setCurrent))
    act(() => {
      result.current.select(0)
    })
    expect(setCurrent).toHaveBeenLastCalledWith(0)
    expect(result.current.frame).toBeUndefined()
  })
})
