// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type Dispatch, type RefObject } from 'react'
import { ApiError, api, errorText } from '../api/http'
import { ProjectSocket, type SocketStatus } from '../api/socket'
import type { Op, ServerEvent, Sharing, Target } from '../api/types'
import { newId } from '../lib/ops'
import { CursorHub } from './cursorHub'
import { handleEvent, type EventContext } from './editor-events'
import { initial, reducer, type Action, type EditorState } from './editorState'
import { useExports } from './useExports'

export type { EditorState, NoticeLink } from './editorState'

// Ответы сервера, после которых переподключаться бессмысленно.
const HTTP = { notFound: 404, forbidden: 403 }

// Код ответа сервера; 0 — ответа не было (нет связи).
function statusOf(error: unknown): number {
  if (error instanceof ApiError) {
    return error.status
  }
  return 0
}

// Загрузка проекта; после неё досылаем правки, которые сервер не подтвердил до обрыва связи.
function useLoad(projectId: string, dispatch: Dispatch<Action>, stateReference: RefObject<EditorState>, socketRef: RefObject<ProjectSocket | null>) {
  return useCallback(() => {
    void (async () => {
      try {
        const project = await api.project(projectId)
        dispatch({ type: 'loaded', project })
        for (const unconfirmed of stateReference.current.pending) {
          socketRef.current?.sendOps(unconfirmed.cid, project.revision, unconfirmed.ops)
        }
      } catch (error) {
        const status = statusOf(error)
        // Проекта нет или доступ закрыт: переподключаться бессмысленно.
        if (status === HTTP.notFound || status === HTTP.forbidden) {
          socketRef.current?.close()
          if (stateReference.current.project) {
            dispatch({ type: 'revoked' })
          }
        }
        dispatch({ type: 'error', error: errorText(error), status })
      }
    })()
  }, [projectId, dispatch, stateReference, socketRef])
}

function useProjectSocket(projectId: string, context: EventContext, stateReference: RefObject<EditorState>, socketRef: RefObject<ProjectSocket | null>) {
  const { dispatch, load, exports, cursors } = context
  const { onReconnect: reconnectExport } = exports
  const contextReference = useRef(context)
  useLayoutEffect(() => {
    contextReference.current = context
  })
  useEffect(() => {
    load()
    const onEvent = (event: ServerEvent) => {
      handleEvent(event, contextReference.current)
    }
    const onStatus = (status: SocketStatus) => {
      dispatch({ type: 'socket', status })
      if (status === 'denied' && stateReference.current.project) {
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
    cursors.connect(c => socket.sendCursor(c))
    return () => {
      socketRef.current?.close()
    }
  }, [projectId, load, dispatch, reconnectExport, cursors, stateReference, socketRef])
}

// Правки документа: применяем локально и отправляем; отмена и повтор — теми же правками.
function useHistory(dispatch: Dispatch<Action>, stateReference: RefObject<EditorState>, socketRef: RefObject<ProjectSocket | null>, myCidsReference: RefObject<Set<string>>) {
  const commit = useCallback((ops: Op[], label: string, history: 'push' | 'undo' | 'redo' = 'push') => {
    const current = stateReference.current
    if (ops.length === 0 || !current.deck || current.revoked || current.project?.role === 'viewer') {
      return
    }
    const cid = newId()
    myCidsReference.current.add(cid)
    dispatch({ type: 'local', ops, cid, label, history })
    socketRef.current?.sendOps(cid, stateReference.current.revision, ops)
  }, [dispatch, stateReference, socketRef, myCidsReference])

  const undo = useCallback(() => {
    const step = stateReference.current.undo.at(-1)
    if (step) {
      commit(step.inverse, step.label, 'undo')
    }
  }, [commit, stateReference])

  const redo = useCallback(() => {
    const step = stateReference.current.redo.at(-1)
    if (step) {
      commit(step.ops, step.label, 'redo')
    }
  }, [commit, stateReference])

  return { commit, undo, redo }
}

// Просьба без презентации запускает её создание, с презентацией — правку.
function runKind(state: Readonly<EditorState>): 'edit' | 'generate' {
  if (state.deck) {
    return 'edit'
  }
  return 'generate'
}

// Сообщение ассистенту из чата.
function useSend(projectId: string, dispatch: Dispatch<Action>, stateReference: RefObject<EditorState>, runEventsReference: RefObject<number>) {
  return useCallback(
    async (text: string, slide?: number, targets: Target[] = []) => {
      // Ставим «в очереди» до запроса: событие о завершении может прийти раньше ответа HTTP.
      const kind = runKind(stateReference.current)
      dispatch({ type: 'run', run: { kind, run_id: '', status: 'queued', stage: 0, message: '' } })
      const before = runEventsReference.current
      try {
        const message = await api.sendMessage(projectId, text, slide, targets)
        dispatch({ message, type: 'message' })
        return true
      } catch (error) {
        // Снимаем только свою отметку «в очереди»: пришедшее событие run свежее её.
        if (runEventsReference.current === before && stateReference.current.run?.run_id === '') {
          dispatch({ type: 'run', run: null })
        }
        dispatch({ type: 'notice', notice: errorText(error) })
        return false
      }
    },
    [projectId, dispatch, stateReference, runEventsReference],
  )
}

export function useEditor(projectId: string) {
  const [state, dispatch] = useReducer(reducer, initial)
  // Имя с Ref обязательно: по нему линтер React узнаёт ref, который хуки пишут (react/immutability).
  const socketRef = useRef<ProjectSocket | null>(null)
  const stateReference = useRef(state)
  useLayoutEffect(() => {
    stateReference.current = state
  }, [state])
  const myCidsReference = useRef(new Set<string>())
  const runEventsReference = useRef(0)
  const load = useLoad(projectId, dispatch, stateReference, socketRef)
  const exports = useExports(projectId, dispatch)
  const [cursors] = useState(() => new CursorHub())
  useProjectSocket(projectId, { dispatch, load, myCidsReference, stateReference, runEventsReference, exports, cursors }, stateReference, socketRef)

  const { commit, undo, redo } = useHistory(dispatch, stateReference, socketRef, myCidsReference)
  const send = useSend(projectId, dispatch, stateReference, runEventsReference)
  const setSharing = useCallback((sharing: Sharing) => {
    dispatch({ type: 'sharing', sharing })
  }, [])
  const notify = useCallback((notice: string) => {
    dispatch({ type: 'notice', notice })
  }, [])
  const dismissNotice = useCallback(() => {
    dispatch({ type: 'notice', notice: null })
  }, [])
  // Включает или выключает проверку по докладу. Отчёт придёт и событием всем участникам.
  const setCheck = useCallback(
    async (enabled: boolean) => {
      try {
        const { check } = await api.setCheck(projectId, enabled)
        dispatch({ type: 'check', report: check })
      } catch (error) {
        dispatch({ type: 'notice', notice: errorText(error) })
      }
    },
    [projectId],
  )

  return { state, cursors, commit, undo, redo, send, notify, setSharing, setCheck, dismissNotice, exportDeck: exports.exportDeck, exportToDisk: exports.exportToDisk }
}
