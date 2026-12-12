// Copyright (c) 2026 SLOPUS Team
import { useEffect, useRef } from 'react'

export function useSlideWheel(index: number, count: number, select: (next: number) => void) {
  const stage = useRef<HTMLDivElement>(null)
  const gesture = useRef({ time: -Infinity, distance: 0, locked: false })
  useEffect(() => {
    const node = stage.current
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) { return }
      if (!(event.target instanceof Element && event.target.closest('.slide, .show-advance'))) { return }
      event.preventDefault()
      // Инерция тачпада не должна перелистнуть несколько слайдов за один жест.
      const state = gesture.current
      if (event.timeStamp - state.time > 140 || event.deltaY * state.distance < 0) {
        state.distance = 0
        state.locked = false
      }
      state.time = event.timeStamp
      if (state.locked) { return }
      state.distance += event.deltaY
      if (event.deltaMode === 0 && Math.abs(state.distance) < 35) { return }
      state.locked = true
      const next = index + Math.sign(state.distance)
      if (next >= 0 && next < count) {
        if (document.activeElement instanceof HTMLElement && node?.contains(document.activeElement) === true) {
          document.activeElement.blur()
        }
        select(next)
      }
    }
    node?.addEventListener('wheel', wheel, { passive: false })
    return () => { node?.removeEventListener('wheel', wheel) }
  }, [index, count, select])
  return stage
}
