// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import type { Slide } from '../api/types'
import { deckSeconds, formatDuration, slideSeconds, speakerNotes } from '../lib/speech'

// Сколько займёт слайд и всё выступление; others — время остальных слайдов.
function SpeechTime({ notes, others }: Readonly<{ notes: string; others: number }>) {
  const here = slideSeconds(notes)
  return (
    <span className="notes-time" title="Заметки читаются вслух в спокойном темпе, около 110 слов в минуту, плюс пауза на смену слайда">
      <span>
        Слайд: <b>{formatDuration(here)}</b>
      </span>
      <span>
        Всё выступление: <b>{formatDuration(others + here)}</b>
      </span>
    </span>
  )
}

// Заметки докладчика: черновик не сбрасывается, если документ обновился во время ввода,
// а чужая правка видна сразу, пока поле не в фокусе.
// Рядом — хронометраж: сколько займёт этот слайд и всё выступление. Время пересчитывается
// по мере ввода.
// Черновик заметок: null — поле не редактируется, показываем заметки документа.
function useNotesDraft(notes: string, onCommit: (notes: string) => void) {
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
  return { value: editing ?? notes, focus, change, blur }
}

export function NotesField({ slide, slides, readOnly, onCommit }: Readonly<{ slide: Slide; slides: Slide[]; readOnly: boolean; onCommit: (notes: string) => void }>) {
  const id = useId()
  const others = useMemo(() => deckSeconds(slides.filter(other => other.id !== slide.id)), [slides, slide.id])
  const { value, focus, change, blur } = useNotesDraft(speakerNotes(slide), onCommit)
  return (
    <div className="notes-field">
      <div className="notes-head">
        <label htmlFor={id}>Заметки докладчика</label>
        <SpeechTime notes={value} others={others} />
      </div>
      <textarea
        id={id}
        value={value}
        readOnly={readOnly}
        rows={3}
        placeholder="Что сказать на этом слайде — видно только вам и в режиме докладчика PowerPoint"
        onFocus={focus}
        onChange={change}
        onBlur={blur}
      />
    </div>
  )
}
