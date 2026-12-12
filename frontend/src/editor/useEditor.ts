import { useCallback, useEffect, useLayoutEffect, useReducer, useRef } from 'react'
import { ApiError, api } from '../api/http'
import { ProjectSocket, type SocketStatus } from '../api/socket'
import type { ChatMessage, Deck, ExportFormat, ExportTarget, Op, PresenceUser, Project, RunInfo, Segment, ServerEvent, Sharing, Slide } from '../api/types'
import { applyOp, inverseOp, newId } from '../lib/ops'

// Состояние редактора: документ с ревизией сервера, неподтверждённые правки, стеки отмены и повтора,
// чат и текущий запуск генерации или правки. Правки применяются локально сразу и уходят по WebSocket.
// Проект могут открыть несколько человек (доступ по ссылке): их правки приходят событием ops, список
// присутствующих — событием presence, смена прав владельцем — событием access.

type Step = { ops: Op[]; inverse: Op[]; label: string }
type Pending = { cid: string; ops: Op[] }
export type NoticeLink = { href: string; label: string; external?: boolean }

export type EditorState = {
  project: Project | null
  deck: Deck | null
  revision: number
  pending: Pending[]
  undo: Step[]
  redo: Step[]
  messages: ChatMessage[]
  run: RunInfo | null
  socket: SocketStatus
  error: string | null
  // код HTTP ошибки загрузки: 404 — проекта нет, остальное — временный сбой
  errorStatus: number | null
  notice: string | null
  noticeLink: NoticeLink | null // ссылка в уведомлении, например «Открыть на Диске»
  exporting: ExportTarget | null // что сейчас собирается
  aiChange: { slideId: string | null; at: number } | null // последняя правка ассистента — к ней переходит редактор
  me: { conn: string; principal: string } | null // это соединение — чтобы не показывать себя среди соавторов
  presence: PresenceUser[]
  revoked: boolean // владелец закрыл доступ, пока проект был открыт
}

type Action =
  | { type: 'loaded'; project: Project }
  | { type: 'local'; ops: Op[]; cid: string; label: string; history: 'push' | 'undo' | 'redo' }
  | { type: 'ack'; cid: string; revision: number }
  | { type: 'remote'; ops: Op[]; revision: number; author: 'user' | 'assistant' }
  | { type: 'reset'; deck: Deck; revision: number; notice: string; cid: string }
  | { type: 'dropPending'; cid: string }
  | { type: 'deck'; deck: Deck; revision: number }
  | { type: 'message'; message: ChatMessage }
  | { type: 'run'; run: RunInfo | null }
  | { type: 'socket'; status: SocketStatus }
  | { type: 'error'; error: string | null; status?: number }
  | { type: 'notice'; notice: string | null; link?: NoticeLink | undefined }
  | { type: 'exporting'; value: ExportTarget | null }
  | { type: 'me'; conn: string; principal: string }
  | { type: 'presence'; users: PresenceUser[] }
  | { type: 'sharing'; sharing: Sharing }
  | { type: 'revoked' }

const initial: EditorState = {
  project: null,
  deck: null,
  revision: 0,
  pending: [],
  undo: [],
  redo: [],
  messages: [],
  run: null,
  socket: 'connecting',
  error: null,
  errorStatus: null,
  notice: null,
  noticeLink: null,
  exporting: null,
  aiChange: null,
  me: null,
  presence: [],
  revoked: false,
}

function replay(deck: Deck, pending: Pending[]): Deck {
  for (const p of pending) {
    deck = applyAll(deck, p.ops).deck
  }
  return deck
}

function applyAll(deck: Deck, ops: Op[]): { deck: Deck; inverse: Op[] } {
  const inverse: Op[] = []
  for (const op of ops) {
    inverse.unshift(inverseOp(deck, op))
    deck = applyOp(deck, op)
  }
  return { deck, inverse }
}

const EXPORT_TIMEOUT_MS = 4 * 60_000

