// Copyright (c) 2026 SLOPUS Team
import type { VoiceState } from '../lib/useVoice'

interface Properties {
  state: VoiceState
  disabled: boolean
  onToggle: () => void
}

const STATUS: Record<VoiceState, string> = { idle: '', recording: 'Идёт запись', sending: 'Распознаём речь' }

// Подпись кнопки и значок: во время записи кнопка её останавливает.
const LOOK: Record<VoiceState, { label: string; icon: string }> = {
  idle: { label: 'Надиктовать голосом', icon: 'mic' },
  recording: { label: 'Закончить запись', icon: 'stop' },
  sending: { label: 'Надиктовать голосом', icon: 'mic' },
}

// Круглая кнопка микрофона рядом с кнопкой отправки: на главной и в чате.
export function VoiceButton({ state, disabled, onToggle }: Readonly<Properties>) {
  const { label, icon } = LOOK[state]
  return (
    <>
      <button
        type="button"
        className={`voice icon-btn ${state}`}
        onClick={onToggle}
        disabled={disabled || state === 'sending'}
        aria-pressed={state === 'recording'}
        aria-label={label}
        title={label}
      >
        {state === 'sending' && <span className="spinner" aria-hidden="true" />}
        {state !== 'sending' && <span className={`ico ${icon}`} aria-hidden="true" />}
      </button>
      <span className="sr" aria-live="polite">
        {STATUS[state]}
      </span>
    </>
  )
}
