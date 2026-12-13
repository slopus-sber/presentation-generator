// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Slide, Target } from '../api/types'
import { slide } from '../test/factories'
import { useTargetedSend, useTargets } from './useTargets'

const SLIDES = [slide('s1'), slide('s2')]
const TITLE: Target = { slide_id: 's1', part: 'title' }
const OTHER: Target = { slide_id: 's2', part: 'title' }

function targets(slides: Slide[] = SLIDES) {
  const onPicked = vi.fn<() => void>()
  const hook = renderHook(({ list }) => useTargets(list, onPicked), { initialProps: { list: slides } })
  return { onPicked, hook }
}

afterEach(() => {
  cleanup()
})

describe('useTargets: выделение', () => {
  it('новое выделение зовёт onPicked, повторное снимает без него', () => {
    const { onPicked, hook } = targets()
    act(() => {
      hook.result.current.toggle([TITLE])
    })
    expect(hook.result.current.targets).toEqual([TITLE])
    expect(onPicked).toHaveBeenCalledOnce()
    act(() => {
      hook.result.current.toggle([TITLE])
    })
    expect(hook.result.current.targets).toEqual([])
    expect(onPicked).toHaveBeenCalledOnce()
  })

  it('remove снимает один элемент, clear — все', () => {
    const { hook } = targets()
    act(() => {
      hook.result.current.toggle([TITLE, OTHER])
    })
    act(() => {
      hook.result.current.remove(TITLE)
    })
    expect(hook.result.current.targets).toEqual([OTHER])
    act(() => {
      hook.result.current.clear()
    })
    expect(hook.result.current.targets).toEqual([])
  })

  it('выделение с удалённого слайда снимается', () => {
    const { hook } = targets()
    act(() => {
      hook.result.current.toggle([TITLE, OTHER])
    })
    hook.rerender({ list: [SLIDES[1] ?? slide('s2')] })
    expect(hook.result.current.targets).toEqual([OTHER])
  })
})

describe('useTargets: режим выделения', () => {
  it('переключается и выключается по Esc', () => {
    const { hook } = targets()
    act(() => {
      hook.result.current.togglePicking()
    })
    expect(hook.result.current.picking).toBe(true)
    act(() => {
      fireEvent.keyDown(globalThis.window, { key: 'Enter' })
    })
    expect(hook.result.current.picking).toBe(true)
    act(() => {
      fireEvent.keyDown(globalThis.window, { key: 'Escape' })
    })
    expect(hook.result.current.picking).toBe(false)
  })

  it('Esc вне режима выделения ничего не меняет', () => {
    const { hook } = targets()
    act(() => {
      fireEvent.keyDown(globalThis.window, { key: 'Escape' })
    })
    expect(hook.result.current.picking).toBe(false)
  })
})

describe('useTargetedSend', () => {
  it('отправляет выделение с просьбой и после успеха снимает его', async () => {
    const sendText = vi.fn<(text: string, list: Target[]) => Promise<boolean>>().mockResolvedValue(true)
    const { result } = renderHook(() => useTargetedSend(SLIDES, vi.fn<() => void>(), sendText))
    act(() => {
      result.current.sel.toggle([TITLE])
      result.current.sel.togglePicking()
    })
    let sent = false
    await act(async () => {
      sent = await result.current.send('сократи')
    })
    expect(sent).toBe(true)
    expect(sendText).toHaveBeenCalledWith('сократи', [TITLE])
    expect(result.current.sel.targets).toEqual([])
    expect(result.current.sel.picking).toBe(false)
  })

  it('при неудаче выделение остаётся', async () => {
    const sendText = vi.fn<(text: string, list: Target[]) => Promise<boolean>>().mockResolvedValue(false)
    const { result } = renderHook(() => useTargetedSend(SLIDES, vi.fn<() => void>(), sendText))
    act(() => {
      result.current.sel.toggle([TITLE])
    })
    await act(async () => {
      await result.current.send('сократи')
    })
    expect(result.current.sel.targets).toEqual([TITLE])
  })
})
