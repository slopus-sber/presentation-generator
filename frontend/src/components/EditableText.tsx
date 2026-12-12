// Copyright (c) 2026 SLOPUS Team
import { useCallback, useLayoutEffect, useRef, type ClipboardEvent, type FocusEvent, type KeyboardEvent, type RefObject } from 'react'
import type { Segment } from '../api/types'
import { plain } from '../lib/ops'
import { slideText } from '../lib/slideTypography'

// Поле правки текста прямо на слайде. Пользователь видит обычный текст; если он его не менял,
// сегменты остаются как есть (вместе со ссылками на факты источника). DOM обновляется вручную:
// React не управляет содержимым contentEditable, иначе курсор прыгает при каждом вводе.

function readText(el: HTMLElement): string {
  return (el.textContent ?? '').replaceAll(/\s+/gu, ' ').trim()
}

/** Сегменты после правки: без изменений — исходные, иначе — один текстовый сегмент. */
function nextSegments(el: HTMLElement, segs: Segment[]): Segment[] | null {
  const value = readText(el)
  if (value === plain(segs).replaceAll(/\s+/gu, ' ').trim()) {
    return null
  }
  return value === '' ? [] : [{ text: value }]
}

// Вставка из буфера — только текст одной строкой, на место выделения.
function pastePlain(e: ClipboardEvent) {
  e.preventDefault()
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) {
    return
  }
  const range = sel.getRangeAt(0)
  range.deleteContents()
  range.insertNode(document.createTextNode(e.clipboardData.getData('text/plain').replaceAll(/\s+/gu, ' ')))
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

type Props = {
  segs: Segment[]
  onCommit: (segs: Segment[]) => void
  // Enter: сохранить текст и создать следующий пункт одной правкой.
  onEnter?: (segs: Segment[]) => void
  onBackspaceEmpty?: () => void
  placeholder: string
  className?: string
  label: string
  tag?: 'div' | 'h3' | 'p' | 'b' | 'span'
}

// Поле убрали из DOM посреди ввода (переход на другой слайд): blur не придёт, сохраняем текст здесь.
// Layout-эффект: его очистка идёт до удаления узла, пока фокус ещё в поле.
function useCommitOnUnmount(ref: RefObject<HTMLElement | null>, segs: Segment[], onCommit: (segs: Segment[]) => void) {
  const latest = useRef({ segs, onCommit })
  useLayoutEffect(() => {
    latest.current = { segs, onCommit }
  }, [segs, onCommit])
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
  }, [ref])
}

function useKeys(segs: Segment[], skipBlurRef: RefObject<boolean>, onEnter: Props['onEnter'], onBackspaceEmpty: Props['onBackspaceEmpty']) {
  return useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      // Подтверждение слова в IME — не новый пункт.
      if (e.nativeEvent.isComposing) {
        return
      }
      switch (e.key) {
        case 'Enter':
          e.preventDefault()
          if (onEnter) {
            skipBlurRef.current = true
            onEnter(nextSegments(e.currentTarget, segs) ?? segs)
          }
          e.currentTarget.blur()
          break
        case 'Escape':
          e.currentTarget.textContent = slideText(segs)
          e.currentTarget.blur()
          break
        case 'Backspace':
          if ((e.currentTarget.textContent ?? '') === '' && onBackspaceEmpty) {
            e.preventDefault()
            onBackspaceEmpty()
          }
          break
        default:
          break
      }
    },
    [segs, skipBlurRef, onEnter, onBackspaceEmpty],
  )
}

export function EditableText({ segs, onCommit, onEnter, onBackspaceEmpty, placeholder, className, label, tag: Tag = 'div' }: Props) {
  const ref = useRef<HTMLElement | null>(null)
  const skipBlurRef = useRef(false)
  useCommitOnUnmount(ref, segs, onCommit)

  useLayoutEffect(() => {
    const el = ref.current
    if (el && document.activeElement !== el) {
      el.textContent = slideText(segs)
    }
  }, [segs])

  const setRef = useCallback((el: HTMLElement | null) => {
    ref.current = el
  }, [])
  const blur = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      if (skipBlurRef.current) {
        skipBlurRef.current = false
        return
      }
      const next = nextSegments(e.currentTarget, segs)
      if (next) {
        onCommit(next)
      } else {
        e.currentTarget.textContent = slideText(segs)
      }
    },
    [segs, onCommit],
  )
  const keyDown = useKeys(segs, skipBlurRef, onEnter, onBackspaceEmpty)

  return (
    <Tag
      ref={setRef}
      className={`edit ${className ?? ''}`}
      contentEditable
      suppressContentEditableWarning
      data-f=""
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- поле contentEditable внутри заголовка слайда, input/textarea здесь не подходят
      role="textbox"
      aria-label={label}
      data-placeholder={placeholder}
      spellCheck
      onBlur={blur}
      onKeyDown={keyDown}
      onPaste={pastePlain}
    />
  )
}
