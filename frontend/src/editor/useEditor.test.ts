// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, api } from '../api/http'
import type { ChatMessage, Op, Project } from '../api/types'
import { deck, slide } from '../test/factories'
import { useEditor } from './useEditor'

const socket = vi.hoisted(() => ({ sendOps: vi.fn<(cid: string, base: number, ops: unknown[]) => boolean>(), close: vi.fn<() => void>() }))

vi.mock('../api/socket', () => ({
  ProjectSocket: class {
    readonly sendOps = socket.sendOps
    readonly close = socket.close
    sendCursor(): boolean {
      return true
    }
  },
}))

function project(over: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    title: 'Проект',
    status: 'ready',
    slide_count: 1,
    created_at: '',
    updated_at: '',
    role: 'owner',
    access: 'private',
    deck: deck([slide('a', 'bullets', [], 'А')]),
    revision: 3,
    check: null,
    messages: [],
    sources: [],
    active_run: null,
    ...over,
  }
}

const TITLE: Op = { type: 'set_title', title: 'Новое' }
const MESSAGE: ChatMessage = { id: 'm1', role: 'user', text: 'сократи', meta: {}, created_at: '' }

// Ответ сервера, который приходит, когда тест его отпустит.
function later<T>(value: T) {
  const handle: { release?: () => void } = {}
  const promise = new Promise<T>(resolve => {
    handle.release = () => {
      resolve(value)
    }
  })
  return { promise, release: () => handle.release?.() }
}

async function opened(over: Partial<Project> = {}) {
  vi.spyOn(api, 'project').mockResolvedValue(project(over))
  const hook = renderHook(() => useEditor('p1'))
  await waitFor(() => {
    expect(hook.result.current.state.project).not.toBeNull()
  })
  return hook
}

beforeEach(() => {
  socket.sendOps.mockReset()
  socket.close.mockReset()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useEditor: загрузка', () => {
  it('загружает проект', async () => {
    const { result } = await opened()
    expect(result.current.state.revision).toBe(3)
  })

  it('проект не найден: показывает ошибку и закрывает связь', async () => {
    vi.spyOn(api, 'project').mockRejectedValue(new ApiError(404, 'Не найдено'))
    const { result } = renderHook(() => useEditor('p1'))
    await waitFor(() => {
      expect(result.current.state.errorStatus).toBe(404)
    })
    expect(result.current.state.error).toBe('Не найдено')
    expect(socket.close).toHaveBeenCalled()
  })

  it('нет связи: код 0, связь не закрывается', async () => {
    vi.spyOn(api, 'project').mockRejectedValue(new TypeError('Failed to fetch'))
    const { result } = renderHook(() => useEditor('p1'))
    await waitFor(() => {
      expect(result.current.state.errorStatus).toBe(0)
    })
    expect(socket.close).not.toHaveBeenCalled()
  })
})

describe('useEditor: правки', () => {
  it('правка применяется сразу и уходит на сервер; отмена шлёт обратную', async () => {
    const { result } = await opened()
    act(() => {
      result.current.commit([TITLE], 'Название')
    })
    expect(result.current.state.deck?.title).toBe('Новое')
    expect(socket.sendOps).toHaveBeenCalledWith(expect.any(String), 3, [TITLE])
    act(() => {
      result.current.undo()
    })
    expect(result.current.state.deck?.title).toBe('Презентация')
    act(() => {
      result.current.redo()
    })
    expect(result.current.state.deck?.title).toBe('Новое')
    expect(socket.sendOps).toHaveBeenCalledTimes(3)
  })

  it('зритель не может править, пустая правка не уходит', async () => {
    const { result } = await opened({ role: 'viewer' })
    act(() => {
      result.current.commit([TITLE], 'Название')
      result.current.commit([], 'Пусто')
      result.current.undo()
    })
    expect(socket.sendOps).not.toHaveBeenCalled()
  })
})

describe('useEditor: просьбы ассистенту', () => {
  it('без презентации просьба запускает создание', async () => {
    const { result } = await opened({ deck: null })
    const reply = later(MESSAGE)
    vi.spyOn(api, 'sendMessage').mockReturnValue(reply.promise)
    let sent: Promise<boolean> = Promise.resolve(false)
    act(() => {
      sent = result.current.send('доклад')
    })
    expect(result.current.state.run).toMatchObject({ kind: 'generate', status: 'queued' })
    await act(async () => {
      reply.release()
      await sent
    })
    expect(result.current.state.messages).toContainEqual(MESSAGE)
  })

  it('ошибка отправки снимает «в очереди» и показывает уведомление', async () => {
    const { result } = await opened()
    vi.spyOn(api, 'sendMessage').mockRejectedValue(new ApiError(500, 'Сервис временно недоступен'))
    let sent: Promise<boolean> = Promise.resolve(true)
    act(() => {
      sent = result.current.send('сократи')
    })
    let ok = true
    await act(async () => {
      ok = await sent
    })
    expect(ok).toBe(false)
    expect(result.current.state.run).toBeNull()
    expect(result.current.state.notice).toBe('Сервис временно недоступен')
    act(() => {
      result.current.dismissNotice()
    })
    expect(result.current.state.notice).toBeNull()
  })
})
