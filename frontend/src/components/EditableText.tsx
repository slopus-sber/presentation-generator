// Copyright (c) 2026 SLOPUS Team
import { useCallback, useLayoutEffect, useRef, type ClipboardEvent, type FocusEvent, type KeyboardEvent, type RefObject } from 'react'
import type { Segment } from '../api/types'
import { plain } from '../lib/ops'
import { slideText } from '../lib/slideTypography'

// Поле правки текста прямо на слайде. Пользователь видит обычный текст; если он его не менял,
// сегменты остаются как есть (вместе со ссылками на факты источника). DOM обновляется вручную:
// React не управляет содержимым contentEditable, иначе курсор прыгает при каждом вводе.

function readText(element: HTMLElement): string {
  return element.textContent.replaceAll(/\s+/gu, ' ').trim()
}

/** Сегменты после правки: один текстовый сегмент или пусто; false — текст не меняли. */
// Текст поля после ввода; не изменился — прежний.
function changedOr(next: Segment[] | false, segs: Segment[]): Segment[] {
  if (next === false) {
    return segs
  }
  return next
}

function nextSegments(element: HTMLElement, segs: Segment[]): Segment[] | false {
  const value = readText(element)
  if (value === plain(segs).replaceAll(/\s+/gu, ' ').trim()) {
    return false
  }
  if (value === '') {
    return []
  }
  return [{ text: value }]
}

// Вставка из буфера — только текст одной строкой, на место выделения.
function pastePlain(event: ClipboardEvent) {
  event.preventDefault()
  const selection = globalThis.getSelection()
  if (!selection || selection.rangeCount === 0) {
    return
  }
  const range = selection.getRangeAt(0)
  range.deleteContents()
  range.insertNode(document.createTextNode(event.clipboardData.getData('text/plain').replaceAll(/\s+/gu, ' ')))
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
}

type FieldTag = 'div' | 'h3' | 'p' | 'b' | 'span'

interface Properties {
  segs: Segment[]
  onCommit: (segs: Segment[]) => void
  // Enter: сохранить текст и создать следующий пункт одной правкой.
  onEnter?: (segs: Segment[]) => void
  onBackspaceEmpty?: () => void
  placeholder: string
  className?: string
  label: string
  tag?: FieldTag
}

// Поле убрали из DOM посреди ввода (переход на другой слайд): blur не придёт, сохраняем текст здесь.
// Layout-эффект: его очистка идёт до удаления узла, пока фокус ещё в поле.
function useCommitOnUnmount(fieldReference: RefObject<HTMLElement | null>, segs: Segment[], onCommit: (segs: Segment[]) => void) {
  const latest = useRef({ segs, onCommit })
  useLayoutEffect(() => {
    latest.current = { segs, onCommit }
  }, [segs, onCommit])
  useLayoutEffect(() => {
    const element = fieldReference.current
    return () => {
      if (!element || document.activeElement !== element) {
        return
      }
      const next = nextSegments(element, latest.current.segs)
      if (next !== false) {
        latest.current.onCommit(next)
      }
    }
  }, [fieldReference])
}

function useKeys(segs: Segment[], skipNextBlur: () => void, onEnter: Properties['onEnter'], onBackspaceEmpty: Properties['onBackspaceEmpty']) {
  return useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      // Подтверждение слова в IME — не новый пункт.
      if (event.nativeEvent.isComposing) {
        return
      }
      switch (event.key) {
        case 'Enter': {
          event.preventDefault()
          if (onEnter) {
            skipNextBlur()
            const next = nextSegments(event.currentTarget, segs)
            onEnter(changedOr(next, segs))
          }
          event.currentTarget.blur()
          break
        }
        case 'Escape': {
          event.currentTarget.textContent = slideText(segs)
          event.currentTarget.blur()
          break
        }
        case 'Backspace': {
          if (event.currentTarget.textContent === '' && onBackspaceEmpty) {
            event.preventDefault()
            onBackspaceEmpty()
          }
          break
        }
        default: {
          break
        }
      }
    },
    [segs, skipNextBlur, onEnter, onBackspaceEmpty],
  )
}

/** Узел поля; пока поле не в фокусе, его текст следует за segs. */
function useFieldNode(segs: Segment[]) {
  const fieldReference = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const element = fieldReference.current
    if (element && document.activeElement !== element) {
      element.textContent = slideText(segs)
    }
  }, [segs])
  const setReference = useCallback((element: HTMLElement | null) => {
    fieldReference.current = element
  }, [])
  return { fieldReference, setReference }
}

/** Пропуск одного blur: Enter уже сохранил текст через onEnter. */
function useSkipBlur() {
  const skipReference = useRef(false)
  const skip = useCallback(() => {
    skipReference.current = true
  }, [])
  const consume = useCallback(() => {
    const skipped = skipReference.current
    skipReference.current = false
    return skipped
  }, [])
  return { skip, consume }
}

export function EditableText({ segs, onCommit, onEnter, onBackspaceEmpty, placeholder, className, label, tag: Tag = 'div' }: Readonly<Properties>) {
  const { fieldReference, setReference } = useFieldNode(segs)
  const { skip, consume } = useSkipBlur()
  useCommitOnUnmount(fieldReference, segs, onCommit)

  const blur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      if (consume()) {
        return
      }
      const next = nextSegments(event.currentTarget, segs)
      if (next === false) {
        event.currentTarget.textContent = slideText(segs)
      } else {
        onCommit(next)
      }
    },
    [segs, onCommit, consume],
  )
  const keyDown = useKeys(segs, skip, onEnter, onBackspaceEmpty)

  return (
    <Tag
      ref={setReference}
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
