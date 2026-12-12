// Copyright (c) 2026 SLOPUS Team
import type { Op, ServerEvent } from './types'

// Сообщения сервера — граница доверия: пропускаем только объекты с полем t.
const isServerEvent = (v: unknown): v is ServerEvent =>
  typeof v === 'object' && v !== null && 't' in v && typeof v.t === 'string'

export type SocketStatus = 'connecting' | 'open' | 'closed' | 'denied'

// WebSocket канала проекта с переподключением. После переподключения вызывается onReconnect,
// чтобы редактор перечитал документ и дослал неподтверждённые правки.
export class ProjectSocket {
  private ws: WebSocket | null = null
  private retry = 0
  private stopped = false
  private ping: number | undefined
  private projectId: string
  private onEvent: (e: ServerEvent) => void
  private onStatus: (s: SocketStatus) => void
  private onReconnect: () => void
  private opened = false

  constructor(projectId: string, onEvent: (e: ServerEvent) => void, onStatus: (s: SocketStatus) => void, onReconnect: () => void) {
    this.projectId = projectId
    this.onEvent = onEvent
    this.onStatus = onStatus
    this.onReconnect = onReconnect
    this.connect()
  }

  private connect() {
    if (this.stopped) {return}
    this.onStatus('connecting')
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/api/ws/projects/${this.projectId}`)
    this.ws = ws
    ws.addEventListener('open', () => {
      this.retry = 0
      this.onStatus('open')
      if (this.opened) {this.onReconnect()}
      this.opened = true
      this.ping = window.setInterval(() => this.raw({ t: 'ping' }), 25_000)
    })
    ws.addEventListener('message', (m: MessageEvent<string>) => {
      let data: unknown = null
      try {
        data = JSON.parse(m.data)
      } catch {
        // битое сообщение пропускаем
      }
      if (isServerEvent(data)) {
        this.onEvent(data)
      }
    })
    ws.addEventListener('close', (e) => {
      window.clearInterval(this.ping)
      // 4403/4404 — доступа нет (владелец закрыл ссылку): переподключаться бессмысленно
      if (e.code === 4403 || e.code === 4404) {
        this.stopped = true
        this.onStatus('denied')
        return
      }
      this.onStatus('closed')
      if (this.stopped) {return}
      const delay = Math.min(10_000, 500 * 2 ** this.retry++)
      window.setTimeout(() => {
        this.connect()
      }, delay)
    })
  }

  private raw(data: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) {return false}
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
    window.clearInterval(this.ping)
    this.ws?.close()
  }
}
