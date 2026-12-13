// Copyright (c) 2026 SLOPUS Team
import type { Op, ServerEvent } from './types'

// Сообщения сервера — граница доверия: пропускаем только объекты с полем t.
const isServerEvent = (v: unknown): v is ServerEvent =>
  typeof v === 'object' && v !== null && 't' in v && typeof v.t === 'string'

export type SocketStatus = 'connecting' | 'open' | 'closed' | 'denied'

// Пинг держит соединение живым через прокси, которые рвут молчащие сокеты.
const PING_MS = 25_000
// Коды закрытия сервера: доступа нет (владелец закрыл ссылку) или проекта нет.
const CLOSE_FORBIDDEN = 4403
const CLOSE_NOT_FOUND = 4404
// Переподключение: 0,5 с, 1 с, 2 с… но не реже раза в 10 с.
const RETRY_BASE_MS = 500
const RETRY_MAX_MS = 10_000

// WebSocket канала проекта с переподключением. После переподключения вызывается onReconnect,
// чтобы редактор перечитал документ и дослал неподтверждённые правки.
export class ProjectSocket {
  private ws?: WebSocket
  private retry = 0
  private stopped = false
  private ping: ReturnType<typeof setInterval> | undefined
  private readonly projectId: string
  private readonly onEvent: (event: ServerEvent) => void
  private readonly onStatus: (s: SocketStatus) => void
  private readonly onReconnect: () => void
  private opened = false

  constructor(projectId: string, onEvent: (event: ServerEvent) => void, onStatus: (s: SocketStatus) => void, onReconnect: () => void) {
    this.projectId = projectId
    this.onEvent = onEvent
    this.onStatus = onStatus
    this.onReconnect = onReconnect
    this.connect()
  }

  private connect() {
    if (this.stopped) {
      return
    }
    this.onStatus('connecting')
    // http: → ws:, https: → wss:
    const proto = location.protocol.replace(/^http/u, 'ws')
    const ws = new WebSocket(`${proto}//${location.host}/api/ws/projects/${this.projectId}`)
    this.ws = ws
    ws.addEventListener('open', () => {
      this.retry = 0
      this.onStatus('open')
      if (this.opened) {
        this.onReconnect()
      }
      this.opened = true
      this.ping = globalThis.setInterval(() => this.raw({ t: 'ping' }), PING_MS)
    })
    ws.addEventListener('message', (m: MessageEvent<string>) => {
      let data: unknown
      try {
        data = JSON.parse(m.data)
      } catch {
        // битое сообщение пропускаем
      }
      if (isServerEvent(data)) {
        this.onEvent(data)
      }
    })
    ws.addEventListener('close', event => {
      globalThis.clearInterval(this.ping)
      // доступа нет (владелец закрыл ссылку): переподключаться бессмысленно
      if (event.code === CLOSE_FORBIDDEN || event.code === CLOSE_NOT_FOUND) {
        this.stopped = true
        this.onStatus('denied')
        return
      }
      this.onStatus('closed')
      if (this.stopped) {
        return
      }
      const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** this.retry)
      this.retry += 1
      globalThis.setTimeout(() => {
        this.connect()
      }, delay)
    })
  }

  private raw(data: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      return false
    }
    this.ws.send(JSON.stringify(data))
    return true
  }

  sendOps(cid: string, base: number, ops: Op[]): boolean {
    return this.raw({ t: 'ops', cid, base, ops })
  }

  sendCursor(cursor: object): boolean {
    return this.raw({ t: 'cursor', ...cursor })
  }

  close() {
    this.stopped = true
    globalThis.clearInterval(this.ping)
    this.ws?.close()
  }
}
