import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DraftDeck, RunInfo, Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import { AgentCursor, SkeletonSlide } from './liveParts'
import { reducedMotion, reveal, type LiveState, type LiveView } from './liveReveal'
import './live.css'

// Генерация в реальном времени: слайды появляются по мере того, как их пишет модель.
// Текст печатается, по слайду ходит курсор ассистента; когда всё напечатано, открывается редактор.

// Скорость печати, символов в секунду. Модель отдаёт слайды пачками за несколько секунд,
// поэтому печать растягивает пачку примерно на CATCHUP_SECONDS, а после готового документа
// дописывает остаток с постоянной скоростью не дольше FINISH_SECONDS.
const BASE_CPS = 70
const CATCHUP_SECONDS = 10
const FINISH_SECONDS = 6
const FINISH_MIN_CPS = 140
// Сколько последних записей показывает лента действий.
const LOG_SIZE = 5
const FRAME_MS = 33
// Шаг часов не больше секунды: после долгой паузы (вкладка в фоне) текст не выпрыгивает целиком.
const MAX_STEP_SECONDS = 1
// Сколько символов напечатано: догоняет target с переменной скоростью.
function useTypingBudget(target: number, finishing: boolean) {
  const [budget, setBudget] = useState(0)
  const live = useRef({ target, finishing, value: 0, shown: 0, finishSpeed: 0 })
  useLayoutEffect(() => {
    live.current.target = target
    live.current.finishing = finishing
  }, [target, finishing])
  // Таймер, а не requestAnimationFrame: rAF в фоновой или скрытой вкладке не тикает,
  // и редактор не открылся бы, пока пользователь не вернётся.
  useEffect(() => {
    let last = performance.now()
    const tick = () => {
      const now = performance.now()
      const s = live.current
      const dt = Math.min(MAX_STEP_SECONDS, (now - last) / 1000)
      last = now
      const remaining = s.target - s.value
      if (s.finishing && s.finishSpeed === 0) {
        s.finishSpeed = Math.max(FINISH_MIN_CPS, remaining / FINISH_SECONDS)
      }
      if (remaining > 0) {
        const catchUp = Math.max(BASE_CPS, remaining / CATCHUP_SECONDS)
        // Анимацию никто не видит (вкладка скрыта) или она мешает — показываем сразу.
        const instant = reducedMotion() || document.hidden
        const speed = instant ? remaining / Math.max(dt, Number.EPSILON) : Math.max(catchUp, s.finishSpeed)
        s.value = Math.min(s.target, s.value + speed * dt)
      }
      const shown = Math.floor(s.value)
      if (shown !== s.shown) {
        s.shown = shown
        setBudget(shown)
      }
    }
    const timer = window.setInterval(tick, FRAME_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [])
  return budget
}

function useSeconds() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => {
      setSeconds((s) => s + 1)
    }, 1000)
    return () => {
      window.clearInterval(t)
    }
  }, [])
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`
}

const MiniSlide = memo(
  ({ slide }: { slide: Slide }) => <SlideView slide={slide} />,
  (a, b) => JSON.stringify(a.slide) === JSON.stringify(b.slide),
)
MiniSlide.displayName = 'MiniSlide'

const shows = (st: LiveState | undefined) => st === 'typing' || st === 'done'

function LiveThumbs({ view, focus }: { view: LiveView; focus: number }) {
  const listRef = useRef<HTMLOListElement | null>(null)
  useEffect(() => {
    listRef.current?.children[focus]?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' })
  }, [focus])
  return (
    <ol ref={listRef} className="thumbs live-thumbs" aria-label="Слайды презентации">
      {view.slides.map((s, i) => {
        const st = view.states[i]
        return (
          <li key={s.id} className={`live-thumb ${st ?? 'pending'}${i === focus ? ' on' : ''}`}>
            <span className="tnum">{i + 1}</span>
            <div className="thumb">{shows(st) ? <MiniSlide slide={s} /> : <SkeletonSlide kind={s.kind} active={i === view.cursor} />}</div>
          </li>
        )
      })}
    </ol>
  )
}

function stepClass(i: number, current: number) {
  if (i < current) {
    return 'done'
  }
  return i === current ? 'now' : ''
}

function cursorLabel(run: RunInfo | null, view: LiveView, focus: number, finishing: boolean) {
  const st = view.states[focus]
  if (st === 'typing') {
    return focus === 0 ? 'Пишу название' : `Рисую слайд ${String(focus + 1)}`
  }
  if (finishing) {
    return 'Проверяю'
  }
  if (!run || run.status === 'queued') {
    return 'Жду очереди'
  }
  return run.stage < 3 ? 'Читаю материалы' : 'Продумываю слайды'
}

function StatusBar({ message, written, total }: { message: string; written: number; total: number }) {
  const elapsed = useSeconds()
  return (
    <header className="live-status">
      <span className="agent-dot" aria-hidden="true" />
      <p aria-live="polite">{message}</p>
      <span className="live-meta">
        {written > 0 && <span>{`Слайдов: ${String(written)} из ${String(total)}`}</span>}
        <span className="timer">{elapsed}</span>
      </span>
    </header>
  )
}

// Лента действий ассистента: этапы и готовые слайды, новые сверху.
function useActivityLog(run: RunInfo | null, view: LiveView) {
  const [log, setLog] = useState<string[]>([])
  const [logged, setLogged] = useState(0)
  const message = run?.message ?? ''
  const done = view.states.map((st, i) => (st === 'done' && i > 0 && i < view.slides.length - 1 ? i : -1)).filter((i) => i >= 0)
  const fresh = done.slice(logged).map((i) => {
    const title = view.slides[i]?.title.map((x) => x.text).join('') ?? ''
    return `Слайд ${String(i + 1)} готов${title === '' ? '' : `: «${title}»`}`
  })
  // Повтор запроса к модели заново печатает те же слайды: записи не дублируем.
  const added = [message, ...fresh].filter((entry, i, all) => entry !== '' && !log.includes(entry) && all.indexOf(entry) === i)
  if (done.length > logged) {
    setLogged(done.length)
  }
  if (added.length > 0) {
    setLog([...log, ...added])
  }
  return log.slice(-LOG_SIZE).toReversed()
}

function LiveFooter({ log, stages, stage }: { log: string[]; stages: string[]; stage: number }) {
  return (
    <>
      <ol className="live-log" aria-label="Что сделал ассистент">
        {log.map((entry, i) => (
          <li key={entry} className={i === 0 ? 'last' : ''}>
            {entry}
          </li>
        ))}
      </ol>
      <ol className="live-steps" aria-label="Этапы">
        {stages.map((s, i) => (
          <li key={s} className={stepClass(i, stage)}>
            <span className="dot" aria-hidden="true" />
            {s}
          </li>
        ))}
      </ol>
      <p className="hint">Можно закрыть вкладку: презентация сохранится в разделе «Мои презентации».</p>
    </>
  )
}

function statusText(run: RunInfo | null, finished: boolean) {
  if (finished) {
    return 'Документ проверен — дорисовываем слайды и открываем редактор'
  }
  if (!run || run.status === 'queued') {
    return 'Ставим запрос в очередь'
  }
  return run.message === '' ? 'Работаем' : run.message
}

type Props = {
  draft: DraftDeck | null
  run: RunInfo | null
  planned: number
  stages: string[]
  // Готовый документ пришёл: допечатываем быстрее и открываем редактор.
  finished: boolean
  onDone: () => void
}

export function LiveGeneration({ draft, run, planned, stages, finished, onDone }: Props) {
  const fullView = reveal(draft, planned, Number.MAX_SAFE_INTEGER)
  const budget = useTypingBudget(fullView.target, finished)
  const view = reveal(draft, planned, budget)
  const typing = view.cursor !== null && view.states[view.cursor] === 'typing'
  const focus = view.cursor ?? Math.max(0, view.states.findLastIndex((st) => st === 'done'))
  const slide = view.slides[focus]
  const frame = useRef<HTMLDivElement | null>(null)
  const done = finished && budget >= fullView.target
  useEffect(() => {
    if (done) {
      onDone()
    }
  }, [done, onDone])
  const stage = finished ? stages.length : !run || run.status === 'queued' ? -1 : run.stage
  const written = view.states.filter((st, i) => st === 'done' && i > 0 && i < view.slides.length - 1).length
  const log = useActivityLog(run, view)

  return (
    <div className="live">
      <LiveThumbs view={view} focus={focus} />
      <section className="live-stage">
        <StatusBar message={statusText(run, finished)} written={written} total={view.slides.length - 2} />
        <div ref={frame} className="stage-slide live-frame">
          {slide && shows(view.states[focus]) ? (
            <div key={slide.id} className="live-enter">
              <SlideView slide={slide} n={focus + 1} />
            </div>
          ) : (
            <SkeletonSlide kind={slide?.kind ?? 'title'} active />
          )}
          <AgentCursor frame={frame} typing={typing} label={cursorLabel(run, view, focus, finished)} />
        </div>
        <LiveFooter log={log} stages={stages} stage={stage} />
      </section>
    </div>
  )
}
