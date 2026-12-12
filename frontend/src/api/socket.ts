import type { Op, ServerEvent } from './types'

export type SocketStatus = 'connecting' | 'open' | 'closed' | 'denied' // denied — проект удалён или недоступен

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
    if (this.stopped) return
    this.onStatus('connecting')
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/api/ws/projects/${this.projectId}`)
    this.ws = ws
    ws.onopen = () => {
      this.retry = 0
      this.onStatus('open')
      if (this.opened) this.onReconnect()
      this.opened = true
      this.ping = window.setInterval(() => this.raw({ t: 'ping' }), 25_000)
    }
    ws.onmessage = (m) => {
      try {
        this.onEvent(JSON.parse(m.data))
      } catch {
        /* битое сообщение пропускаем */
      }
    }
    ws.onclose = (e) => {
      window.clearInterval(this.ping)
      if (e.code === 4404) {
        // сервер не пустил: проект удалён, чужой или сессия сменилась — переподключаться бессмысленно
        this.stopped = true
        this.onStatus('denied')
        return
      }
      this.onStatus('closed')
      if (this.stopped) return
      const delay = Math.min(10_000, 500 * 2 ** this.retry++)
      window.setTimeout(() => this.connect(), delay)
    }
  }

  private raw(data: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(data))
    return true
  }

  sendOps(cid: string, base: number, ops: Op[]): boolean {
    return this.raw({ t: 'ops', cid, base, ops })
  }

  close() {
    this.stopped = true
    window.clearInterval(this.ping)
    this.ws?.close()
  }
}
