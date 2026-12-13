// Copyright (c) 2026 SLOPUS Team
import { useCallback, useState } from 'react'
import type { ChatMessage, Project } from '../api/types'

const RETRY_TEXT = 'Попробуй ещё раз.'

// Причина последней ошибки генерации — сообщение ассистента с пометкой error.
const lastError = (messages: ChatMessage[]) => messages.findLast(message => message.role === 'assistant' && message.meta.error === true)?.text ?? ''

interface Properties {
  project: Project | null
  messages: ChatMessage[]
  chatOpen: boolean
  readOnly: boolean
  onOpenChat: () => void
  onRetry: (text: string) => Promise<boolean>
}

// Документа нет и генерация не идёт: загрузка проекта или ошибка генерации с повтором.
export function NoDeck({ project, messages, chatOpen, readOnly, onOpenChat, onRetry }: Readonly<Properties>) {
  const [retrying, setRetrying] = useState(false)
  const retry = useCallback(() => {
    setRetrying(true)
    void (async () => {
      await onRetry(RETRY_TEXT)
      setRetrying(false)
    })()
  }, [onRetry])
  if (project === null) {
    return (
      <div className="gen-box">
        <p className="lead">Загружаем презентацию…</p>
      </div>
    )
  }
  const reason = lastError(messages)
  return (
    <div className="gen-box gen-error" role="alert">
      <h1>Не получилось подготовить презентацию</h1>
      {reason !== '' && <p className="gen-reason">{reason}</p>}
      <p className="lead">Попробуйте ещё раз с теми же материалами или уточните запрос в чате.</p>
      {!readOnly && (
        <div className="gen-actions">
          <button type="button" className="btn primary" onClick={retry} disabled={retrying}>
            {retrying && 'Запускаем…'}
            {!retrying && 'Попробовать ещё раз'}
          </button>
          {!chatOpen && (
            <button type="button" className="btn" onClick={onOpenChat}>
              Уточнить в чате
            </button>
          )}
        </div>
      )}
    </div>
  )
}
