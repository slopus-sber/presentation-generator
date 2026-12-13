// Copyright (c) 2026 SLOPUS Team
import { useCallback, useMemo, useState } from 'react'
import type { CheckEntry } from '../api/types'
import { entryKey, liveEntries, unconfirmedBySlide } from '../lib/check'
import type { EditorState } from './editorState'

// Какую запись отчёта подсветить; null — отчёт целиком.
function focusKey(entry: CheckEntry | null): string | null {
  if (entry === null) {
    return null
  }
  return entryKey(entry)
}

// Отчёт проверки по докладу: записи для текущего текста слайдов и видимость панели отчёта.
// Панель отчёта и чат занимают одно место справа: открывая отчёт, закрываем чат.
// Проверку можно выключить: тогда отчёт пустой, отметок на слайдах нет.
export function useCheck(state: EditorState, setChatOpen: (open: boolean) => void, setCheck: (enabled: boolean) => Promise<void>) {
  const { check, deck } = state
  const enabled = check?.enabled ?? false
  const [switching, setSwitching] = useState(false)
  const setEnabled = useCallback(
    async (next: boolean) => {
      setSwitching(true)
      try {
        await setCheck(next)
      } finally {
        setSwitching(false)
      }
    },
    [setCheck],
  )
  const entries = useMemo(() => liveEntries(check, deck), [check, deck])
  const unconfirmed = useMemo(() => unconfirmedBySlide(entries), [entries])
  const flagged = useMemo(() => entries.filter(entry => !entry.ok).length, [entries])
  const [open, setOpen] = useState(false)
  const [focus, setFocus] = useState<string | null>(null)
  const show = useCallback(
    (entry: CheckEntry | null) => {
      setOpen(true)
      setFocus(focusKey(entry))
      setChatOpen(false)
    },
    [setChatOpen],
  )
  const hide = useCallback(() => {
    setOpen(false)
  }, [])
  const toggle = useCallback(() => {
    if (open) {
      setOpen(false)
    } else {
      show(null)
    }
  }, [open, show])
  const close = useCallback(() => {
    setOpen(false)
    // Кнопка «Скрыть проверку» пропадает вместе с панелью — фокус переводим на кнопку «Проверка».
    document.querySelector<HTMLElement>('#check-toggle')?.focus()
  }, [])
  return useMemo(
    () => ({ entries, unconfirmed, flagged, open, focus, show, hide, toggle, close, enabled, switching, setEnabled, report: check }),
    [entries, unconfirmed, flagged, open, focus, show, hide, toggle, close, check, enabled, switching, setEnabled],
  )
}
