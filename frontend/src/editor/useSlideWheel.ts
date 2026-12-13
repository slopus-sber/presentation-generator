// Copyright (c) 2026 SLOPUS Team
import { useEffect, useRef } from 'react'

interface Gesture {
  time: number
  distance: number
  locked: boolean
}

// Пауза между событиями колеса, после которой начинается новый жест, мс.
const GESTURE_GAP_MS = 140
// Сколько пикселей прокрутки тачпада перелистывают слайд.
const STEP_PX = 35

// Вертикальная прокрутка над слайдом; с модификаторами колесо масштабирует и прочее — не наше.
function isSlideWheel(event: WheelEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) { return false }
  return event.target instanceof Element && event.target.closest('.slide, .show-advance') !== null
}

// Шаг листания от жеста; undefined — жест ещё не набрал расстояние или уже перелистнул слайд.
function gestureStep(state: Gesture, event: WheelEvent): number | undefined {
  // Инерция тачпада не должна перелистнуть несколько слайдов за один жест.
  if (event.timeStamp - state.time > GESTURE_GAP_MS || event.deltaY * state.distance < 0) {
    state.distance = 0
    state.locked = false
  }
  state.time = event.timeStamp
  if (state.locked) {
    return undefined
  }
  state.distance += event.deltaY
  if (event.deltaMode === 0 && Math.abs(state.distance) < STEP_PX) {
    return undefined
  }
  state.locked = true
  return Math.sign(state.distance)
}

export function useSlideWheel(index: number, count: number, select: (next: number) => void) {
  const stage = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture>({ time: -Infinity, distance: 0, locked: false })
  useEffect(() => {
    const node = stage.current
    function wheel(event: WheelEvent) {
      if (!isSlideWheel(event)) { return }
      event.preventDefault()
      const step = gestureStep(gesture.current, event)
      if (step === undefined) {
        return
      }
      const next = index + step
      if (next < 0 || next >= count) {
        return
      }
      if (document.activeElement instanceof HTMLElement && node?.contains(document.activeElement) === true) {
        document.activeElement.blur()
      }
      select(next)
    }
    node?.addEventListener('wheel', wheel, { passive: false })
    return () => { node?.removeEventListener('wheel', wheel) }
  }, [index, count, select])
  return stage
}
