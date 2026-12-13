// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import type { ChatMessage, CheckReport, Op, Project, RunInfo } from '../api/types'
import { deck, slide } from '../test/factories'
import { initial, reducer, rejectNotice, type Action, type EditorState } from './editorState'

const d0 = deck([slide('a', 'bullets', [], 'А'), slide('b', 'bullets', [], 'Б')])

function project(over: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    title: 'Проект',
    status: 'ready',
    slide_count: 2,
    created_at: '',
    updated_at: '',
    role: 'owner',
    access: 'private',
    deck: d0,
    revision: 3,
    check: null,
    messages: [],
    sources: [],
    active_run: null,
    ...over,
  }
}

const run = (status: RunInfo['status']): RunInfo => ({ run_id: 'r', kind: 'edit', status, stage: 0, message: '' })
const msg = (id: string): ChatMessage => ({ id, role: 'user', text: 't', meta: {}, created_at: '' })
const report = (revision: number): CheckReport => ({ revision, has_report: true, enabled: true, entries: [] })
const titleOp = (title: string): Op => ({ type: 'set_title', title })

const apply = (actions: Action[], from: EditorState = initial) => actions.reduce((state, action) => reducer(state, action), from)
const loaded = (over: Partial<Project> = {}) => apply([{ type: 'loaded', project: project(over) }])

describe('loaded', () => {
  it('берёт документ, ревизию, чат и проверку из проекта и сбрасывает ошибку', () => {
    const s = apply([{ type: 'error', error: 'сбой', status: 500 }, { type: 'loaded', project: project({ check: report(3), messages: [msg('m')] }) }])
    expect(s.deck).toEqual(d0)
    expect(s.revision).toBe(3)
    expect(s.messages).toHaveLength(1)
    expect(s.check?.revision).toBe(3)
    expect(s.error).toBeNull()
    expect(s.errorStatus).toBeNull()
  })

  it('идущий запуск сохраняет, завершённый и упавший — нет', () => {
    expect(loaded({ active_run: run('running') }).run?.status).toBe('running')
    expect(loaded({ active_run: run('queued') }).run?.status).toBe('queued')
    expect(loaded({ active_run: run('done') }).run).toBeNull()
    expect(loaded({ active_run: run('error') }).run).toBeNull()
  })

  it('без документа — deck null; неподтверждённые правки накладываются заново', () => {
    expect(loaded({ deck: null }).deck).toBeNull()
    const s = apply([{ type: 'local', ops: [titleOp('Новое')], cid: 'c1', label: 'название', history: 'push' }], loaded())
    const again = reducer(s, { type: 'loaded', project: project() })
    expect(again.deck?.title).toBe('Новое')
    expect(again.pending).toHaveLength(1)
  })
})

