// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type Dispatch, type RefObject } from 'react'
import { ApiError, api, errorText } from '../api/http'
import { ProjectSocket, type SocketStatus } from '../api/socket'
import type { Op, ServerEvent, Sharing, Target } from '../api/types'
import { newId } from '../lib/ops'
import { CursorHub } from './cursorHub'
import { initial, reducer, rejectNotice, type Action, type EditorState } from './editorState'
import { useExports } from './useExports'

export type { EditorState, NoticeLink } from './editorState'

type Exports = ReturnType<typeof useExports>

type EventContext = {
  dispatch: Dispatch<Action>
  load: () => void
  myCidsRef: RefObject<Set<string>>
  stateRef: RefObject<EditorState>
  // Сколько событий run пришло: send не затрёт более свежее состояние.
  runEventsRef: RefObject<number>
  exports: Exports
  cursors: CursorHub
}

function onReject(e: Extract<ServerEvent, { t: 'reject' }>, ctx: EventContext) {
  const cid = e.cid ?? ''
  if (e.deck) {
    ctx.dispatch({ type: 'reset', deck: e.deck, revision: e.revision ?? 0, cid, notice: rejectNotice(e.error) })
    return
  }
  // Без документа (нет прав, неверный формат): правку больше не досылаем и сверяемся с сервером.
  if (cid !== '') {
    ctx.dispatch({ type: 'dropPending', cid })
  }
  ctx.dispatch({ type: 'notice', notice: rejectNotice(e.error) })
  ctx.load()
}

function onRun(e: Extract<ServerEvent, { t: 'run' }>, ctx: EventContext) {
  if (e.kind === 'export') {
    if (e.status === 'error') {
      ctx.exports.onRunError()
    }
    return
  }
  ctx.runEventsRef.current += 1
  const finished = e.status === 'done' || e.status === 'error'
  ctx.dispatch({ type: 'run', run: finished ? null : e })
  // Генерация не удалась или закончилась без документа (событие deck не придёт):
  // перечитываем проект, чтобы показать результат, ошибку и причину.
  if (finished && (!ctx.stateRef.current.deck || (e.kind === 'generate' && e.status === 'error'))) {
    ctx.load()
  }
}

function onOps(e: Extract<ServerEvent, { t: 'ops' }>, ctx: EventContext) {
  // Своя правка уже применена локально.
  if (e.cid !== undefined && ctx.myCidsRef.current.has(e.cid)) {
    return
  }
  // Рассылка пришла позже подтверждения более новой правки: применять поверх нельзя — перечитываем документ.
  if (e.revision <= ctx.stateRef.current.revision) {
    ctx.load()
    return
  }
  ctx.dispatch({ type: 'remote', ops: e.ops, revision: e.revision, author: e.author })
}

// Роль или режим ссылки изменились — перечитываем проект с новыми правами.
function onAccess(e: Extract<ServerEvent, { t: 'access' }>, ctx: EventContext) {
  if (e.role === null) {
    ctx.dispatch({ type: 'revoked' })
  } else {
    ctx.load()
  }
}

type DocEvent = Extract<ServerEvent, { t: 'ack' | 'reject' | 'ops' | 'deck' | 'check' | 'message' | 'run' }>
type SessionEvent = Exclude<ServerEvent, DocEvent>
// Record требует перечислить каждое событие группы: новое не потеряется при разборе.
const DOC_EVENTS: Record<DocEvent['t'], true> = { ack: true, reject: true, ops: true, deck: true, check: true, message: true, run: true }
const isDocEvent = (e: ServerEvent): e is DocEvent => e.t in DOC_EVENTS

// Подтверждения и отказы, чужие правки, чат и запуски.
function onDocEvent(e: DocEvent, ctx: EventContext) {
  const { dispatch } = ctx
  switch (e.t) {
    case 'ack':
      dispatch({ type: 'ack', cid: e.cid, revision: e.revision })
      break
    case 'reject':
      onReject(e, ctx)
      break
    case 'ops':
      onOps(e, ctx)
      break
    case 'deck':
      dispatch({ type: 'deck', deck: e.deck, revision: e.revision })
      dispatch({ type: 'check', report: e.check ?? null })
      ctx.load()
      break
    case 'check':
      dispatch({ type: 'check', report: e.report })
      break
    case 'message':
      dispatch({ type: 'message', message: e.message })
      break
    case 'run':
      onRun(e, ctx)
      break
  }
}

// Соединение, присутствие и курсоры, права, экспорт.
function onSessionEvent(e: SessionEvent, ctx: EventContext) {
  switch (e.t) {
    case 'hello':
      ctx.cursors.setMe(e.conn)
      ctx.dispatch({ type: 'me', conn: e.conn, principal: e.principal })
      break
    case 'presence':
      ctx.cursors.presence(e.users)
      ctx.dispatch({ type: 'presence', users: e.users })
      break
    case 'cursor':
      ctx.cursors.receive(e)
      break
    case 'access':
      onAccess(e, ctx)
      break
    case 'disk':
      ctx.exports.onDisk(e)
      break
    case 'export':
      ctx.exports.onExport(e)
      break
    case 'pong':
      break
  }
}

// События канала проекта.
function handleEvent(e: ServerEvent, ctx: EventContext) {
  if (isDocEvent(e)) {
    onDocEvent(e, ctx)
  } else {
    onSessionEvent(e, ctx)
  }
}

