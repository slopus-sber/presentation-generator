// Copyright (c) 2026 SLOPUS Team
import type { PresenceUser } from '../api/types'

// Живые курсоры: где каждый участник на слайде, какое поле правит и что выделил.
// Хранятся вне reducer редактора: события идут десятками в секунду и не должны перерисовывать всю страницу.

export interface CursorState {
  slide: string | null
  // Указатель в долях ширины и высоты слайда; null — указатель вне слайда.
  x: number | null
  y: number | null
  // Номер текстового поля на слайде по порядку и выделение в нём (символы от начала поля).
  field: number | null
  sel: [number, number] | null
}

export type RemoteCursor = CursorState & { conn: string; principal: string; name: string }

const SEND_MS = 40
// null — «нигде»: так состояние уходит на сервер и к остальным участникам.
const EMPTY: CursorState = { slide: null, x: null, y: null, field: null, sel: null }

export class CursorHub {
  private readonly remote = new Map<string, RemoteCursor>()
  private snapshot: RemoteCursor[] = []
  private readonly listeners = new Set<() => void>()
  private local: CursorState = EMPTY
  private me?: string
  private known = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private lastSent = 0
  private send: (c: CursorState) => boolean = () => false

  // Куда отправлять своё положение: сокет создаётся позже хаба и пересоздаётся при смене проекта.
  connect(send: (c: CursorState) => boolean) {
    this.send = send
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = () => this.snapshot

  setMe(conn: string) {
    this.me = conn
  }

  receive(c: RemoteCursor) {
    if (c.conn === this.me) {
      return
    }
    this.remote.set(c.conn, c)
    this.emit()
  }

  // Ушедших убираем; новому участнику сразу сообщаем, где мы, — не дожидаясь движения мыши.
  presence(users: PresenceUser[]) {
    const conns = new Set(users.map(u => u.conn))
    const joined = [...conns].some(c => c !== this.me && !this.known.has(c))
    this.known = conns
    let changed = false
    for (const conn of this.remote.keys()) {
      if (!conns.has(conn)) {
        this.remote.delete(conn)
        changed = true
      }
    }
    if (changed) {
      this.emit()
    }
    if (joined) {
      this.flush()
    }
  }

  update(patch: Partial<CursorState>) {
    const next = { ...this.local, ...patch }
    if (JSON.stringify(next) === JSON.stringify(this.local)) {
      return
    }
    this.local = next
    const wait = this.lastSent + SEND_MS - Date.now()
    if (wait <= 0) {
      this.flush()
    } else {
      this.timer ??= globalThis.setTimeout(() => {
        this.flush()
      }, wait)
    }
  }

  // После переподключения сервер о нас ничего не знает: повторяем последнее положение.
  flush = () => {
    globalThis.clearTimeout(this.timer)
    this.timer = undefined
    this.lastSent = Date.now()
    this.send(this.local)
  }

  private emit() {
    this.snapshot = [...this.remote.values()]
    for (const l of this.listeners) {
      l()
    }
  }
}
