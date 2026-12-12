// Copyright (c) 2026 SLOPUS Team
import type { ChatMessage, CheckReport, Sharing } from '../api/types'
import { unreachable } from '../lib/ops'
import type { EditorState, PeopleAction } from './editorState'

// Часть редуктора редактора (editorState.ts): чат, участники совместной правки и доступ к проекту.

function onMessage(s: EditorState, message: ChatMessage): EditorState {
  if (s.messages.some(m => m.id === message.id)) {
    return s
  }
  return { ...s, messages: [...s.messages, message] }
}

function onSharing(s: EditorState, sharing: Sharing): EditorState {
  if (!s.project) {
    return s
  }
  return { ...s, project: { ...s.project, ...sharing } }
}

function onCheck(s: EditorState, report: CheckReport | null): EditorState {
  // Отчёт по более старой ревизии, пришедший позже, не затирает свежий.
  if (report !== null && s.check !== null && report.revision < s.check.revision) {
    return s
  }
  return { ...s, check: report }
}

// Чат, участники и доступ к проекту.
export function reducePeople(s: EditorState, a: PeopleAction): EditorState {
  switch (a.type) {
    case 'message': {
      return onMessage(s, a.message)
    }
    case 'me': {
      return { ...s, me: { conn: a.conn, principal: a.principal } }
    }
    case 'presence': {
      return { ...s, presence: a.users }
    }
    case 'sharing': {
      return onSharing(s, a.sharing)
    }
    case 'revoked': {
      return { ...s, revoked: true, pending: [], presence: [] }
    }
    case 'check': {
      return onCheck(s, a.report)
    }
    default: {
      return unreachable(a)
    }
  }
}
