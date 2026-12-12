// Copyright (c) 2026 SLOPUS Team
import { useCallback, type ChangeEvent, type KeyboardEvent } from 'react'
import { VoiceButton } from '../components/VoiceButton'
import { voiceSupported, type Voice } from '../lib/useVoice'

// Поле ввода чата с ассистентом (ChatPanel.tsx): текст, голосовой ввод и подсказка под полем.

interface FormProperties { text: string; busy: boolean; hasDeck: boolean; targeted: boolean; voice: Voice; onText: (t: string) => void; onSubmit: () => void }

function placeholder(hasDeck: boolean, targeted: boolean) {
  if (targeted) {
    return 'Что сделать с выделенным? Например: «сократи» или «сделай официальнее»'
  }
  if (hasDeck) {
    return 'Что изменить? Например: «сократи этот слайд»'
  }
  return 'Опишите, что поправить в задании'
}

export function ChatForm({ text, busy, hasDeck, targeted, voice, onText, onSubmit }: Readonly<FormProperties>) {
  const submit = useCallback(
    (event: { preventDefault: () => void }) => {
      event.preventDefault()
      onSubmit()
    },
    [onSubmit],
  )
  const change = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      onText(event.target.value)
    },
    [onText],
  )
  const keyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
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

/** Подсказка под полем; пустая строка — подсказки нет. */
function hintText(busy: boolean, hasDeck: boolean, { state }: Voice) {
  if (state === 'recording') {
    return 'Идёт запись — нажмите ■, чтобы закончить'
  }
  if (state === 'sending') {
    return 'Распознаём речь — текст появится в поле'
  }
  if (!busy) {
    return ''
  }
  if (hasDeck) {
    return 'Ассистент работает — можно продолжать править вручную'
  }
  return 'Ассистент готовит презентацию'
}

export function ChatHint({ busy, hasDeck, voice }: Readonly<{ busy: boolean; hasDeck: boolean; voice: Voice }>) {
  if (voice.error !== null && voice.state === 'idle') {
    return (
      <p className="chat-hint err" role="alert">
        {voice.error}
      </p>
    )
  }
  const hint = hintText(busy, hasDeck, voice)
  return hint !== '' && <p className="chat-hint">{hint}</p>
}
