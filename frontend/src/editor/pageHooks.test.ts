// Copyright (c) 2026 SLOPUS Team
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatMessage, DraftDeck, Project, RunInfo } from '../api/types'
import { deck, slide } from '../test/factories'
import { initial, type EditorState } from './editorState'
import { useAiFlash, useChatOpen, useDeleteUndo, useLiveGeneration, useUndoKeys } from './pageHooks'

function mockWidth(wide: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query }))
}

beforeEach(() => {
  localStorage.clear()
  mockWidth(true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('useChatOpen', () => {
  it('на широком экране по умолчанию открыт, на узком — свёрнут', () => {
    expect(renderHook(() => useChatOpen()).result.current[0]).toBe(true)
    mockWidth(false)
    expect(renderHook(() => useChatOpen()).result.current[0]).toBe(false)
  })

  it('запоминает выбор пользователя', () => {
    const { result } = renderHook(() => useChatOpen())
    act(() => {
      result.current[1](false)
    })
    expect(result.current[0]).toBe(false)
    expect(localStorage.getItem('pg.chat.open')).toBe('0')
    expect(renderHook(() => useChatOpen()).result.current[0]).toBe(false)
    act(() => {
      result.current[1](true)
    })
    expect(localStorage.getItem('pg.chat.open')).toBe('1')
  })

  it('сохранённое «открыт» на узком экране не открывает чат поверх слайда', () => {
    localStorage.setItem('pg.chat.open', '1')
    mockWidth(false)
    expect(renderHook(() => useChatOpen()).result.current[0]).toBe(false)
  })
})

const press = (init: KeyboardEventInit, target: EventTarget = globalThis) => {
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
}
const noop = () => {
  // действие в тесте не нужно
}

describe('useUndoKeys', () => {
  it('Ctrl+Z — отмена, Ctrl+Shift+Z и Ctrl+Y — повтор', () => {
    const undo = vi.fn<() => void>()
    const redo = vi.fn<() => void>()
    renderHook(() => {
      useUndoKeys(undo, redo, false)
    })
    press({ code: 'KeyZ', ctrlKey: true })
    press({ code: 'KeyZ', ctrlKey: true, shiftKey: true })
    press({ code: 'KeyY', metaKey: true })
    press({ code: 'KeyX', ctrlKey: true })
    press({ code: 'KeyZ' })
    expect(undo).toHaveBeenCalledOnce()
    expect(redo).toHaveBeenCalledTimes(2)
  })

  it('в полях ввода, диалогах и в режиме просмотра не срабатывает', () => {
    const undo = vi.fn<() => void>()
    const { rerender } = renderHook(({ readOnly }: { readOnly: boolean }) => {
      useUndoKeys(undo, noop, readOnly)
    }, { initialProps: { readOnly: false } })
    const input = document.createElement('input')
    const dialog = document.createElement('dialog')
    const inDialog = document.createElement('button')
    dialog.append(inDialog)
    document.body.append(input, dialog)
    press({ code: 'KeyZ', ctrlKey: true }, input)
    press({ code: 'KeyZ', ctrlKey: true }, inDialog)
    rerender({ readOnly: true })
    press({ code: 'KeyZ', ctrlKey: true })
    expect(undo).not.toHaveBeenCalled()
  })
})

describe('useAiFlash', () => {
  const slides = [slide('a'), slide('b')]

  it('после правки открывает изменённый слайд и подсвечивает миниатюру', () => {
    vi.useFakeTimers()
    const setCurrent = vi.fn<(index: number) => void>()
    const { result } = renderHook(() => useAiFlash({ slideId: 'b', at: 1 }, slides, setCurrent))
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(setCurrent).toHaveBeenCalledWith(1)
    expect(result.current.flash).toBe('b')
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(result.current.flash).toBeNull()
    expect(result.current.showAi).toBeDefined()
  })

  it('пока человек печатает — только подсветка; без правки — ничего', () => {
    vi.useFakeTimers()
    const input = document.createElement('textarea')
    document.body.append(input)
    input.focus()
    const setCurrent = vi.fn<(index: number) => void>()
    const { result } = renderHook(() => useAiFlash({ slideId: 'a', at: 2 }, slides, setCurrent))
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(setCurrent).not.toHaveBeenCalled()
    expect(result.current.flash).toBe('a')
    const none = renderHook(() => useAiFlash(null, slides, setCurrent))
    expect(none.result.current.showAi).toBeUndefined()
    const unknown = renderHook(() => useAiFlash({ slideId: 'gone', at: 3 }, slides, setCurrent))
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(unknown.result.current.flash).toBeNull()
  })

  it('«Показать слайд» открывает изменённый слайд', () => {
    const setCurrent = vi.fn<(index: number) => void>()
    const { result } = renderHook(() => useAiFlash({ slideId: 'b', at: 4 }, slides, setCurrent))
    act(() => {
      result.current.showAi?.()
    })
    expect(setCurrent).toHaveBeenCalledWith(1)
  })
})

const project: Project = {
  id: 'p', title: 'П', status: 'generating', slide_count: 0, created_at: '', updated_at: '', role: 'owner', access: 'private',
  deck: null, revision: 0, check: null, messages: [], sources: [], active_run: null,
}
const ask = (slides?: number): ChatMessage => ({ id: 'm', role: 'user', text: 't', meta: slides === undefined ? {} : { slides }, created_at: '' })
const genRun = (over: Partial<RunInfo> = {}): RunInfo => ({ run_id: 'r1', kind: 'generate', status: 'running', stage: 1, message: '', ...over })
const draft = (n: number): DraftDeck => ({ title: 'Ч', speaker: '', slides: Array.from({ length: n }, (_, i) => slide(`d${String(i)}`)), writing: true, complete: false, total: n })

const state = (over: Partial<EditorState>): EditorState => ({ ...initial, project, ...over })

describe('useLiveGeneration', () => {
  it('пока документа нет — живая отрисовка с числом заготовок', () => {
    const { result } = renderHook(() => useLiveGeneration(state({ messages: [ask(7)], run: genRun() })))
    expect(result.current.show).toBe(true)
    expect(result.current.planned).toBe(5)
    expect(result.current.finished).toBe(false)
    expect(result.current.run?.run_id).toBe('r1')
    expect(renderHook(() => useLiveGeneration(state({ messages: [ask(0)] }))).result.current.planned).toBe(8)
    expect(renderHook(() => useLiveGeneration(state({ messages: [ask(3)] }))).result.current.planned).toBe(1)
  })

  it('черновик показывается и не стирается событием без черновика; новый запуск начинает с чистого листа', () => {
    const { result, rerender } = renderHook(({ s }: { s: EditorState }) => useLiveGeneration(s), {
      initialProps: { s: state({ run: genRun({ draft: draft(2) }) }) },
    })
    expect(result.current.draft?.slides).toHaveLength(2)
    rerender({ s: state({ run: genRun({ stage: 2 }) }) })
    expect(result.current.draft?.slides).toHaveLength(2)
    rerender({ s: state({ run: genRun({ run_id: 'r2' }) }) })
    expect(result.current.draft).toBeNull()
  })

})

describe('useLiveGeneration: конец генерации', () => {
  it('документ пришёл — показ до конца печати, затем редактор', () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(({ s }: { s: EditorState }) => useLiveGeneration(s), {
      initialProps: { s: state({ run: genRun() }) },
    })
    rerender({ s: state({ deck: deck([slide('a')]), run: null, project: { ...project, status: 'ready' } }) })
    expect(result.current.show).toBe(true)
    expect(result.current.finished).toBe(true)
    act(() => {
      result.current.finish()
    })
    expect(result.current.show).toBe(false)
    expect(result.current.entered).toBe(true)
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(result.current.entered).toBe(false)
  })

  it('генерация не удалась — отрисовка закрывается; правка — не генерация', () => {
    const { result, rerender } = renderHook(({ s }: { s: EditorState }) => useLiveGeneration(s), {
      initialProps: { s: state({ run: genRun() }) },
    })
    rerender({ s: state({ run: null, project: { ...project, status: 'error' } }) })
    expect(result.current.show).toBe(false)
    const edit = renderHook(() => useLiveGeneration(state({ deck: deck([slide('a')]), run: genRun({ kind: 'edit' }) })))
    expect(edit.result.current.run).toBeNull()
    expect(edit.result.current.show).toBe(false)
  })
})

describe('useDeleteUndo', () => {
  it('после удаления — подсказка с номером, «Вернуть» отменяет и открывает слайд', () => {
    const undo = vi.fn<() => void>()
    const setCurrent = vi.fn<(index: number) => void>()
    const { result, rerender } = renderHook(({ label }: { label: string | undefined }) => useDeleteUndo(label, undo, setCurrent), {
      initialProps: { label: 'удаление слайда' },
    })
    expect(result.current.deletedN).toBeNull()
    act(() => {
      result.current.remember(2)
    })
    expect(result.current.deletedN).toBe(3)
    act(() => {
      result.current.restore()
    })
    expect(undo).toHaveBeenCalledOnce()
    expect(setCurrent).toHaveBeenCalledWith(2)
    expect(result.current.deletedN).toBeNull()
    act(() => {
      result.current.remember(0)
    })
    rerender({ label: 'правка текста' })
    expect(result.current.deletedN).toBeNull()
  })

  it('подсказка исчезает сама и по кнопке закрытия; «Вернуть» без удаления — ничего', () => {
    vi.useFakeTimers()
    const undo = vi.fn<() => void>()
    const { result } = renderHook(() => useDeleteUndo('удаление слайда', undo, noop))
    act(() => {
      result.current.restore()
    })
    expect(undo).not.toHaveBeenCalled()
    act(() => {
      result.current.remember(1)
    })
    act(() => {
      vi.advanceTimersByTime(8000)
    })
    expect(result.current.deletedN).toBeNull()
    act(() => {
      result.current.remember(1)
    })
    act(() => {
      result.current.hide()
    })
    expect(result.current.deletedN).toBeNull()
  })
})
