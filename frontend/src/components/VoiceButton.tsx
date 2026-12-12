// Copyright (c) 2026 SLOPUS Team
import type { VoiceState } from '../lib/useVoice'

type Props = { state: VoiceState; disabled: boolean; onToggle: () => void }

const STATUS: Record<VoiceState, string> = { idle: '', recording: 'Идёт запись', sending: 'Распознаём речь' }

// Круглая кнопка микрофона рядом с кнопкой отправки: на главной и в чате.
export function VoiceButton({ state, disabled, onToggle }: Props) {
  const recording = state === 'recording'
  const label = recording ? 'Закончить запись' : 'Надиктовать голосом'
  return (
    <>
      <button
        type="button"
        className={`voice icon-btn ${state}`}
        onClick={onToggle}
        disabled={disabled || state === 'sending'}
        aria-pressed={recording}
        aria-label={label}
        title={label}
      >
        {state === 'sending' ? <span className="spinner" aria-hidden="true" /> : <span className={`ico ${recording ? 'stop' : 'mic'}`} aria-hidden="true" />}
      </button>
      <span className="sr" aria-live="polite">
        {STATUS[state]}
      </span>
    </>
  )
}
