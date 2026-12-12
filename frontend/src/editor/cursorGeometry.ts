// Copyright (c) 2026 SLOPUS Team
import type { CursorState } from './cursorHub'

// Поля слайда, текст в них и выделение — в одинаковых для всех участников координатах:
// номер поля по порядку и смещение в символах от начала поля.

const FIELD = '[data-f]'
const NO_FIELD = { field: null, sel: null } satisfies Partial<CursorState>

export function fieldsOf(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FIELD)]
}

function offsetIn(el: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange()
  r.selectNodeContents(el)
  r.setEnd(node, offset)
  return r.toString().length
}

/** Поле слайда с началом выделения; null — выделение вне полей или каретка в поле без фокуса. */
function selectedField(stage: HTMLElement, sel: Selection, anchor: Node): HTMLElement | null {
  const el = anchor instanceof Element ? anchor : anchor.parentElement
  const field = el?.closest<HTMLElement>(FIELD)
  if (!field || !stage.contains(field)) {
    return null
  }
  return sel.isCollapsed && document.activeElement !== field ? null : field
}

/** Что пользователь выделил на слайде; каретку показываем, только пока поле в фокусе. */
export function selectionIn(stage: HTMLElement): Pick<CursorState, 'field' | 'sel'> {
  const sel = window.getSelection()
  const anchor = sel?.anchorNode ?? null
  if (!sel || !anchor) {
    return NO_FIELD
  }
  const field = selectedField(stage, sel, anchor)
  if (!field) {
    return NO_FIELD
  }
  const a = offsetIn(field, anchor, sel.anchorOffset)
  const b = sel.focusNode && field.contains(sel.focusNode) ? offsetIn(field, sel.focusNode, sel.focusOffset) : a
  return { field: fieldsOf(stage).indexOf(field), sel: [Math.min(a, b), Math.max(a, b)] }
}

/** Точка в тексте поля по смещению в символах; смещение за концом — конец поля. */
function pointAt(el: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let left = offset
  let last: Text | null = null
  for (let node = walker.nextNode(); node instanceof Text; node = walker.nextNode()) {
    if (left <= node.length) {
      return [node, left]
    }
    left -= node.length
    last = node
  }
  return last ? [last, last.length] : [el, el.childNodes.length]
}

export type Box = { left: number; top: number; width: number; height: number }

const boxOf = (r: DOMRect, base: DOMRect): Box => ({ left: r.left - base.left, top: r.top - base.top, width: r.width, height: r.height })

/** Прямоугольники выделения (или каретки) относительно сцены. */
export function selectionBoxes(field: HTMLElement, [a, b]: [number, number], base: DOMRect): Box[] {
  const range = document.createRange()
  range.setStart(...pointAt(field, a))
  range.setEnd(...pointAt(field, Math.max(a, b)))
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 || a === b)
  if (rects.length === 0) {
    // Пустое поле: каретка в его начале.
    const f = field.getBoundingClientRect()
    return [{ left: f.left - base.left, top: f.top - base.top, width: 0, height: Math.min(f.height, 40) }]
  }
  return rects.map((r) => boxOf(r, base))
}

export function fieldBox(field: HTMLElement, base: DOMRect): Box {
  return boxOf(field.getBoundingClientRect(), base)
}
