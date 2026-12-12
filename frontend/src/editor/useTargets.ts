// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Slide, Target } from '../api/types'
import { pruneTargets, targetKey, toggleTargets } from '../lib/targets'

const NO_CLEANUP = () => null

// Esc выходит из режима выделения, где бы ни был фокус.
function useEscape(active: boolean, onEscape: () => void) {
  useEffect(() => {
    if (!active) {
      return NO_CLEANUP
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onEscape()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [active, onEscape])
}

// Элементы слайдов, выделенные для просьбы ассистенту, и режим выделения мышью.
// onPicked — выделено что-то новое: показываем чат, чтобы сразу написать просьбу.
export function useTargets(slides: Slide[], onPicked: () => void) {
  const [raw, setRaw] = useState<Target[]>([])
  const [picking, setPicking] = useState(false)
  // Слайд или пункт удалили (вручную, ассистентом или соавтор) — выделение с него снимается.
  const targets = useMemo(() => pruneTargets(slides, raw), [slides, raw])

  const toggle = useCallback(
    (picked: Target[]) => {
      const next = toggleTargets(targets, picked)
      setRaw(next)
      if (next.length > targets.length) {
        onPicked()
      }
    },
    [targets, onPicked],
  )
  const remove = useCallback((t: Target) => {
    const key = targetKey(t)
    setRaw((cur) => cur.filter((x) => targetKey(x) !== key))
  }, [])
  const clear = useCallback(() => {
    setRaw([])
  }, [])
  const togglePicking = useCallback(() => {
    setPicking((p) => !p)
  }, [])
  const stopPicking = useCallback(() => {
    setPicking(false)
  }, [])

  useEscape(picking, stopPicking)

  return useMemo(
    () => ({ targets, picking, toggle, remove, clear, togglePicking, stopPicking }),
    [targets, picking, toggle, remove, clear, togglePicking, stopPicking],
  )
}

export type Targets = ReturnType<typeof useTargets>

// Выделение для ассистента уходит вместе с просьбой и после неё снимается.
export function useTargetedSend(slides: Slide[], showChat: () => void, sendText: (t: string, targets: Target[]) => Promise<boolean>) {
  const sel = useTargets(slides, showChat)
  const { targets, clear, stopPicking } = sel
  const send = useCallback(
    async (t: string) => {
      const ok = await sendText(t, targets)
      if (ok && targets.length > 0) {
        clear()
        stopPicking()
      }
      return ok
    },
    [sendText, targets, clear, stopPicking],
  )
  return { sel, send }
}
