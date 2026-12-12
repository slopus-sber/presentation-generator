// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatMessage, RunInfo, Slide } from '../api/types'
import { joinText, useVoice } from '../lib/useVoice'
import { ChatForm, ChatHint } from './chat-form'
import { TargetChips } from './ChatTargets'
import type { Targets } from './useTargets'

const SUGGESTIONS = ['Сократи текст на слайдах', 'Добавь слайд с выводами', 'Сделай тон официальнее', 'Раздели самый длинный слайд на два']

const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })

interface Properties {
  messages: ChatMessage[]
  run: RunInfo | null
  hasDeck: boolean
  // Последняя правка в стеке отмены — от ассистента.
  canUndoAi: boolean
  onUndoAi: () => void
  // Нет — после перезагрузки неизвестно, какой слайд менял ассистент.
  onShowAi: (() => void) | undefined
  // Доступ только на просмотр: историю видно, писать нельзя.
  readOnly: boolean
  onSend: (text: string) => Promise<boolean>
  onClose: () => void
  slides: Slide[]
  // Элементы слайдов, выделенные для просьбы.
  sel: Targets
}

interface BubbleProperties extends Pick<Properties, 'canUndoAi' | 'onUndoAi' | 'onShowAi'> { m: ChatMessage; actions: boolean }

/** Классы пузыря: роль автора и отметка ошибки. */
function bubbleClass(m: ChatMessage): string {
  const classes = ['bubble', m.role]
  if (m.meta.error === true) {
    classes.push('err')
  }
  return classes.join(' ')
}

