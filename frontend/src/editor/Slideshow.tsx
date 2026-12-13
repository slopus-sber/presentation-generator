// Copyright (c) 2026 SLOPUS Team
import { useSlideWheel } from './useSlideWheel'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import './slideshow.css'

interface Properties {
  slides: Slide[]
  index: number
  onSelect: (index: number) => void
}

// Браузер может отказать в полноэкранном режиме: показ тогда идёт во вкладке.
function stayInTab() {
  // отказ не ошибка
}

function usePresentationScreen() {
  const dialog = useRef<HTMLDialogElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [playing, setPlaying] = useState(false)
  const close = useCallback(() => { dialog.current?.close() }, [])
  // Диалог закрылся — фокус возвращается на кнопку «Показ», а не теряется.
  const stop = useCallback(() => {
    setPlaying(false)
    trigger.current?.focus()
  }, [])
  const start = useCallback(() => {
    dialog.current?.showModal()
    setPlaying(true)
    // Если браузер отклоняет запрос, показ продолжается во вкладке; в Safari на iPhone такого метода у блока нет.
    const surface = screen.current
    if (surface && 'requestFullscreen' in surface) {
      void surface.requestFullscreen().catch(stayInTab)
    }
  }, [])

  useEffect(() => {
    const surface = screen.current
    const button = trigger.current
    const fullscreenChanged = () => {
      if (!document.fullscreenElement) { close() }
    }
    if (playing) { document.addEventListener('fullscreenchange', fullscreenChanged) }
    return () => {
      document.removeEventListener('fullscreenchange', fullscreenChanged)
      if (playing && surface && document.fullscreenElement === surface) {
        // В полноэкранном режиме фокус на кнопку не встаёт — ставим после выхода из него.
        void document.exitFullscreen().finally(() => { button?.focus() })
      }
    }
  }, [playing, close])

  return { dialog, screen, trigger, playing, start, stop, close }
}

type ShowAction = 'advance' | 'back' | 'home' | 'end' | 'close'
// Клавиши показа: вперёд, назад, в начало, в конец, выход.
const SHOW_KEYS: Partial<Record<string, ShowAction>> = {
  ArrowRight: 'advance',
  ArrowDown: 'advance',
  PageDown: 'advance',
  ' ': 'advance',
  ArrowLeft: 'back',
  ArrowUp: 'back',
  PageUp: 'back',
  Home: 'home',
  End: 'end',
  Escape: 'close',
}

function useNavigation({ slides, index, onSelect }: Readonly<Properties>, close: () => void) {
  // Номер слайда, который уходит с экрана; undefined — показ только начался.
  const [previous, setPrevious] = useState<number>()
  const last = slides.length - 1
  const goTo = useCallback((next: number) => {
    if (next < 0 || next > last || next === index) { return }
    setPrevious(index)
    onSelect(next)
  }, [index, last, onSelect])
  const stage = useSlideWheel(index, slides.length, goTo)
  const back = useCallback(() => { goTo(index - 1) }, [index, goTo])
  const forward = useCallback(() => { goTo(index + 1) }, [index, goTo])
  const advance = useCallback(() => {
    if (index === last) {
      close()
    } else {
      forward()
    }
  }, [index, last, close, forward])
  const handleKey = useCallback((event: KeyboardEvent) => {
    const action = SHOW_KEYS[event.key]
    if (action === undefined) { return }
    const run: Record<ShowAction, () => void> = { advance, back, close, home: () => { goTo(0) }, end: () => { goTo(last) } }
    run[action]()
    event.preventDefault()
  }, [advance, back, close, goTo, last])
  useEffect(() => {
    document.addEventListener('keydown', handleKey)
    return () => { document.removeEventListener('keydown', handleKey) }
  }, [handleKey])
  return { previous, advance, back, stage }
}

/** Подпись кнопки «вперёд»: на последнем слайде она завершает показ. */
function advanceLabel(isLast: boolean, label: string): string {
  if (isLast) {
    return 'Завершить показ'
  }
  return label
}

function Player({ close, ...properties }: Readonly<Properties & { close: () => void }>) {
  const { slides, index } = properties
  const { previous, advance, back, stage } = useNavigation(properties, close)
  const slide = slides[index]
  const outgoing = slides.find((_, position) => position === previous)
  const isLast = index === slides.length - 1
  if (!slide) {
    return false
  }
  return (
    <div ref={stage} className="show-stage">
      {outgoing && (
        <div className="show-previous" aria-hidden="true">
          <SlideView slide={outgoing} n={(previous ?? 0) + 1} />
        </div>
      )}
      <div key={slide.id} className={`show-${slide.transition ?? 'none'}`}>
        <SlideView slide={slide} n={index + 1} />
      </div>
      <button type="button" className="show-advance" aria-label={advanceLabel(isLast, 'Далее')} onClick={advance} />
      {/* Видимые кнопки: на планшете нет клавиши Esc и полноэкранного режима */}
      <div className="show-controls">
        <button type="button" onClick={back} disabled={index === 0} aria-label="Предыдущий слайд">
          ‹
        </button>
        <span aria-live="polite">
          {index + 1} / {slides.length}
        </span>
        <button type="button" onClick={advance} aria-label={advanceLabel(isLast, 'Следующий слайд')}>
          ›
        </button>
        <button type="button" onClick={close} className="show-exit">
          Выйти
        </button>
      </div>
    </div>
  )
}

export function Slideshow(properties: Readonly<Properties>) {
  const { dialog, screen, trigger, playing, start, stop, close } = usePresentationScreen()
  return (
    <>
      <button ref={trigger} type="button" className="btn ghost small" onClick={start} title="Показ с текущего слайда">
        <span className="ico play" aria-hidden="true" /> <span className="action-text">Показ</span>
      </button>
      <dialog className="slideshow" ref={dialog} onClose={stop} aria-label="Показ слайдов">
        <div ref={screen} className="show-screen">
          {playing && <Player {...properties} close={close} />}
        </div>
      </dialog>
    </>
  )
}
