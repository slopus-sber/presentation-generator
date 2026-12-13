// Copyright (c) 2026 SLOPUS Team
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PresenceUser } from '../api/types'
import { CursorHub, type CursorState, type RemoteCursor } from './cursorHub'

function remote(conn: string): RemoteCursor {
  return { conn, principal: `u-${conn}`, name: conn, slide: 's1', x: 0.5, y: 0.5, field: null, sel: null }
}

const user = (conn: string): PresenceUser => ({ conn, principal: `u-${conn}`, name: conn, role: 'editor' })

function connected() {
  const hub = new CursorHub()
  const sent: CursorState[] = []
  hub.connect(state => {
    sent.push(state)
    return true
  })
  return { hub, sent }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('CursorHub: чужие курсоры', () => {
  it('подписчики узнают о курсорах участников; свой курсор не показывается', () => {
    const hub = new CursorHub()
    const listener = vi.fn<() => void>()
    const unsubscribe = hub.subscribe(listener)
    hub.setMe('me')
    hub.receive(remote('me'))
    expect(listener).not.toHaveBeenCalled()
    hub.receive(remote('c2'))
    expect(hub.getSnapshot().map(c => c.conn)).toEqual(['c2'])
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    hub.receive(remote('c3'))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('ушедшие убираются; новому участнику сразу отправляется наше положение', () => {
    const { hub, sent } = connected()
    hub.setMe('me')
    hub.receive(remote('c2'))
    hub.receive(remote('c3'))
    hub.presence([user('me'), user('c2'), user('c3')])
    expect(sent).toHaveLength(1)
    hub.presence([user('me'), user('c2')])
    expect(hub.getSnapshot().map(c => c.conn)).toEqual(['c2'])
    expect(sent).toHaveLength(1)
    hub.presence([user('me'), user('c2'), user('c4')])
    expect(sent).toHaveLength(2)
  })
})

describe('CursorHub: своё положение', () => {
  it('первое изменение уходит сразу, частые — не чаще раза в 40 мс, повтор — не уходит', () => {
    const { hub, sent } = connected()
    hub.update({ slide: 's1' })
    expect(sent).toEqual([{ slide: 's1', x: null, y: null, field: null, sel: null }])
    hub.update({ x: 0.1, y: 0.1 })
    hub.update({ x: 0.2, y: 0.2 })
    expect(sent).toHaveLength(1)
    vi.advanceTimersByTime(40)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({ x: 0.2, y: 0.2 })
    hub.update({ x: 0.2 })
    vi.advanceTimersByTime(100)
    expect(sent).toHaveLength(2)
  })

  it('flush повторяет последнее положение после переподключения', () => {
    const { hub, sent } = connected()
    hub.update({ slide: 's2', x: 0.3 })
    hub.flush()
    expect(sent.at(-1)).toMatchObject({ slide: 's2', x: 0.3 })
    expect(sent).toHaveLength(2)
  })
})
