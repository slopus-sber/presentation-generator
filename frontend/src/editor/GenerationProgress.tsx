import { useEffect, useState } from 'react'
import type { Project, RunInfo } from '../api/types'

const stepClass = (i: number, current: number) => {
  if (i < current) {
    return 'done'
  }
  return i === current ? 'now' : ''
}

export function GenerationProgress({ stage, stages, message, queued }: { stage: number; stages: string[]; message: string; queued: boolean }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => {
      setSeconds((s) => s + 1)
    }, 1000)
    return () => {
      window.clearInterval(t)
    }
  }, [])
  const current = queued ? -1 : stage
  return (
    <div className="gen-box">
      <h1>Готовим презентацию</h1>
      <p className="timer-line">
        Прошло <span className="timer">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</span> · обычно 1–3 минуты
      </p>
      <p className="lead" aria-live="polite">
        {message || (queued ? 'Ставим запрос в очередь' : 'Работаем')}
      </p>
      <ol className="steps">
        {stages.map((s, i) => (
          <li key={s} className={stepClass(i, current)}>
            <span className="dot" aria-hidden="true" />
            {s}
          </li>
        ))}
      </ol>
      <p className="hint">Можно закрыть вкладку: презентация сохранится в разделе «Мои презентации».</p>
      <div className="ghost-slides" aria-hidden="true">
        <div />
        <div />
        <div />
      </div>
    </div>
  )
}

const DEFAULT_STAGES = ['Читаем материалы', 'Скрываем персональные данные', 'Находим цифры и даты', 'Составляем слайды', 'Проверяем слайды', 'Готовим редактор']

// Документа ещё нет: загрузка, ошибка генерации или ход генерации.
export function NoDeck({ project, run, chatOpen, onOpenChat }: { project: Project | null; run: RunInfo | null; chatOpen: boolean; onOpenChat: () => void }) {
  if (project === null) {
    return (
      <div className="gen-box">
        <p className="lead">Загружаем презентацию…</p>
      </div>
    )
  }
  if (project.status === 'error' && !run) {
    return (
      <div className="gen-box">
        <h1>Не получилось подготовить презентацию</h1>
        <p className="lead">Причина — в чате справа. Уточните запрос в чате, и ассистент попробует ещё раз с теми же материалами.</p>
        {!chatOpen && (
          <button type="button" className="btn primary" onClick={onOpenChat}>
            Открыть чат
          </button>
        )}
      </div>
    )
  }
  return <GenerationProgress stage={run?.stage ?? 0} stages={run?.stages ?? DEFAULT_STAGES} message={run?.message ?? ''} queued={!run || run.status === 'queued'} />
}
