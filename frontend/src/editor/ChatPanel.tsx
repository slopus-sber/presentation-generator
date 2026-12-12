// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import type { ChatMessage, RunInfo, Slide } from '../api/types'
import { VoiceButton } from '../components/VoiceButton'
import { joinText, useVoice, voiceSupported, type Voice } from '../lib/useVoice'
import { TargetChips } from './ChatTargets'
import type { Targets } from './useTargets'

const SUGGESTIONS = ['Сократи текст на слайдах', 'Добавь слайд с выводами', 'Сделай тон официальнее', 'Раздели самый длинный слайд на два']

const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })

type Props = {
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

type BubbleProps = { m: ChatMessage; actions: boolean } & Pick<Props, 'canUndoAi' | 'onUndoAi' | 'onShowAi'>

function Bubble({ m, actions, canUndoAi, onUndoAi, onShowAi }: BubbleProps) {
  // одинаковые имена вложений показываем один раз (они же — ключи списка)
  const files = [...new Set(m.meta.files ?? [])]
  const targets = m.meta.targets ?? []
  return (
    <li className={`bubble ${m.role}${m.meta.error === true ? ' err' : ''}`}>
      {targets.length > 0 && (
        <ul className="bubble-targets" aria-label="Выделено на слайдах">
          {targets.map((t) => (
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
          {files.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      <time>{time.format(new Date(m.created_at))}</time>
    </li>
  )
}

function Chip({ text, onPick }: { text: string; onPick: (t: string) => void }) {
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
function Suggestions({ userEdits, onPick }: { userEdits: boolean; onPick: (t: string) => void }) {
  const [examples, setExamples] = useState(false)
  const toggle = useCallback(() => {
    setExamples((v) => !v)
  }, [])
  return (
    <>
      {(!userEdits || examples) && (
        <div className="suggest" aria-label="Примеры просьб">
          {SUGGESTIONS.map((s) => (
            <Chip key={s} text={s} onPick={onPick} />
          ))}
        </div>
      )}
      {userEdits && (
        <button type="button" className="linkbtn examples-toggle" onClick={toggle} aria-expanded={examples}>
          {examples ? 'Скрыть примеры' : 'Примеры просьб'}
        </button>
      )}
    </>
  )
}

type FormProps = { text: string; busy: boolean; hasDeck: boolean; targeted: boolean; voice: Voice; onText: (t: string) => void; onSubmit: () => void }

function placeholder(hasDeck: boolean, targeted: boolean) {
  if (targeted) {
    return 'Что сделать с выделенным? Например: «сократи» или «сделай официальнее»'
  }
  return hasDeck ? 'Что изменить? Например: «сократи этот слайд»' : 'Опишите, что поправить в задании'
}

function ChatForm({ text, busy, hasDeck, targeted, voice, onText, onSubmit }: FormProps) {
  const submit = useCallback(
    (e: { preventDefault: () => void }) => {
      e.preventDefault()
      onSubmit()
    },
    [onSubmit],
  )
  const change = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => {
      onText(e.target.value)
    },
    [onText],
  )
  const keyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        onSubmit()
      }
    },
    [onSubmit],
  )
  return (
    <form className="chat-form" onSubmit={submit}>
      <label className="sr" htmlFor="chat-input">
        Сообщение ассистенту
      </label>
      <div className="chat-field">
        <textarea
          id="chat-input"
          value={text}
          onChange={change}
          onKeyDown={keyDown}
          placeholder={placeholder(hasDeck, targeted)}
          rows={2}
          maxLength={4000}
        />
        {voiceSupported() && <VoiceButton state={voice.state} disabled={false} onToggle={voice.toggle} />}
        <button type="submit" className="btn primary send-ico" disabled={busy || text.trim() === ''} aria-label="Отправить">
          <span className="ico send" aria-hidden="true" />
        </button>
      </div>
    </form>
  )
}

const runText = (run: RunInfo) => (run.message === '' ? (run.kind === 'edit' ? 'Выполняю просьбу…' : 'Начинаю работу…') : run.message)

function hintText(busy: boolean, hasDeck: boolean, { state }: Voice) {
  if (state === 'recording') {
    return 'Идёт запись — нажмите ■, чтобы закончить'
  }
  if (state === 'sending') {
    return 'Распознаём речь — текст появится в поле'
  }
  if (!busy) {
    return null
  }
  return hasDeck ? 'Ассистент работает — можно продолжать править вручную' : 'Ассистент готовит презентацию'
}

function ChatHint({ busy, hasDeck, voice }: { busy: boolean; hasDeck: boolean; voice: Voice }) {
  if (voice.error !== null && voice.state === 'idle') {
    return (
      <p className="chat-hint err" role="alert">
        {voice.error}
      </p>
    )
  }
  const hint = hintText(busy, hasDeck, voice)
  return hint === null ? null : <p className="chat-hint">{hint}</p>
}

// Голосовой ввод в чате: текст дописывается в поле, Enter во время записи не отправляет.
function useChatVoice(setText: (update: (current: string) => string) => void, submit: () => void) {
  const dictate = useCallback(
    (t: string) => {
      setText((current) => joinText(current, t))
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
function useSend(onSend: Props['onSend'], blocked: boolean) {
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
          setText((current) => (current === value ? '' : current))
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

// Чат с ассистентом: история запросов проекта и правки словами.
export function ChatPanel({ messages, run, hasDeck, canUndoAi, onUndoAi, onShowAi, readOnly, onSend, onClose, slides, sel }: Props) {
  const { text, setText, sending, send, submit } = useSend(onSend, run !== null)
  const lastAiEdit = messages.findLast((m) => m.role === 'assistant' && (m.meta.revision ?? 0) > 0)
  const userEdits = messages.filter((m) => m.role === 'user').length > 1
  const list = useRef<HTMLOListElement>(null)
  const busy = run !== null || sending
  const { voice, submitText } = useChatVoice(setText, submit)

  useEffect(() => {
    const el = list.current
    if (el && (messages.length > 0 || run !== null)) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    }
  }, [messages.length, run])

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
          <Bubble key={m.id} m={m} actions={m === lastAiEdit && !readOnly} canUndoAi={canUndoAi} onUndoAi={onUndoAi} onShowAi={onShowAi} />
        ))}
        {run && (
          <li className="bubble assistant working">
            <span className="spinner" aria-hidden="true" />
            <p>{runText(run)}</p>
          </li>
        )}
      </ol>
      <p className="sr" aria-live="polite">
        {run ? run.message || 'Ассистент работает' : ''}
      </p>
      {hasDeck && !busy && !readOnly && <Suggestions userEdits={userEdits} onPick={send} />}
      {readOnly ? (
        <p className="chat-hint">Просить ассистента о правках могут владелец и те, у кого доступ на редактирование.</p>
      ) : (
        <>
          {hasDeck && <TargetChips slides={slides} sel={sel} />}
          <ChatForm text={text} busy={busy} hasDeck={hasDeck} targeted={hasDeck && sel.targets.length > 0} voice={voice} onText={setText} onSubmit={submitText} />
        </>
      )}
      {!readOnly && <ChatHint busy={busy} hasDeck={hasDeck} voice={voice} />}
    </aside>
  )
}
