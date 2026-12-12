// Copyright (c) 2026 SLOPUS Team
import type { Dispatch, RefObject } from 'react'
import type { ServerEvent } from '../api/types'
import type { CursorHub } from './cursorHub'
import { rejectNotice, type Action, type EditorState } from './editorState'
import type { useExports } from './useExports'

// События канала проекта (useEditor.ts): подтверждения и отказы, чужие правки, чат, запуски,
// присутствие, курсоры, права и экспорт.

type Exports = ReturnType<typeof useExports>

export interface EventContext {
  dispatch: Dispatch<Action>
  load: () => void
  myCidsReference: RefObject<Set<string>>
  stateReference: RefObject<EditorState>
  // Сколько событий run пришло: send не затрёт более свежее состояние.
  runEventsReference: RefObject<number>
  exports: Exports
  cursors: CursorHub
}

function onReject(event: Extract<ServerEvent, { t: 'reject' }>, context: EventContext) {
  const cid = event.cid ?? ''
  if (event.deck) {
    context.dispatch({ cid, type: 'reset', deck: event.deck, revision: event.revision ?? 0, notice: rejectNotice(event.error) })
    return
  }
  // Без документа (нет прав, неверный формат): правку больше не досылаем и сверяемся с сервером.
  if (cid !== '') {
    context.dispatch({ type: 'dropPending', cid })
  }
  context.dispatch({ type: 'notice', notice: rejectNotice(event.error) })
  context.load()
}

function onRun(event: Extract<ServerEvent, { t: 'run' }>, context: EventContext) {
  if (event.kind === 'export') {
    if (event.status === 'error') {
      context.exports.onRunError()
    }
    return
  }
  context.runEventsReference.current += 1
  const finished = event.status === 'done' || event.status === 'error'
  if (finished) {
    context.dispatch({ type: 'run', run: null })
  } else {
    context.dispatch({ type: 'run', run: event })
  }
  // Генерация не удалась или закончилась без документа (событие deck не придёт):
  // перечитываем проект, чтобы показать результат, ошибку и причину.
  if (finished && (!context.stateReference.current.deck || (event.kind === 'generate' && event.status === 'error'))) {
    context.load()
  }
}

function onOps(event: Extract<ServerEvent, { t: 'ops' }>, context: EventContext) {
  // Своя правка уже применена локально.
  if (event.cid !== undefined && context.myCidsReference.current.has(event.cid)) {
    return
  }
  // Рассылка пришла позже подтверждения более новой правки: применять поверх нельзя — перечитываем документ.
  if (event.revision <= context.stateReference.current.revision) {
    context.load()
    return
  }
  context.dispatch({ type: 'remote', ops: event.ops, revision: event.revision, author: event.author })
}

// Роль или режим ссылки изменились — перечитываем проект с новыми правами.
function onAccess(event: Extract<ServerEvent, { t: 'access' }>, context: EventContext) {
  if (event.role === null) {
    context.dispatch({ type: 'revoked' })
  } else {
    context.load()
  }
}

type DocumentEventType = 'ack' | 'reject' | 'ops' | 'deck' | 'check' | 'message' | 'run'
type DocumentEvent = Extract<ServerEvent, { t: DocumentEventType }>
type SessionEvent = Exclude<ServerEvent, DocumentEvent>
// Record требует перечислить каждое событие группы: новое не потеряется при разборе.
const DOC_EVENTS: Record<DocumentEvent['t'], true> = { ack: true, reject: true, ops: true, deck: true, check: true, message: true, run: true }
const isDocumentEvent = (event: ServerEvent): event is DocumentEvent => event.t in DOC_EVENTS

// Подтверждения и отказы, чужие правки, чат и запуски.
function onDocumentEvent(event: DocumentEvent, context: EventContext) {
  const { dispatch } = context
  switch (event.t) {
    case 'ack': {
      dispatch({ type: 'ack', cid: event.cid, revision: event.revision })
      break
    }
    case 'reject': {
      onReject(event, context)
      break
    }
    case 'ops': {
      onOps(event, context)
      break
    }
    case 'deck': {
      dispatch({ type: 'deck', deck: event.deck, revision: event.revision })
      dispatch({ type: 'check', report: event.check ?? null })
      context.load()
      break
    }
    case 'check': {
      dispatch({ type: 'check', report: event.report })
      break
    }
    case 'message': {
      dispatch({ type: 'message', message: event.message })
      break
    }
    case 'run': {
      onRun(event, context)
      break
    }
  }
}

// Соединение, присутствие и курсоры, права, экспорт.
function onSessionEvent(event: SessionEvent, context: EventContext) {
  switch (event.t) {
    case 'hello': {
      context.cursors.setMe(event.conn)
      context.dispatch({ type: 'me', conn: event.conn, principal: event.principal })
      break
    }
    case 'presence': {
      context.cursors.presence(event.users)
      context.dispatch({ type: 'presence', users: event.users })
      break
    }
    case 'cursor': {
      context.cursors.receive(event)
      break
    }
    case 'access': {
      onAccess(event, context)
      break
    }
    case 'disk': {
      context.exports.onDisk(event)
      break
    }
    case 'export': {
      context.exports.onExport(event)
      break
    }
    case 'pong': {
      break
    }
  }
}

// События канала проекта.
export function handleEvent(event: ServerEvent, context: EventContext) {
  if (isDocumentEvent(event)) {
    onDocumentEvent(event, context)
  } else {
    onSessionEvent(event, context)
  }
}
