// Copyright (c) 2026 SLOPUS Team
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { ChatMessage, RunInfo, ServerEvent } from '../api/types'
import { deck, slide } from '../test/factories'
import { CursorHub } from './cursorHub'
import { handleEvent, type EventContext } from './editor-events'
import { initial, rejectNotice, type Action, type EditorState } from './editorState'
import { useExports } from './useExports'

const noop = () => {
  // событие только записывается шпионом
}

function context(state: Partial<EditorState> = {}) {
  const dispatched: Action[] = []
  const exports = renderHook(() => useExports('p1', vi.fn<(action: Action) => void>())).result.current
  vi.spyOn(exports, 'onRunError').mockImplementation(noop)
  vi.spyOn(exports, 'onDisk').mockImplementation(noop)
  vi.spyOn(exports, 'onExport').mockImplementation(noop)
  const cursors = new CursorHub()
  const ctx: EventContext = {
    dispatch: (action: Action) => {
      dispatched.push(action)
    },
    load: vi.fn<() => void>(),
    myCidsReference: { current: new Set(['mine']) },
    stateReference: { current: { ...initial, ...state } },
    runEventsReference: { current: 0 },
    exports,
    cursors,
  }
  return { ctx, dispatched, exports, cursors }
}

const d = deck([slide('s1')])
const run = (over: Partial<RunInfo>): RunInfo => ({ run_id: 'r', kind: 'edit', status: 'running', stage: 1, message: '', ...over })
const message: ChatMessage = { id: 'm', role: 'assistant', text: 'Готово', meta: {}, created_at: '' }

describe('handleEvent: документ', () => {
  it('ack подтверждает правку', () => {
    const { ctx, dispatched } = context()
    handleEvent({ t: 'ack', cid: 'c1', revision: 4 }, ctx)
    expect(dispatched).toEqual([{ type: 'ack', cid: 'c1', revision: 4 }])
  })

  it('отказ с документом — сброс на версию сервера с понятным уведомлением', () => {
    const { ctx, dispatched } = context()
    handleEvent({ t: 'reject', cid: 'c1', error: 'Слайд abc не найден', revision: 5, deck: d }, ctx)
    expect(dispatched).toEqual([{ type: 'reset', cid: 'c1', deck: d, revision: 5, notice: rejectNotice('Слайд abc не найден') }])
    expect(rejectNotice('Слайд abc не найден')).toContain('удалил другой участник')
  })

  it('отказ без документа — правка выбрасывается, проект перечитывается', () => {
    const { ctx, dispatched } = context()
    handleEvent({ t: 'reject', cid: 'c1', error: 'нет прав' }, ctx)
    expect(dispatched.map(a => a.type)).toEqual(['dropPending', 'notice'])
    expect(ctx.load).toHaveBeenCalledOnce()
    const other = context()
    handleEvent({ t: 'reject', error: 'нет прав' }, other.ctx)
    expect(other.dispatched.map(a => a.type)).toEqual(['notice'])
  })

  it('свои правки из рассылки пропускаются, устаревшие — перечитывание, свежие — применяются', () => {
    const { ctx, dispatched } = context({ revision: 5 })
    handleEvent({ t: 'ops', revision: 6, ops: [], author: 'user', cid: 'mine' }, ctx)
    expect(dispatched).toEqual([])
    handleEvent({ t: 'ops', revision: 5, ops: [], author: 'user' }, ctx)
    expect(ctx.load).toHaveBeenCalledOnce()
    handleEvent({ t: 'ops', revision: 6, ops: [], author: 'assistant' }, ctx)
    expect(dispatched).toEqual([{ type: 'remote', ops: [], revision: 6, author: 'assistant' }])
  })

  it('новый документ, отчёт проверки и сообщение чата', () => {
    const { ctx, dispatched } = context()
    const project = { id: 'p', title: 'П', status: 'ready' as const, slide_count: 1, created_at: '', updated_at: '' }
    handleEvent({ t: 'deck', revision: 7, deck: d, project }, ctx)
    const report = { revision: 7, has_report: true, enabled: true, entries: [] }
    handleEvent({ t: 'check', report }, ctx)
    handleEvent({ t: 'message', message }, ctx)
    expect(dispatched).toEqual([
      { type: 'deck', deck: d, revision: 7 },
      { type: 'check', report: null },
      { type: 'check', report },
      { type: 'message', message },
    ])
    expect(ctx.load).toHaveBeenCalledOnce()
  })
})

