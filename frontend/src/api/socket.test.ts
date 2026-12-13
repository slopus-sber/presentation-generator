// Copyright (c) 2026 SLOPUS Team
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProjectSocket, type SocketStatus } from './socket'
import type { ServerEvent } from './types'

/** Сокет без сети: тест сам открывает, присылает сообщения и закрывает. */
class FakeSocket extends EventTarget {
  static readonly OPEN = 1
  static all: FakeSocket[] = []
  readyState = 0
  sent: string[] = []
  readonly url: string
  constructor(url: string) {
    super()
    this.url = url
    FakeSocket.all.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 3
  }
  open() {
    this.readyState = FakeSocket.OPEN
    this.dispatchEvent(new Event('open'))
  }
  message(data: string) {
    this.dispatchEvent(Object.assign(new Event('message'), { data }))
  }
  closed(code: number) {
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code }))
  }
}

function latest(): FakeSocket {
  const ws = FakeSocket.all.at(-1)
  if (!ws) {
    throw new Error('сокет не создан')
  }
  return ws
}

function connect() {
  const onEvent = vi.fn<(event: ServerEvent) => void>()
  const onStatus = vi.fn<(s: SocketStatus) => void>()
  const onReconnect = vi.fn<() => void>()
  const socket = new ProjectSocket('p1', onEvent, onStatus, onReconnect)
  return { socket, onEvent, onStatus, onReconnect }
}

beforeEach(() => {
  FakeSocket.all = []
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('ProjectSocket: соединение', () => {
  it('адрес канала проекта, статусы и пинг', () => {
    const { socket, onStatus } = connect()
    expect(latest().url).toBe(`ws://${location.host}/api/ws/projects/p1`)
    expect(onStatus).toHaveBeenLastCalledWith('connecting')
    expect(socket.sendOps('c1', 3, [])).toBe(false)
    latest().open()
    expect(onStatus).toHaveBeenLastCalledWith('open')
    expect(socket.sendOps('c1', 3, [])).toBe(true)
    expect(socket.sendCursor({ x: 0.5 })).toBe(true)
    vi.advanceTimersByTime(25_000)
    expect(latest().sent.map(x => JSON.parse(x) as unknown)).toEqual([{ t: 'ops', cid: 'c1', base: 3, ops: [] }, { t: 'cursor', x: 0.5 }, { t: 'ping' }])
  })

  it('пропускает только события сервера с полем t', () => {
    const { onEvent } = connect()
    latest().open()
    latest().message('не json')
    latest().message('{"x":1}')
    latest().message('{"t":"ack","cid":"c1","revision":4}')
    expect(onEvent.mock.calls).toEqual([[{ t: 'ack', cid: 'c1', revision: 4 }]])
  })
})

describe('ProjectSocket: переподключение', () => {
  it('после обрыва переподключается с растущей паузой и просит перечитать документ', () => {
    const { onStatus, onReconnect } = connect()
    latest().open()
    latest().closed(1006)
    expect(onStatus).toHaveBeenLastCalledWith('closed')
    vi.advanceTimersByTime(499)
    expect(FakeSocket.all).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.all).toHaveLength(2)
    latest().closed(1006)
    vi.advanceTimersByTime(999)
    expect(FakeSocket.all).toHaveLength(2)
    vi.advanceTimersByTime(1)
    latest().open()
    expect(onReconnect).toHaveBeenCalledTimes(1)
  })

  it('нет доступа — без переподключения; close() останавливает', () => {
    const first = connect()
    first.socket.close()
    latest().closed(1000)
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.all).toHaveLength(1)
    const second = connect()
    latest().closed(4403)
    expect(second.onStatus).toHaveBeenLastCalledWith('denied')
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.all).toHaveLength(2)
  })
})
