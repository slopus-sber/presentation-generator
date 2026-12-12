import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Segment } from '../api/types'
import { plain } from '../lib/ops'

// Поле правки текста прямо на слайде. Пользователь видит обычный текст; если он его не менял,
// сегменты остаются как есть (вместе со ссылками на факты источника). DOM обновляется вручную:
// React не управляет содержимым contentEditable, иначе курсор прыгает при каждом вводе.

function readText(el: HTMLElement): string {
  return (el.textContent ?? '').replaceAll(/\s+/g, ' ').trim()
}

/** Сегменты после правки: без изменений — исходные, иначе — один текстовый сегмент. */
function nextSegments(el: HTMLElement, segs: Segment[]): Segment[] | null {
  const value = readText(el)
  if (value === plain(segs).replaceAll(/\s+/g, ' ').trim()) {
    return null
  }
  return value ? [{ text: value }] : []
}

type Props = {
  segs: Segment[]
  onCommit: (segs: Segment[]) => void
  onEnter?: (segs: Segment[]) => void // Enter: сохранить текст и создать следующий пункт одной правкой
  onBackspaceEmpty?: () => void
  placeholder: string
  className?: string
  label: string
  tag?: 'div' | 'h3' | 'p' | 'b' | 'span'
}

export function EditableText({ segs, onCommit, onEnter, onBackspaceEmpty, placeholder, className, label, tag = 'div' }: Props) {
  const ref = useRef<HTMLElement | null>(null)
  const skipBlur = useRef(false)
  const latest = useRef({ segs, onCommit })
  useLayoutEffect(() => {
    latest.current = { segs, onCommit }
  }, [segs, onCommit])

  useEffect(() => {
    const el = ref.current
    if (el && document.activeElement !== el) {
      el.textContent = plain(segs)
    }
  }, [segs])

  // Поле убрали из DOM посреди ввода (переход на другой слайд): blur не придёт, сохраняем текст здесь.
  // Layout-эффект: его очистка идёт до удаления узла, пока фокус ещё в поле.
  useLayoutEffect(() => {
    const el = ref.current
    return () => {
      if (!el || document.activeElement !== el) {
        return
      }
      const next = nextSegments(el, latest.current.segs)
      if (next) {
        latest.current.onCommit(next)
      }
    }
  }, [])

  const Tag = tag
  return (
    <Tag
      ref={(el: HTMLElement | null) => {
        ref.current = el
      }}
      className={`edit ${className ?? ''}`}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={label}
      data-placeholder={placeholder}
      spellCheck
      onBlur={(e) => {
        if (skipBlur.current) {
          skipBlur.current = false
          return
        }
        const next = nextSegments(e.currentTarget, segs)
        if (next) {
          onCommit(next)
        }
        else {
          e.currentTarget.textContent = plain(segs)
        }
      }}
      onKeyDown={(e) => {
        // подтверждение слова в IME — не новый пункт
        if (e.nativeEvent.isComposing) {
          return
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          if (onEnter) {
            skipBlur.current = true
            onEnter(nextSegments(e.currentTarget, segs) ?? segs)
          }
          ;(e.currentTarget as HTMLElement).blur()
        } else if (e.key === 'Escape') {
          e.currentTarget.textContent = plain(segs)
          ;(e.currentTarget as HTMLElement).blur()
        } else if (e.key === 'Backspace' && !e.currentTarget.textContent && onBackspaceEmpty) {
          e.preventDefault()
          onBackspaceEmpty()
        }
      }}
      onPaste={(e) => {
        e.preventDefault()
        document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replaceAll(/\s+/g, ' '))
      }}
    />
  )
}
