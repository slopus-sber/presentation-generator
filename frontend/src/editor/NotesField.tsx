// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react'

// Заметки докладчика: черновик не сбрасывается, если документ обновился во время ввода,
// а чужая правка видна сразу, пока поле не в фокусе.
export function NotesField({ notes, readOnly, onCommit }: Readonly<{ notes: string; readOnly: boolean; onCommit: (notes: string) => void }>) {
  // Null — поле не редактируется, показываем заметки документа.
  const [editing, setEditing] = useState<string | null>(null)
  const latest = useRef({ editing, notes, onCommit })
  useLayoutEffect(() => {
    latest.current = { editing, notes, onCommit }
  })
  // Слайд сменился посреди ввода (blur не пришёл) — сохраняем набранное.
  useEffect(
    () => () => {
      const l = latest.current
      if (l.editing !== null && l.editing !== l.notes) {
        l.onCommit(l.editing)
      }
    },
    [],
  )
  const focus = useCallback(() => {
    setEditing(notes)
  }, [notes])
  const change = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    setEditing(event.target.value)
  }, [])
  const blur = useCallback(() => {
    const value = editing
    setEditing(null)
    if (value !== null && value !== notes) {
      onCommit(value)
    }
  }, [editing, notes, onCommit])
  return (
    <label className="notes-field">
      <span>Заметки докладчика</span>
      <textarea
        value={editing ?? notes}
        readOnly={readOnly}
        rows={3}
        placeholder="Что сказать на этом слайде — видно только вам и в режиме докладчика PowerPoint"
        onFocus={focus}
        onChange={change}
        onBlur={blur}
      />
    </label>
  )
}