const segText = (segs: Segment[]) => segs.map((x) => x.text).join('')

/** Содержимое слайда для сравнения: только видимый текст и вид, без служебных полей. */
function slideKey(s: Slide): string {
  const t = segText
  return JSON.stringify([s.kind, t(s.title), t(s.subtitle), s.items.map((i) => [t(i.value), t(i.text)]), s.notes, s.transition ?? 'none'])
}

/** Отказ сервера понятными словами: без технических id слайдов. */
function rejectNotice(error: string): string {
  if (/Слайд \w+ не найден/u.test(error)) {
    return 'Правка не сохранилась: слайд уже удалил другой участник. Показываем актуальную версию.'
  }
  if (error.includes('уже есть')) {
    return 'Правка уже сохранена. Показываем актуальную версию.'
  }
  return `Правка не сохранилась: ${error.replace(/\.$/u, '')}. Показываем последнюю сохранённую версию.`
}

function reducer(s: EditorState, a: Action): EditorState {
  switch (a.type) {
    case 'loaded': {
      const p = a.project
      // Неподтверждённые правки накладываем поверх свежего документа и дошлём их заново.
      // Операции идемпотентны (см. lib/ops.ts), поэтому уже применённая сервером правка не задвоится.
      const deck = p.deck ? replay(p.deck, s.pending) : null
      const run = p.active_run && p.active_run.status !== 'done' && p.active_run.status !== 'error' ? p.active_run : null
      return { ...s, project: p, deck, revision: p.revision, messages: p.messages, run, error: null, errorStatus: null }
    }
    case 'local': {
      if (!s.deck) {
        return s
      }
      const { deck, inverse } = applyAll(s.deck, a.ops)
      const pending = [...s.pending, { cid: a.cid, ops: a.ops }]
      if (a.history === 'undo') {
        // отменённый шаг уходит в стек повтора
        const top = s.undo.at(-1)
        if (!top) {
          return { ...s, deck, pending }
        }
        return { ...s, deck, pending, undo: s.undo.slice(0, -1), redo: [...s.redo, { ops: top.ops, inverse: a.ops, label: top.label }] }
      }
      if (a.history === 'redo') {
        const top = s.redo.at(-1)
        if (!top) {
          return { ...s, deck, pending }
        }
        return { ...s, deck, pending, redo: s.redo.slice(0, -1), undo: [...s.undo, { ops: a.ops, inverse, label: top.label }] }
      }
      return { ...s, deck, pending, undo: [...s.undo.slice(-99), { ops: a.ops, inverse, label: a.label }], redo: [] }
    }
    case 'ack':
      return { ...s, revision: Math.max(s.revision, a.revision), pending: s.pending.filter((p) => p.cid !== a.cid) }
    case 'remote': {
      if (!s.deck) {
        return s
      }
      const applied = applyAll(s.deck, a.ops)
      const inverse = applied.inverse
      let deck = applied.deck
      // Замена всех слайдов стирает и неподтверждённые локальные правки. Сервер применит их после неё,
      // поэтому и здесь накладываем их заново — иначе редактор разойдётся с сервером.
      if (s.pending.length > 0 && a.ops.some((op) => op.type === 'replace_slides')) {
        deck = replay(deck, s.pending)
      }
      // Правку ассистента можно отменить так же, как свою.
      if (a.author !== 'assistant') {
        return { ...s, deck, revision: Math.max(s.revision, a.revision) }
      }
      // Сравниваем без учёта порядка ключей и пустых полей: сервер сериализует слайды по-своему
      const before = new Map(s.deck.slides.map((x) => [x.id, slideKey(x)]))
      const changed = deck.slides.find((x) => before.get(x.id) !== slideKey(x))
      return {
        ...s,
        deck,
        revision: Math.max(s.revision, a.revision),
        undo: [...s.undo.slice(-99), { ops: a.ops, inverse, label: 'правка ассистента' }],
        redo: [],
        aiChange: { slideId: changed?.id ?? null, at: Date.now() },
      }
    }
    case 'reset': {
      // Отклонённую правку выбрасываем, остальные неподтверждённые накладываем на версию сервера:
      // сервер мог применить их уже после отказа, и их собственные события ops мы пропускаем как свои.
      const pending = s.pending.filter((p) => p.cid !== a.cid)
      return { ...s, deck: replay(a.deck, pending), revision: a.revision, pending, undo: [], redo: [], notice: a.notice, noticeLink: null }
    }
    case 'dropPending':
      return { ...s, pending: s.pending.filter((p) => p.cid !== a.cid) }
    case 'deck':
      return { ...s, deck: a.deck, revision: a.revision, pending: [], undo: [], redo: [] }
    case 'message':
      return s.messages.some((m) => m.id === a.message.id) ? s : { ...s, messages: [...s.messages, a.message] }
    case 'run':
      return { ...s, run: a.run }
    case 'socket':
      return { ...s, socket: a.status }
    case 'error':
      return { ...s, error: a.error, errorStatus: a.status ?? null }
    case 'notice':
      return { ...s, notice: a.notice, noticeLink: a.link ?? null }
    case 'exporting':
      return { ...s, exporting: a.value }
    case 'me':
      return { ...s, me: { conn: a.conn, principal: a.principal } }
    case 'presence':
      return { ...s, presence: a.users }
    case 'sharing':
      return s.project ? { ...s, project: { ...s.project, ...a.sharing } } : s
    case 'revoked':
      return { ...s, revoked: true, pending: [], presence: [] }
  }
}