function Bubble({ m, actions, canUndoAi, onUndoAi, onShowAi }: Readonly<BubbleProperties>) {
  // одинаковые имена вложений показываем один раз (они же — ключи списка)
  const files = [...new Set(m.meta.files ?? [])]
  const targets = m.meta.targets ?? []
  return (
    <li className={bubbleClass(m)}>
      {targets.length > 0 && (
        <ul className="bubble-targets" aria-label="Выделено на слайдах">
          {targets.map(t => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      {m.text !== '' && <p>{m.text}</p>}
      {actions && (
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
      {files.length > 0 && (
        <ul className="att">
          {files.map(f => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      <time>{time.format(new Date(m.created_at))}</time>
    </li>
  )
}

function Chip({ text, onPick }: Readonly<{ text: string; onPick: (t: string) => void }>) {
  const click = useCallback(() => {
    onPick(text)
  }, [onPick, text])
  return (
    <button type="button" className="chip" onClick={click}>
      {text}
    </button>
  )
}

// Примеры просьб: сразу видны до первой правки, потом — по кнопке.
function Suggestions({ userEdits, onPick }: Readonly<{ userEdits: boolean; onPick: (t: string) => void }>) {
  const [examples, setExamples] = useState(false)
  const toggle = useCallback(() => {
    setExamples(v => !v)
  }, [])
  return (
    <>
      {(!userEdits || examples) && (
        <div className="suggest" aria-label="Примеры просьб">
          {SUGGESTIONS.map(s => (
            <Chip key={s} text={s} onPick={onPick} />
          ))}
        </div>
      )}
      {userEdits && (
        <button type="button" className="linkbtn examples-toggle" onClick={toggle} aria-expanded={examples}>
          {examples && 'Скрыть примеры'}
          {!examples && 'Примеры просьб'}
        </button>
      )}
    </>
  )
}

function runText(run: RunInfo): string {
  if (run.message !== '') {
    return run.message
  }
  if (run.kind === 'edit') {
    return 'Выполняю просьбу…'
  }
  return 'Начинаю работу…'
}

/** Для экранного диктора: что делает ассистент. */
function liveText(run: RunInfo | null): string {
  if (!run) {
    return ''
  }
  return run.message || 'Ассистент работает'
}

// Голосовой ввод в чате: текст дописывается в поле, Enter во время записи не отправляет.
function useChatVoice(setText: (update: (current: string) => string) => void, submit: () => void) {
  const dictate = useCallback(
    (t: string) => {
      setText(current => joinText(current, t))
    },
    [setText],
  )
  const voice = useVoice(dictate)
  const submitText = useCallback(() => {
    if (voice.state === 'idle') {
      submit()
    }
  }, [voice.state, submit])
  return { voice, submitText }
}

// Отправка сообщения: поле очищается, только если сервер принял просьбу и отправлен набранный текст.
/** Поле после отправки: пустое, если в нём всё ещё отправленный текст. */
function clearSent(current: string, sent: string): string {
  if (current === sent) {
    return ''
  }
  return current
}

function useSend(onSend: Properties['onSend'], blocked: boolean) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const send = useCallback(
    (value: string) => {
      const t = value.trim()
      if (t === '' || blocked || sending) {
        return
      }
      void (async () => {
        setSending(true)
        const ok = await onSend(t)
        setSending(false)
        // Пример просьбы не стирает набранный текст: поле очищаем, только если в нём отправленный текст
        if (ok) {
          setText(current => clearSent(current, value))
        }
      })()
    },
    [onSend, blocked, sending],
  )
  const submit = useCallback(() => {
    send(text)
  }, [send, text])
  return { text, setText, sending, send, submit }
}

type ListProperties = Pick<Properties, 'messages' | 'run' | 'readOnly' | 'canUndoAi' | 'onUndoAi' | 'onShowAi'>

// История чата; новое сообщение прокручивает список вниз.
function ChatList({ messages, run, readOnly, canUndoAi, onUndoAi, onShowAi }: Readonly<ListProperties>) {
  const lastAiEdit = messages.findLast(m => m.role === 'assistant' && (m.meta.revision ?? 0) > 0)
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const element = list.current
    if (element && (messages.length > 0 || run !== null)) {
      element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
    }
  }, [messages.length, run])
  return (
    <ol className="chat-list" ref={list}>
      {messages.map(m => (
        <Bubble key={m.id} m={m} actions={m === lastAiEdit && !readOnly} canUndoAi={canUndoAi} onUndoAi={onUndoAi} onShowAi={onShowAi} />
      ))}
      {run && (
        <li className="bubble assistant working">
          <span className="spinner" aria-hidden="true" />
          <p>{runText(run)}</p>
        </li>
      )}
    </ol>
  )
}

// Чат с ассистентом: история запросов проекта и правки словами.
export function ChatPanel({ messages, run, hasDeck, canUndoAi, onUndoAi, onShowAi, readOnly, onSend, onClose, slides, sel }: Readonly<Properties>) {
  const { text, setText, sending, send, submit } = useSend(onSend, run !== null)
  const userEdits = messages.filter(m => m.role === 'user').length > 1
  const busy = run !== null || sending
  const { voice, submitText } = useChatVoice(setText, submit)
  const targeted = hasDeck && sel.targets.length > 0

  return (
    <aside className="chat" aria-label="Чат с ассистентом">
      <div className="chat-head">
        <h2>Ассистент</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Скрыть чат" title="Скрыть чат">
          <span className="ico close" aria-hidden="true" />
        </button>
      </div>
      <ChatList messages={messages} run={run} readOnly={readOnly} canUndoAi={canUndoAi} onUndoAi={onUndoAi} onShowAi={onShowAi} />
      <p className="sr" aria-live="polite">
        {liveText(run)}
      </p>
      {hasDeck && !busy && !readOnly && <Suggestions userEdits={userEdits} onPick={send} />}
      {readOnly && <p className="chat-hint">Просить ассистента о правках могут владелец и те, у кого доступ на редактирование.</p>}
      {!readOnly && (
        <>
          {hasDeck && <TargetChips slides={slides} sel={sel} />}
          <ChatForm text={text} busy={busy} hasDeck={hasDeck} targeted={targeted} voice={voice} onText={setText} onSubmit={submitText} />
          <ChatHint busy={busy} hasDeck={hasDeck} voice={voice} />
        </>
      )}
    </aside>
  )
}
