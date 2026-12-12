import { useEffect, useRef, useState } from 'react'
import type { ChatMessage, RunInfo } from '../api/types'

const SUGGESTIONS = ['Сократи текст на слайдах', 'Добавь слайд с выводами', 'Сделай тон официальнее', 'Раздели самый длинный слайд на два']

const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })

type Props = {
  messages: ChatMessage[]
  run: RunInfo | null
  hasDeck: boolean
  canUndoAi: boolean // последняя правка в стеке отмены — от ассистента
  onUndoAi: () => void
  // нет — после перезагрузки неизвестно, какой слайд менял ассистент
  onShowAi: (() => void) | undefined
  readOnly: boolean // доступ только на просмотр: историю видно, писать нельзя
  onSend: (text: string) => Promise<boolean>
  onClose: () => void
}

// Чат с ассистентом: история запросов проекта и правки словами.
export function ChatPanel({ messages, run, hasDeck, canUndoAi, onUndoAi, onShowAi, readOnly, onSend, onClose }: Props) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [examples, setExamples] = useState(false)
  const lastAiEdit = [...messages].reverse().find((m) => m.role === 'assistant' && m.meta?.revision)
  const userEdits = messages.filter((m) => m.role === 'user').length > 1
  const list = useRef<HTMLOListElement>(null)
  const busy = !!run || sending

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' })
  }, [messages.length, run?.message])

  const submit = async (value = text) => {
    const t = value.trim()
    if (!t || busy) {
      return
    }
    setSending(true)
    const ok = await onSend(t)
    setSending(false)
    if (ok && value === text) {
      setText('')
    }
  }

  return (
    <aside className="chat" aria-label="Чат с ассистентом">
      <div className="chat-head">
        <h2>Ассистент</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Скрыть чат" title="Скрыть чат">
          <span className="ico close" aria-hidden="true" />
        </button>
      </div>
      <ol className="chat-list" ref={list}>
        {messages.map((m) => (
          <li key={m.id} className={`bubble ${m.role}${m.meta?.error ? ' err' : ''}`}>
            {m.text && <p>{m.text}</p>}
            {m === lastAiEdit && !readOnly && (
              <div className="bubble-actions">
                {onShowAi && (
                  <button type="button" className="linkbtn" onClick={onShowAi}>
                    Показать слайд
                  </button>
                )}
                {canUndoAi && (
                  <button type="button" className="linkbtn" onClick={onUndoAi}>
                    Отменить правку
                  </button>
                )}
              </div>
            )}
            {m.meta?.files && m.meta.files.length > 0 && (
              <ul className="att">
                {[...new Set(m.meta.files)].map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            )}
            <time>{time.format(new Date(m.created_at))}</time>
          </li>
        ))}
        {run && (
          <li className="bubble assistant working">
            <span className="spinner" aria-hidden="true" />
            <p>{run.message || (run.kind === 'edit' ? 'Выполняю просьбу…' : 'Начинаю работу…')}</p>
          </li>
        )}
      </ol>
      <p className="sr" aria-live="polite">
        {run ? run.message || 'Ассистент работает' : ''}
      </p>
      {hasDeck && !busy && !readOnly && (!userEdits || examples) && (
        <div className="suggest" aria-label="Примеры просьб">
          {SUGGESTIONS.map((s) => (
            <button key={s} type="button" className="chip" onClick={() => submit(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      {hasDeck && !busy && !readOnly && userEdits && (
        <button type="button" className="linkbtn examples-toggle" onClick={() =>{  setExamples(!examples); }} aria-expanded={examples}>
          {examples ? 'Скрыть примеры' : 'Примеры просьб'}
        </button>
      )}
      {readOnly ? (
        <p className="chat-hint">Просить ассистента о правках могут владелец и те, у кого доступ на редактирование.</p>
      ) : (
        <form
          className="chat-form"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <label className="sr" htmlFor="chat-input">
            Сообщение ассистенту
          </label>
          <textarea
            id="chat-input"
            value={text}
            onChange={(e) =>{  setText(e.target.value); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submit()
              }
            }}
            placeholder={hasDeck ? 'Что изменить? Например: «сократи этот слайд»' : 'Опишите, что поправить в задании'}
            rows={2}
            maxLength={4000}
          />
          <button type="submit" className="btn primary send-ico" disabled={busy || !text.trim()} aria-label="Отправить">
            <span className="ico send" aria-hidden="true" />
          </button>
        </form>
      )}
      {!readOnly && <p className="chat-hint">{busy ? (hasDeck ? 'Ассистент работает — можно продолжать править вручную' : 'Ассистент готовит презентацию') : 'Enter — отправить, Shift+Enter — новая строка'}</p>}
    </aside>
  )
}
