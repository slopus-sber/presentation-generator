// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CheckEntry } from '../api/types'
import { deck, slide } from '../test/factories'
import { later } from '../test/later'
import { initial } from './editorState'
import { useCheck } from './useCheck'

function entry(over: Partial<CheckEntry>): CheckEntry {
  return { slide_id: 's1', slide: 1, item_id: null, part: 'title', cell: null, start: 0, end: 2, kind: 'number', text: '12', ok: true, note: '', quote: '', ...over }
}

const DECK = deck([slide('s1', 'bullets', [], '12 школ')])
const WRONG = entry({ ok: false })
const STATE = { ...initial, deck: DECK, check: { revision: 1, has_report: true, enabled: true, entries: [entry({}), WRONG, entry({ text: '99' })] } }

function checked() {
  const setChatOpen = vi.fn<(open: boolean) => void>()
  const setCheck = vi.fn<(enabled: boolean) => Promise<void>>(async () => {})
  const hook = renderHook(() => useCheck(STATE, setChatOpen, setCheck))
  return { setChatOpen, setCheck, hook }
}

afterEach(() => {
  cleanup()
})

describe('useCheck', () => {
  it('берёт только записи, совпавшие с текстом, и считает неподтверждённые', () => {
    const { result } = checked().hook
    expect(result.current.entries).toHaveLength(2)
    expect(result.current.flagged).toBe(1)
    expect(result.current.unconfirmed.get('s1')).toEqual([WRONG])
  })

  it('открытие отчёта на записи закрывает чат и подсвечивает её', () => {
    const { setChatOpen, hook } = checked()
    act(() => {
      hook.result.current.show(WRONG)
    })
    expect(hook.result.current.open).toBe(true)
    expect(hook.result.current.focus).toBe('s1::title::0')
    expect(setChatOpen).toHaveBeenCalledWith(false)
  })

  it('кнопка переключает отчёт целиком; закрытие возвращает фокус на кнопку', () => {
    const button = document.createElement('button')
    button.id = 'check-toggle'
    document.body.append(button)
    const { result } = checked().hook
    act(() => {
      result.current.toggle()
    })
    expect([result.current.open, result.current.focus]).toEqual([true, null])
    act(() => {
      result.current.toggle()
    })
    expect(result.current.open).toBe(false)
    act(() => {
      result.current.show(WRONG)
    })
    act(() => {
      result.current.close()
    })
    expect(result.current.open).toBe(false)
    expect(document.activeElement).toBe(button)
    act(() => {
      result.current.show(WRONG)
      result.current.hide()
    })
    expect(result.current.open).toBe(false)
    button.remove()
  })
})

describe('useCheck: переключатель', () => {
  it('переключает проверку и показывает, что запрос идёт', async () => {
    const { setCheck, hook } = checked()
    expect(hook.result.current.enabled).toBe(true)
    const reply = later(null)
    setCheck.mockImplementationOnce(async () => {
      await reply.promise
    })
    let pending: Promise<void> = Promise.resolve()
    act(() => {
      pending = hook.result.current.setEnabled(false)
    })
    expect(setCheck).toHaveBeenCalledWith(false)
    expect(hook.result.current.switching).toBe(true)
    await act(async () => {
      reply.release()
      await pending
    })
    expect(hook.result.current.switching).toBe(false)
  })
})