describe('local, undo, redo', () => {
  it('правка без документа ничего не делает', () => {
    const s = reducer(initial, { type: 'local', ops: [titleOp('x')], cid: 'c', label: 'l', history: 'push' })
    expect(s).toBe(initial)
  })

  it('push кладёт шаг в отмену и чистит повтор', () => {
    const s = apply([{ type: 'local', ops: [titleOp('Новое')], cid: 'c1', label: 'название', history: 'push' }], loaded())
    expect(s.deck?.title).toBe('Новое')
    expect(s.undo).toEqual([{ ops: [titleOp('Новое')], inverse: [titleOp('Презентация')], label: 'название' }])
    expect(s.redo).toEqual([])
    expect(s.pending).toEqual([{ cid: 'c1', ops: [titleOp('Новое')] }])
  })

  it('undo переносит шаг в повтор, redo — обратно', () => {
    const pushed = apply([{ type: 'local', ops: [titleOp('Новое')], cid: 'c1', label: 'название', history: 'push' }], loaded())
    const undone = reducer(pushed, { type: 'local', ops: [titleOp('Презентация')], cid: 'c2', label: '', history: 'undo' })
    expect(undone.deck?.title).toBe('Презентация')
    expect(undone.undo).toEqual([])
    expect(undone.redo).toEqual([{ ops: [titleOp('Новое')], inverse: [titleOp('Презентация')], label: 'название' }])
    const redone = reducer(undone, { type: 'local', ops: [titleOp('Новое')], cid: 'c3', label: '', history: 'redo' })
    expect(redone.deck?.title).toBe('Новое')
    expect(redone.redo).toEqual([])
    expect(redone.undo.map(x => x.label)).toEqual(['название'])
  })

  it('undo и redo с пустым стеком только применяют операции', () => {
    const s = loaded()
    const u = reducer(s, { type: 'local', ops: [titleOp('X')], cid: 'c', label: '', history: 'undo' })
    expect(u.deck?.title).toBe('X')
    expect(u.redo).toEqual([])
    const r = reducer(s, { type: 'local', ops: [titleOp('Y')], cid: 'c', label: '', history: 'redo' })
    expect(r.deck?.title).toBe('Y')
    expect(r.undo).toEqual([])
  })

  it('отмена помнит не больше 100 шагов', () => {
    let s = loaded()
    for (let index = 0; index < 120; index++) {
      s = reducer(s, { type: 'local', ops: [titleOp(`T${String(index)}`)], cid: `c${String(index)}`, label: String(index), history: 'push' })
    }
    expect(s.undo).toHaveLength(100)
    expect(s.undo[0]?.label).toBe('20')
  })
})

const pushed = () => apply([{ type: 'local', ops: [titleOp('Новое')], cid: 'c1', label: 'l', history: 'push' }], loaded())

describe('ack, dropPending, deck, reset', () => {
  it('ack подтверждает правку и не уменьшает ревизию', () => {
    const s = reducer(pushed(), { type: 'ack', cid: 'c1', revision: 2 })
    expect(s.pending).toEqual([])
    expect(s.revision).toBe(3)
    expect(reducer(pushed(), { type: 'ack', cid: 'c1', revision: 9 }).revision).toBe(9)
  })

  it('dropPending убирает правку из очереди', () => {
    expect(reducer(pushed(), { type: 'dropPending', cid: 'c1' }).pending).toEqual([])
  })

  it('deck заменяет документ и сбрасывает очередь и историю', () => {
    const s = reducer(pushed(), { type: 'deck', deck: d0, revision: 7 })
    expect(s).toMatchObject({ deck: d0, revision: 7, pending: [], undo: [], redo: [] })
  })

  it('reset выбрасывает отклонённую правку и накладывает остальные', () => {
    const two = apply([{ type: 'local', ops: [{ type: 'delete_slide', id: 'b' }], cid: 'c2', label: 'l', history: 'push' }], pushed())
    const s = reducer(two, { type: 'reset', deck: d0, revision: 5, notice: 'Правка не сохранилась', cid: 'c1' })
    expect(s.pending.map(p => p.cid)).toEqual(['c2'])
    expect(s.deck?.title).toBe('Презентация')
    expect(s.deck?.slides.map(x => x.id)).toEqual(['a'])
    expect(s).toMatchObject({ revision: 5, undo: [], redo: [], notice: 'Правка не сохранилась', noticeLink: null })
  })
})

describe('remote', () => {
  it('без документа ничего не делает', () => {
    expect(reducer(initial, { type: 'remote', ops: [titleOp('x')], revision: 1, author: 'user' })).toBe(initial)
  })

  it('правка соавтора не попадает в отмену', () => {
    const s = reducer(loaded(), { type: 'remote', ops: [titleOp('Соавтор')], revision: 4, author: 'user' })
    expect(s.deck?.title).toBe('Соавтор')
    expect(s.revision).toBe(4)
    expect(s.undo).toEqual([])
    expect(s.aiChange).toBeNull()
  })

  it('правка ассистента отменяется и запоминает изменённый слайд', () => {
    const changed = { ...slide('b', 'bullets', [], 'Новый Б') }
    const s = reducer(loaded(), { type: 'remote', ops: [{ type: 'update_slide', slide: changed }], revision: 2, author: 'assistant' })
    expect(s.revision).toBe(3)
    expect(s.undo.map(x => x.label)).toEqual(['правка ассистента'])
    expect(s.aiChange?.slideId).toBe('b')
    expect(s.aiChange?.before).toEqual(d0)
  })

  it('правка ассистента без видимых изменений — slideId null', () => {
    const s = reducer(loaded(), { type: 'remote', ops: [titleOp('Другое название')], revision: 4, author: 'assistant' })
    expect(s.aiChange?.slideId).toBeNull()
  })

  it('замена всех слайдов накладывает неподтверждённые правки заново', () => {
    const mine = apply([{ type: 'local', ops: [titleOp('Моё')], cid: 'c1', label: 'l', history: 'push' }], loaded())
    const s = reducer(mine, { type: 'remote', ops: [{ type: 'replace_slides', slides: [slide('z')] }], revision: 4, author: 'user' })
    expect(s.deck?.slides.map(x => x.id)).toEqual(['z'])
    expect(s.deck?.title).toBe('Моё')
  })
})

