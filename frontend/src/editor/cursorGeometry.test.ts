// Copyright (c) 2026 SLOPUS Team
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fieldBox, fieldsOf, selectionBoxes, selectionIn } from './cursorGeometry'

/** Сцена с двумя полями: «Итоги» и «Пять <b>школ</b>». */
function stage(): { root: HTMLElement; title: HTMLElement; item: HTMLElement } {
  const root = document.createElement('div')
  root.innerHTML = '<div data-f="" tabindex="0">Итоги</div><p>вне поля</p><div data-f="" tabindex="0">Пять <b>школ</b></div>'
  document.body.append(root)
  const [title, item] = fieldsOf(root)
  if (!title || !item) {
    throw new Error('нет полей')
  }
  return { root, title, item }
}

function select(anchor: Node, from: number, focus: Node, to: number) {
  const selection = globalThis.getSelection()
  selection?.removeAllRanges()
  selection?.setBaseAndExtent(anchor, from, focus, to)
}

function text(node: Node | null | undefined): Node {
  if (!node) {
    throw new Error('нет текста')
  }
  return node
}

let rects: DOMRect[] = []

beforeEach(() => {
  rects = []
  Object.defineProperty(Range.prototype, 'getClientRects', { value: () => rects, configurable: true })
})

afterEach(() => {
  globalThis.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
})

describe('selectionIn', () => {
  it('выделение внутри поля — номер поля и смещения в символах, по возрастанию', () => {
    const { root, item } = stage()
    const bold = text(item.querySelector('b')?.firstChild)
    select(bold, 3, text(item.firstChild), 2)
    expect(selectionIn(root)).toEqual({ field: 1, sel: [2, 8] })
  })

  it('конец выделения вне поля — схлопывается в начало', () => {
    const { root, title } = stage()
    select(text(title.firstChild), 1, text(root.querySelector('p')?.firstChild), 2)
    expect(selectionIn(root)).toEqual({ field: 0, sel: [1, 1] })
  })

  it('каретка без фокуса, выделение вне полей или вне сцены — ничего', () => {
    const { root, title } = stage()
    select(text(title.firstChild), 2, text(title.firstChild), 2)
    expect(selectionIn(root)).toEqual({ field: null, sel: null })
    title.focus()
    select(text(title.firstChild), 2, text(title.firstChild), 2)
    expect(selectionIn(root)).toEqual({ field: 0, sel: [2, 2] })
    select(text(root.querySelector('p')?.firstChild), 0, text(root.querySelector('p')?.firstChild), 3)
    expect(selectionIn(root)).toEqual({ field: null, sel: null })
    const other = stage()
    select(text(other.title.firstChild), 0, text(other.title.firstChild), 3)
    expect(selectionIn(root)).toEqual({ field: null, sel: null })
    globalThis.getSelection()?.removeAllRanges()
    expect(selectionIn(root)).toEqual({ field: null, sel: null })
  })
})

describe('selectionBoxes и fieldBox', () => {
  const base = new DOMRect(100, 50, 960, 540)

  it('прямоугольники выделения — относительно сцены; пустые отбрасываются', () => {
    const { item } = stage()
    rects = [new DOMRect(110, 60, 30, 20), new DOMRect(140, 60, 0, 20)]
    expect(selectionBoxes(item, [0, 6], base)).toEqual([{ left: 10, top: 10, width: 30, height: 20 }])
  })

  it('пустое поле или смещение за концом — каретка в начале поля не выше 40 px', () => {
    const { title } = stage()
    vi.spyOn(title, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 70, 200, 90))
    expect(selectionBoxes(title, [99, 99], base)).toEqual([{ left: 20, top: 20, width: 0, height: 40 }])
    title.textContent = ''
    expect(selectionBoxes(title, [0, 0], base)).toEqual([{ left: 20, top: 20, width: 0, height: 40 }])
    expect(fieldBox(title, base)).toEqual({ left: 20, top: 20, width: 200, height: 90 })
  })
})