describe('handleEvent: запуски', () => {
  it('идущий запуск попадает в состояние и считается', () => {
    const { ctx, dispatched } = context({ deck: d })
    const event: ServerEvent = { t: 'run', ...run({}) }
    handleEvent(event, ctx)
    expect(dispatched).toEqual([{ type: 'run', run: event }])
    expect(ctx.runEventsReference.current).toBe(1)
    expect(ctx.load).not.toHaveBeenCalled()
  })

  it('законченная правка снимает запуск; без документа или при ошибке генерации — перечитывание', () => {
    const done = context({ deck: d })
    handleEvent({ t: 'run', ...run({ status: 'done' }) }, done.ctx)
    expect(done.dispatched).toEqual([{ type: 'run', run: null }])
    expect(done.ctx.load).not.toHaveBeenCalled()
    const noDeck = context()
    handleEvent({ t: 'run', ...run({ status: 'done', kind: 'generate' }) }, noDeck.ctx)
    expect(noDeck.ctx.load).toHaveBeenCalledOnce()
    const failed = context({ deck: d })
    handleEvent({ t: 'run', ...run({ status: 'error', kind: 'generate' }) }, failed.ctx)
    expect(failed.ctx.load).toHaveBeenCalledOnce()
  })

  it('запуск экспорта не трогает состояние; ошибка экспорта — в экспорт', () => {
    const { ctx, dispatched, exports } = context()
    handleEvent({ t: 'run', ...run({ kind: 'export' }) }, ctx)
    handleEvent({ t: 'run', ...run({ kind: 'export', status: 'error' }) }, ctx)
    expect(dispatched).toEqual([])
    expect(exports.onRunError).toHaveBeenCalledOnce()
  })
})

describe('handleEvent: сессия', () => {
  it('hello, presence и курсоры', () => {
    const { ctx, dispatched, cursors } = context()
    const setMe = vi.spyOn(cursors, 'setMe')
    const presence = vi.spyOn(cursors, 'presence')
    const receive = vi.spyOn(cursors, 'receive')
    handleEvent({ t: 'hello', conn: 'c', principal: 'p', role: 'owner' }, ctx)
    const users = [{ conn: 'c2', principal: 'p2', name: 'Аня', role: 'editor' as const }]
    handleEvent({ t: 'presence', users }, ctx)
    const cursor: ServerEvent = { t: 'cursor', conn: 'c2', principal: 'p2', name: 'Аня', slide: 's1', x: 0.5, y: 0.5, field: null, sel: null }
    handleEvent(cursor, ctx)
    expect(setMe).toHaveBeenCalledWith('c')
    expect(presence).toHaveBeenCalledWith(users)
    expect(receive).toHaveBeenCalledWith(cursor)
    expect(dispatched).toEqual([
      { type: 'me', conn: 'c', principal: 'p' },
      { type: 'presence', users },
    ])
  })

  it('доступ закрыт — revoked, изменён — перечитывание', () => {
    const { ctx, dispatched } = context()
    handleEvent({ t: 'access', role: null, access: 'private' }, ctx)
    handleEvent({ t: 'access', role: 'viewer', access: 'view' }, ctx)
    expect(dispatched).toEqual([{ type: 'revoked' }])
    expect(ctx.load).toHaveBeenCalledOnce()
  })

  it('экспорт, Диск и pong', () => {
    const { ctx, dispatched, exports } = context()
    const disk: ServerEvent = { t: 'disk', ok: true, name: 'Итоги.pptx' }
    const exported: ServerEvent = { t: 'export', ok: true, export_id: 'e1', format: 'pptx' }
    handleEvent(disk, ctx)
    handleEvent(exported, ctx)
    handleEvent({ t: 'pong' }, ctx)
    expect(exports.onDisk).toHaveBeenCalledWith(disk)
    expect(exports.onExport).toHaveBeenCalledWith(exported)
    expect(dispatched).toEqual([])
  })
})