describe('статус', () => {
  it('run, socket, error, notice, exporting', () => {
    const s = apply([
      { type: 'run', run: run('running') },
      { type: 'socket', status: 'open' },
      { type: 'error', error: 'нет проекта', status: 404 },
      { type: 'notice', notice: 'Готово', link: { href: '/x', label: 'Открыть' } },
      { type: 'exporting', value: 'pptx' },
    ])
    expect(s).toMatchObject({ run: run('running'), socket: 'open', error: 'нет проекта', errorStatus: 404, notice: 'Готово', exporting: 'pptx' })
    expect(s.noticeLink?.label).toBe('Открыть')
    const cleared = apply([{ type: 'error', error: null }, { type: 'notice', notice: null }], s)
    expect(cleared).toMatchObject({ error: null, errorStatus: null, notice: null, noticeLink: null })
  })
})

describe('люди и доступ', () => {
  it('сообщение добавляется один раз', () => {
    const s = apply([{ type: 'message', message: msg('m1') }, { type: 'message', message: msg('m1') }, { type: 'message', message: msg('m2') }])
    expect(s.messages.map(m => m.id)).toEqual(['m1', 'm2'])
  })

  it('me, presence, revoked', () => {
    const users = [{ conn: 'c', principal: 'p', name: 'Аня', role: 'editor' as const }]
    const s = apply([{ type: 'me', conn: 'c1', principal: 'p1' }, { type: 'presence', users }])
    expect(s.me).toEqual({ conn: 'c1', principal: 'p1' })
    expect(s.presence).toEqual(users)
    const revoked = reducer({ ...s, pending: [{ cid: 'x', ops: [] }] }, { type: 'revoked' })
    expect(revoked).toMatchObject({ revoked: true, pending: [], presence: [] })
  })

  it('sharing меняет права проекта; без проекта — ничего', () => {
    expect(reducer(initial, { type: 'sharing', sharing: { role: 'viewer', access: 'view' } })).toBe(initial)
    const s = reducer(loaded(), { type: 'sharing', sharing: { role: 'owner', access: 'edit', share_token: 't' } })
    expect(s.project).toMatchObject({ access: 'edit', share_token: 't' })
  })

  it('старый отчёт проверки не затирает свежий', () => {
    const fresh = reducer(initial, { type: 'check', report: report(5) })
    expect(reducer(fresh, { type: 'check', report: report(4) })).toBe(fresh)
    expect(reducer(fresh, { type: 'check', report: report(6) }).check?.revision).toBe(6)
    expect(reducer(fresh, { type: 'check', report: null }).check).toBeNull()
    expect(reducer(initial, { type: 'check', report: report(1) }).check?.revision).toBe(1)
  })
})

describe('rejectNotice', () => {
  it('понятные слова без технических id', () => {
    expect(rejectNotice('Слайд a1b2c3 не найден')).toContain('удалил другой участник')
    expect(rejectNotice('Слайд с таким id уже есть')).toContain('уже сохранена')
    expect(rejectNotice('ValueError: something')).toBe('Правка не сохранилась. Показываем последнюю сохранённую версию.')
  })
})
