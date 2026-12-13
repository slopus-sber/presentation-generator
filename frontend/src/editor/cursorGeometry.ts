// Copyright (c) 2026 SLOPUS Team
import type { CursorState } from './cursorHub'

// Поля слайда, текст в них и выделение — в одинаковых для всех участников координатах:
// номер поля по порядку и смещение в символах от начала поля.

const FIELD = '[data-f]'
// null — часть протокола курсоров: сервер сбрасывает поле и выделение у остальных.
const NO_FIELD = { field: null, sel: null } satisfies Partial<CursorState>
// Каретка в пустом поле не выше строки крупного заголовка.
const MAX_CARET_PX = 40

export function fieldsOf(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FIELD)]
}

function offsetIn(element: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange()
  r.selectNodeContents(element)
  r.setEnd(node, offset)
  return r.toString().length
}

/** Элемент узла: текстовый узел — его родитель. */
function elementOf(node: Node): Element | null {
  if (node instanceof Element) {
    return node
  }
  return node.parentElement
}

/** Поле слайда с началом выделения; false — выделение вне полей или каретка в поле без фокуса. */
function selectedField(stage: HTMLElement, sel: Selection, anchor: Node): HTMLElement | false {
  const start = elementOf(anchor)
  const field = start?.closest<HTMLElement>(FIELD)
  if (!field || !stage.contains(field)) {
    return false
  }
  if (sel.isCollapsed && document.activeElement !== field) {
    return false
  }
  return field
}

/** Смещение конца выделения; конец вне поля — выделение схлопывается в начало. */
function focusOffsetIn(field: HTMLElement, sel: Selection, start: number): number {
  if (sel.focusNode && field.contains(sel.focusNode)) {
    return offsetIn(field, sel.focusNode, sel.focusOffset)
  }
  return start
}

/** Что пользователь выделил на слайде; каретку показываем, только пока поле в фокусе. */
export function selectionIn(stage: HTMLElement): Pick<CursorState, 'field' | 'sel'> {
  const sel = globalThis.getSelection()
  const anchor = sel?.anchorNode
  if (!sel || !anchor) {
    return NO_FIELD
  }
  const field = selectedField(stage, sel, anchor)
  if (field === false) {
    return NO_FIELD
  }
  const a = offsetIn(field, anchor, sel.anchorOffset)
  const b = focusOffsetIn(field, sel, a)
  return { field: fieldsOf(stage).indexOf(field), sel: [Math.min(a, b), Math.max(a, b)] }
}

/** Точка в тексте поля по смещению в символах; смещение за концом — конец поля. */
function pointAt(element: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let left = offset
  let last: Text | undefined
  for (let node = walker.nextNode(); node instanceof Text; node = walker.nextNode()) {
    if (left <= node.length) {
      return [node, left]
    }
    left -= node.length
    last = node
  }
  if (last) {
    return [last, last.length]
  }
  return [element, element.childNodes.length]
}

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

const boxOf = (r: DOMRect, base: DOMRect): Box => ({ left: r.left - base.left, top: r.top - base.top, width: r.width, height: r.height })

/** Прямоугольники выделения (или каретки) относительно сцены. */
export function selectionBoxes(field: HTMLElement, [a, b]: [number, number], base: DOMRect): Box[] {
  const range = document.createRange()
  range.setStart(...pointAt(field, a))
  range.setEnd(...pointAt(field, Math.max(a, b)))
  const rects = [...range.getClientRects()].filter(r => r.width > 0 || a === b)
  if (rects.length === 0) {
    // Пустое поле: каретка в его начале.
    const f = field.getBoundingClientRect()
    return [{ left: f.left - base.left, top: f.top - base.top, width: 0, height: Math.min(f.height, MAX_CARET_PX) }]
  }
  return rects.map(r => boxOf(r, base))
}

export function fieldBox(field: HTMLElement, base: DOMRect): Box {
  return boxOf(field.getBoundingClientRect(), base)
}