// Загрузка проекта; после неё досылаем правки, которые сервер не подтвердил до обрыва связи.
function useLoad(projectId: string, dispatch: Dispatch<Action>, stateRef: RefObject<EditorState>, socketRef: RefObject<ProjectSocket | null>) {
  return useCallback(() => {
    void (async () => {
      try {
        const project = await api.project(projectId)
        dispatch({ type: 'loaded', project })
        for (const p of stateRef.current.pending) {
          socketRef.current?.sendOps(p.cid, project.revision, p.ops)
        }
      } catch (e) {
        const status = e instanceof ApiError ? e.status : 0
        // Проекта нет или доступ закрыт: переподключаться бессмысленно.
        if (status === 404 || status === 403) {
          socketRef.current?.close()
          if (stateRef.current.project) {
            dispatch({ type: 'revoked' })
          }
        }
        dispatch({ type: 'error', error: errorText(e), status })
      }
    })()
  }, [projectId, dispatch, stateRef, socketRef])
}

function useProjectSocket(projectId: string, ctx: EventContext, stateRef: RefObject<EditorState>, socketRef: RefObject<ProjectSocket | null>) {
  const { dispatch, load, exports, cursors } = ctx
  const { onReconnect: reconnectExport } = exports
  const ctxRef = useRef(ctx)
  useLayoutEffect(() => {
    ctxRef.current = ctx
  })
  useEffect(() => {
    load()
    const onEvent = (e: ServerEvent) => {
      handleEvent(e, ctxRef.current)
    }
    const onStatus = (status: SocketStatus) => {
      dispatch({ type: 'socket', status })
      if (status === 'denied' && stateRef.current.project) {
        dispatch({ type: 'revoked' })
      }
    }
    const onReconnect = () => {
      load()
      reconnectExport()
      cursors.flush()
    }
    const socket = new ProjectSocket(projectId, onEvent, onStatus, onReconnect)
    socketRef.current = socket
    cursors.connect((c) => socket.sendCursor(c))
    return () => {
      socketRef.current?.close()
    }
  }, [projectId, load, dispatch, reconnectExport, cursors, stateRef, socketRef])
}

// Правки документа: применяем локально и отправляем; отмена и повтор — теми же правками.
function useHistory(dispatch: Dispatch<Action>, stateRef: RefObject<EditorState>, socketRef: RefObject<ProjectSocket | null>, myCidsRef: RefObject<Set<string>>) {
  const commit = useCallback((ops: Op[], label: string, history: 'push' | 'undo' | 'redo' = 'push') => {
    const s = stateRef.current
    if (ops.length === 0 || !s.deck || s.revoked || s.project?.role === 'viewer') {
      return
    }
    const cid = newId()
    myCidsRef.current.add(cid)
    dispatch({ type: 'local', ops, cid, label, history })
    socketRef.current?.sendOps(cid, stateRef.current.revision, ops)
  }, [dispatch, stateRef, socketRef, myCidsRef])

  const undo = useCallback(() => {
    const step = stateRef.current.undo.at(-1)
    if (step) {
      commit(step.inverse, step.label, 'undo')
    }
  }, [commit, stateRef])

  const redo = useCallback(() => {
    const step = stateRef.current.redo.at(-1)
    if (step) {
      commit(step.ops, step.label, 'redo')
    }
  }, [commit, stateRef])

  return { commit, undo, redo }
}

// Сообщение ассистенту из чата.
function useSend(projectId: string, dispatch: Dispatch<Action>, stateRef: RefObject<EditorState>, runEventsRef: RefObject<number>) {
  return useCallback(
    async (text: string, slide?: number, targets: Target[] = []) => {
      // Ставим «в очереди» до запроса: событие о завершении может прийти раньше ответа HTTP.
      const kind = stateRef.current.deck ? 'edit' : 'generate'
      dispatch({ type: 'run', run: { run_id: '', kind, status: 'queued', stage: 0, message: '' } })
      const before = runEventsRef.current
      try {
        const msg = await api.sendMessage(projectId, text, slide, targets)
        dispatch({ type: 'message', message: msg })
        return true
      } catch (e) {
        // Снимаем только свою отметку «в очереди»: пришедшее событие run свежее её.
        if (runEventsRef.current === before && stateRef.current.run?.run_id === '') {
          dispatch({ type: 'run', run: null })
        }
        dispatch({ type: 'notice', notice: errorText(e) })
        return false
      }
    },
    [projectId, dispatch, stateRef, runEventsRef],
  )
}

export function useEditor(projectId: string) {
  const [state, dispatch] = useReducer(reducer, initial)
  const socketRef = useRef<ProjectSocket | null>(null)
  const stateRef = useRef(state)
  useLayoutEffect(() => {
    stateRef.current = state
  }, [state])
  const myCidsRef = useRef(new Set<string>())
  const runEventsRef = useRef(0)
  const load = useLoad(projectId, dispatch, stateRef, socketRef)
  const exports = useExports(projectId, dispatch)
  const [cursors] = useState(() => new CursorHub())
  useProjectSocket(projectId, { dispatch, load, myCidsRef, stateRef, runEventsRef, exports, cursors }, stateRef, socketRef)

  const { commit, undo, redo } = useHistory(dispatch, stateRef, socketRef, myCidsRef)
  const send = useSend(projectId, dispatch, stateRef, runEventsRef)
  const setSharing = useCallback((sharing: Sharing) => {
    dispatch({ type: 'sharing', sharing })
  }, [])
  const notify = useCallback((notice: string) => {
    dispatch({ type: 'notice', notice })
  }, [])
  const dismissNotice = useCallback(() => {
    dispatch({ type: 'notice', notice: null })
  }, [])

  return { state, cursors, commit, undo, redo, send, exportDeck: exports.exportDeck, exportToDisk: exports.exportToDisk, notify, setSharing, dismissNotice }
}
