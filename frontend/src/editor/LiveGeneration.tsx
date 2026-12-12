// Copyright (c) 2026 SLOPUS Team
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
// Этапы до этого номера — чтение материалов, дальше модель продумывает слайды.
const READING_STAGES = 3

/** Класс, если условие выполнено, иначе пусто. */
function classIf(on: boolean, name: string): string {
  if (on) {
    return name
  }
  return ''
}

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
        let speed = Math.max(catchUp, s.finishSpeed)
        if (instant) {
          speed = remaining / Math.max(dt, Number.EPSILON)
        }
        s.value = Math.min(s.target, s.value + speed * dt)
      }
      const shown = Math.floor(s.value)
      if (shown !== s.shown) {
        s.shown = shown
        setBudget(shown)
      }
    }
    const timer = globalThis.setInterval(tick, FRAME_MS)
    return () => {
      globalThis.clearInterval(timer)
    }
  }, [])
  return budget
}

function useSeconds() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = globalThis.setInterval(() => {
      setSeconds(s => s + 1)
    }, 1000)
    return () => {
      globalThis.clearInterval(timer)
    }
  }, [])
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`
}

const MiniSlide = memo(
  ({ slide }: Readonly<{ slide: Slide }>) => <SlideView slide={slide} />,
  (a, b) => JSON.stringify(a.slide) === JSON.stringify(b.slide),
)
MiniSlide.displayName = 'MiniSlide'

const shows = (st: LiveState | undefined) => st === 'typing' || st === 'done'

/** Плавная прокрутка, если пользователь не отключил анимацию. */
function scrollBehavior(): ScrollBehavior {
  if (reducedMotion()) {
    return 'auto'
  }
  return 'smooth'
}

/** Содержательный слайд дописан: не титульный и не финальный. */
const isWritten = (st: LiveState | undefined, index: number, count: number) => st === 'done' && index > 0 && index < count - 1

function LiveThumbs({ view, focus }: Readonly<{ view: LiveView; focus: number }>) {
  const listReference = useRef<HTMLOListElement | null>(null)
  useEffect(() => {
    listReference.current?.children[focus]?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() })
  }, [focus])
  return (
    <ol ref={listReference} className="thumbs live-thumbs" aria-label="Слайды презентации">
      {view.slides.map((s, index) => {
        const st = view.states[index]
        return (
          <li key={s.id} className={['live-thumb', st ?? 'pending', classIf(index === focus, 'on')].join(' ').trim()}>
            <span className="tnum">{index + 1}</span>
            <div className="thumb">
              {shows(st) && <MiniSlide slide={s} />}
              {!shows(st) && <SkeletonSlide kind={s.kind} active={index === view.cursor} />}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function stepClass(index: number, current: number) {
  if (index < current) {
    return 'done'
  }
  return classIf(index === current, 'now')
}

function cursorLabel(run: RunInfo | null, view: LiveView, focus: number, finishing: boolean) {
  const st = view.states[focus]
  if (st === 'typing' && focus === 0) {
    return 'Пишу название'
  }
  if (st === 'typing') {
    return `Рисую слайд ${String(focus + 1)}`
  }
  if (finishing) {
    return 'Дорисовываю'
  }
  if (!run || run.status === 'queued') {
    return 'Начинаю'
  }
  if (run.stage < READING_STAGES) {
    return 'Читаю материалы'
  }
  return 'Продумываю слайды'
}

function StatusBar({ message, written, total }: Readonly<{ message: string; written: number; total: number }>) {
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
  const done = [...view.states.keys()].filter(index => isWritten(view.states[index], index, view.slides.length))
  const fresh = done.slice(logged).map(index => {
    const title = view.slides[index]?.title.map(x => x.text).join('') ?? ''
    const entry = `Слайд ${String(index + 1)} готов`
    if (title === '') {
      return entry
    }
    return `${entry}: «${title}»`
  })
  // Повтор запроса к модели заново печатает те же слайды: записи не дублируем.
  const added = [message, ...fresh].filter((entry, index, all) => entry !== '' && !log.includes(entry) && all.indexOf(entry) === index)
  if (done.length > logged) {
    setLogged(done.length)
  }
  if (added.length > 0) {
    setLog([...log, ...added])
  }
  return log.slice(-LOG_SIZE).toReversed()
}

function LiveFooter({ log, stages, stage }: Readonly<{ log: string[]; stages: string[]; stage: number }>) {
  return (
    <>
      <ol className="live-log" aria-label="Что сделал ассистент">
        {log.map((entry, index) => (
          <li key={entry} className={classIf(index === 0, 'last')}>
            {entry}
          </li>
        ))}
      </ol>
      <ol className="live-steps" aria-label="Этапы">
        {stages.map((s, index) => (
          <li key={s} className={stepClass(index, stage)}>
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
    return 'Почти готово — дорисовываем слайды'
  }
  if (!run || run.status === 'queued') {
    return 'Начинаем работу'
  }
  return run.message || 'Работаем'
}

/** Номер текущего этапа: все пройдены, ещё не начаты (-1) или этап запуска. */
function stageOf(run: RunInfo | null, finished: boolean, stages: string[]): number {
  if (finished) {
    return stages.length
  }
  if (!run || run.status === 'queued') {
    return -1
  }
  return run.stage
}

interface Properties {
  draft: DraftDeck | null
  run: RunInfo | null
  planned: number
  stages: string[]
  // Готовый документ пришёл: допечатываем быстрее и открываем редактор.
  finished: boolean
  onDone: () => void
}

export function LiveGeneration({ draft, run, planned, stages, finished, onDone }: Readonly<Properties>) {
  const fullView = reveal(draft, planned, Number.MAX_SAFE_INTEGER)
  const budget = useTypingBudget(fullView.target, finished)
  const view = reveal(draft, planned, budget)
  const typing = view.cursor !== null && view.states[view.cursor] === 'typing'
  const focus = view.cursor ?? Math.max(0, view.states.lastIndexOf('done'))
  const slide = view.slides[focus]
  const frame = useRef<HTMLDivElement | null>(null)
  const done = finished && budget >= fullView.target
  useEffect(() => {
    if (done) {
      onDone()
    }
  }, [done, onDone])
  const stage = stageOf(run, finished, stages)
  const written = view.states.filter((st, index) => isWritten(st, index, view.slides.length)).length
  const showSlide = slide !== undefined && shows(view.states[focus])
  const log = useActivityLog(run, view)

  return (
    <div className="live">
      <LiveThumbs view={view} focus={focus} />
      <section className="live-stage">
        <StatusBar message={statusText(run, finished)} written={written} total={view.slides.length - 2} />
        <div ref={frame} className="stage-slide live-frame">
          {showSlide && (
            <div key={slide.id} className="live-enter">
              <SlideView slide={slide} n={focus + 1} />
            </div>
          )}
          {!showSlide && <SkeletonSlide kind={slide?.kind ?? 'title'} active />}
          <AgentCursor frame={frame} typing={typing} label={cursorLabel(run, view, focus, finished)} />
        </div>
        <LiveFooter log={log} stages={stages} stage={stage} />
      </section>
    </div>
  )
}