export function useEditor(projectId: string) {
  const [state, dispatch] = useReducer(reducer, initial)
  const socket = useRef<ProjectSocket | null>(null)
  const stateRef = useRef(state)
  useLayoutEffect(() => {
    stateRef.current = state
  }, [state])
  const myCids = useRef(new Set<string>())
  const waitingExport = useRef<ExportFormat | null>(null)
  const waitingDisk = useRef(false)
  const exportTimer = useRef<number | undefined>(undefined)
  // сколько событий run пришло: send не затрёт более свежее состояние
  const runEvents = useRef(0)

  const load = useCallback(async () => {
    try {
      const project = await api.project(projectId)
      dispatch({ type: 'loaded', project })
      // дослать правки, которые сервер не подтвердил до обрыва связи
      for (const p of stateRef.current.pending) {
        socket.current?.sendOps(p.cid, project.revision, p.ops)
      }
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0
      // Проекта нет или доступ закрыт: переподключаться бессмысленно
      if (status === 404 || status === 403) {
        socket.current?.close()
        if (stateRef.current.project) {
          dispatch({ type: 'revoked' })
        }
      }
      dispatch({ type: 'error', error: (e as Error).message, status })
    }
  }, [projectId])

  const download = useCallback((exportId: string) => {
    const a = document.createElement('a')
    a.href = api.exportUrl(exportId)
    a.download = ''
    document.body.append(a)
    a.click()
    a.remove()
  }, [])

  useEffect(() => {
    load()
    const onEvent = (e: ServerEvent) => {
      switch (e.t) {
        case 'ack':
          dispatch({ type: 'ack', cid: e.cid, revision: e.revision })
          break
        case 'reject': {
          const cid = e.cid ?? ''
          if (e.deck) {
            dispatch({ type: 'reset', deck: e.deck, revision: e.revision ?? 0, cid, notice: rejectNotice(e.error) })
          }
          else {
            // Без документа (нет прав, неверный формат): правку больше не досылаем и сверяемся с сервером
            if (cid) {
              dispatch({ type: 'dropPending', cid })
            }
            dispatch({ type: 'notice', notice: rejectNotice(e.error) })
            void load()
          }
          break
        }
        case 'ops':
          if (e.cid && myCids.current.has(e.cid)) {break} // своя правка уже применена локально
          if (e.revision <= stateRef.current.revision) {
            // Рассылка пришла позже подтверждения более новой правки: применять поверх нельзя — перечитываем документ.
            void load()
            break
          }
          dispatch({ type: 'remote', ops: e.ops, revision: e.revision, author: e.author })
          break
        case 'deck':
          dispatch({ type: 'deck', deck: e.deck, revision: e.revision })
          load()
          break
        case 'message':
          dispatch({ type: 'message', message: e.message })
          break
        case 'run':
          if (e.kind === 'export') {
            if (e.status === 'error' && !waitingDisk.current) {
              waitingExport.current = null
              window.clearTimeout(exportTimer.current)
              dispatch({ type: 'exporting', value: null })
            }
            break
          }
          runEvents.current++
          dispatch({ type: 'run', run: e.status === 'done' || e.status === 'error' ? null : e })
          // Генерация не удалась или закончилась без документа (событие deck не придёт):
          // перечитываем проект, чтобы показать результат, ошибку и причину
          if ((e.status === 'done' || e.status === 'error') && (!stateRef.current.deck || (e.kind === 'generate' && e.status === 'error'))) {
            void load()
          }
          break
        case 'hello':
          dispatch({ type: 'me', conn: e.conn, principal: e.principal })
          break
        case 'presence':
          dispatch({ type: 'presence', users: e.users })
          break
        case 'access':
          if (e.role === null) {
            dispatch({ type: 'revoked' })
          }
          else {load()} // роль или режим ссылки изменились — перечитываем проект с новыми правами
          break
        case 'disk':
          if (!waitingDisk.current) {
            break
          }
          waitingDisk.current = false
          dispatch({ type: 'exporting', value: null })
          if (e.ok) {
            dispatch({ type: 'notice', notice: `Сохранено на Яндекс Диск: «${e.name}»`, link: e.url ? { href: e.url, label: 'Открыть в Яндекс Документах', external: true } : undefined })
          }
          else if (e.reconnect)
            {dispatch({ type: 'notice', notice: e.error ?? 'Подключите Яндекс Диск заново.', link: { href: api.yandexLoginUrl(`/p/${projectId}?then=disk`), label: 'Подключить заново' } })}
          else {
            dispatch({ type: 'notice', notice: e.error ?? 'Не получилось сохранить на Яндекс Диск.' })
          }
          break
        case 'export':
          if (!waitingExport.current || (e.format && e.format !== waitingExport.current)) {
            break
          }
          {
            const format = waitingExport.current
            waitingExport.current = null
            window.clearTimeout(exportTimer.current)
            dispatch({ type: 'exporting', value: null })
            if (e.ok && e.export_id) {
              download(e.export_id)
            }
            else {
              dispatch({ type: 'notice', notice: `Не получилось собрать ${format.toUpperCase()}: ${e.error ?? 'попробуйте ещё раз'}` })
            }
          }
          break
      }
    }
    const onStatus = (status: SocketStatus) => {
      dispatch({ type: 'socket', status })
      if (status === 'denied' && stateRef.current.project) {
        dispatch({ type: 'revoked' })
      }
    }
    // После переподключения событие о готовом файле могло потеряться — спрашиваем ещё раз
    const onReconnect = () => {
      void load()
      const format = waitingExport.current
      if (format) {
        void (async () => {
          try {
            const res = await api.requestExport(projectId, format)
            if (res.ready && res.export_id !== undefined && waitingExport.current === format) {
              waitingExport.current = null
              window.clearTimeout(exportTimer.current)
              dispatch({ type: 'exporting', value: null })
              download(res.export_id)
            }
          } catch {
            // нет связи — дождёмся события export или таймаута
          }
        })()
      }
    }
    socket.current = new ProjectSocket(projectId, onEvent, onStatus, onReconnect)
    return () => {
      socket.current?.close()
      window.clearTimeout(exportTimer.current)
    }
  }, [projectId, load, download])

  const commit = useCallback((ops: Op[], label: string, history: 'push' | 'undo' | 'redo' = 'push') => {
    const s = stateRef.current
    if (ops.length === 0 || !s.deck || s.revoked || s.project?.role === 'viewer') {
      return
    }
    const cid = newId()
    myCids.current.add(cid)
    dispatch({ type: 'local', ops, cid, label, history })
    socket.current?.sendOps(cid, stateRef.current.revision, ops)
  }, [])

  const undo = useCallback(() => {
    const step = stateRef.current.undo.at(-1)
    if (step) {
      commit(step.inverse, step.label, 'undo')
    }
  }, [commit])

  const redo = useCallback(() => {
    const step = stateRef.current.redo.at(-1)
    if (step) {
      commit(step.ops, step.label, 'redo')
    }
  }, [commit])

  const send = useCallback(
    async (text: string, slide?: number) => {
      // Ставим «в очереди» до запроса: событие о завершении может прийти раньше ответа HTTP
      const kind = stateRef.current.deck ? 'edit' : 'generate'
      dispatch({ type: 'run', run: { run_id: '', kind, status: 'queued', stage: 0, message: '' } })
      const before = runEvents.current
      try {
        const msg = await api.sendMessage(projectId, text, slide)
        dispatch({ type: 'message', message: msg })
        return true
      } catch (e) {
        // Снимаем только свою отметку «в очереди»: пришедшее событие run свежее её
        if (runEvents.current === before && stateRef.current.run?.run_id === '') {
          dispatch({ type: 'run', run: null })
        }
        dispatch({ type: 'notice', notice: (e as Error).message })
        return false
      }
    },
    [projectId],
  )

  const exportDeck = useCallback(
    async (format: ExportFormat) => {
      dispatch({ type: 'exporting', value: format })
      try {
        const res = await api.requestExport(projectId, format)
        if (res.ready && res.export_id) {
          dispatch({ type: 'exporting', value: null })
          download(res.export_id)
        } else {
          waitingExport.current = format
          // Сборка не должна блокировать кнопку навсегда, если событие о готовности потерялось
          window.clearTimeout(exportTimer.current)
          exportTimer.current = window.setTimeout(() => {
            if (waitingExport.current !== format) {
              return
            }
            waitingExport.current = null
            dispatch({ type: 'exporting', value: null })
            dispatch({ type: 'notice', notice: `${format.toUpperCase()} собирается дольше обычного. Попробуйте скачать ещё раз через минуту.` })
          }, EXPORT_TIMEOUT_MS)
        }
      } catch (e) {
        dispatch({ type: 'exporting', value: null })
        dispatch({ type: 'notice', notice: (e as Error).message })
      }
    },
    [projectId, download],
  )

  // PPTX — в папку приложения на Яндекс Диске; без подключённого Диска — сначала вход через Яндекс ID
  const exportToDisk = useCallback(async () => {
    const login = () =>{  window.location.assign(api.yandexLoginUrl(`/p/${projectId}?then=disk`)); }
    dispatch({ type: 'exporting', value: 'disk' })
    try {
      const status = await api.yandexStatus()
      if (!status.connected) {
         login(); return;
      }
      waitingDisk.current = true
      await api.requestExport(projectId, 'pptx', 'yandex_disk')
    } catch (e) {
      waitingDisk.current = false
      if (e instanceof ApiError && e.status === 409 && e.message.includes('Яндекс')) {
         login(); return;
      }
      dispatch({ type: 'exporting', value: null })
      dispatch({ type: 'notice', notice: (e as Error).message })
    }
  }, [projectId])

  const setSharing = useCallback((sharing: Sharing) =>{  dispatch({ type: 'sharing', sharing }); }, [])
  const notify = useCallback((notice: string) =>{  dispatch({ type: 'notice', notice }); }, [])

  return { state, commit, undo, redo, send, exportDeck, exportToDisk, notify, setSharing, dismissNotice: () =>{  dispatch({ type: 'notice', notice: null }); } }
}
