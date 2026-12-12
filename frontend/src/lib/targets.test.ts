// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it, vi } from 'vitest'

import type { Target } from '../api/types'
import { item, slide } from '../test/factories'
import {
  MAX_TARGETS,
  boundsOf,
  candidates,
  pickAt,
  pickInRect,
  pruneTargets,
  targetKey,
  targetLabel,
  targetWhat,
  toggleTargets,
  type Candidate,
} from './targets'

const s1 = slide('s1', 'bullets', [item('a'), item('b')])
const table = slide('t1', 'table', [item('h'), item('r1'), item('r2')])
const T = (slideId: string, part: Target['part'], itemId?: string): Target =>
  itemId === undefined ? { slide_id: slideId, part } : { slide_id: slideId, part, item_id: itemId }

describe('подписи', () => {
  it('targetKey различает слайд, часть и пункт', () => {
    expect(targetKey(T('s1', 'title'))).toBe('s1|title|')
    expect(targetKey(T('s1', 'item', 'a'))).toBe('s1|item|a')
    expect(targetKey({ slide_id: 's1', part: 'item', item_id: null })).toBe('s1|item|')
  })

  it('targetWhat', () => {
    expect(targetWhat(s1, T('s1', 'title'))).toBe('заголовок')
    expect(targetWhat(s1, T('s1', 'subtitle'))).toBe('подзаголовок')
    expect(targetWhat(s1, T('s1', 'slide'))).toBe('весь слайд')
    expect(targetWhat(s1, T('s1', 'item', 'b'))).toBe('пункт 2')
    expect(targetWhat(table, T('t1', 'item', 'h'))).toBe('шапка таблицы')
    expect(targetWhat(table, T('t1', 'item', 'r2'))).toBe('строка 2')
  })

  it('targetLabel с номером слайда; нет элемента — undefined', () => {
    const slides = [table, s1]
    expect(targetLabel(slides, T('s1', 'item', 'a'))).toBe('Слайд 2 · пункт 1')
    expect(targetLabel(slides, T('t1', 'title'))).toBe('Слайд 1 · заголовок')
    expect(targetLabel(slides, T('gone', 'title'))).toBeUndefined()
    expect(targetLabel(slides, T('s1', 'item', 'gone'))).toBeUndefined()
  })
})

describe('pruneTargets', () => {
  it('тот же массив, если убирать нечего', () => {
    const targets = [T('s1', 'title'), T('s1', 'item', 'a')]
    expect(pruneTargets([s1], targets)).toBe(targets)
  })

  it('убирает удалённые слайды и пункты', () => {
    const targets = [T('s1', 'title'), T('gone', 'slide'), T('s1', 'item', 'x')]
    expect(pruneTargets([s1], targets)).toEqual([T('s1', 'title')])
  })
})

describe('toggleTargets', () => {
  it('пустой выбор ничего не меняет', () => {
    const current = [T('s1', 'title')]
    expect(toggleTargets(current, [])).toBe(current)
  })

  it('добавляет новое без повторов', () => {
    const next = toggleTargets([T('s1', 'title')], [T('s1', 'item', 'a'), T('s1', 'item', 'a')])
    expect(next).toEqual([T('s1', 'title'), T('s1', 'item', 'a')])
  })

  it('снимает, если всё выбранное уже выделено', () => {
    const current = [T('s1', 'title'), T('s1', 'item', 'a')]
    expect(toggleTargets(current, [T('s1', 'title')])).toEqual([T('s1', 'item', 'a')])
  })

  it('весь слайд заменяет его части, часть — весь слайд; другие слайды не трогает', () => {
    const parts = [T('s1', 'title'), T('s1', 'item', 'a'), T('s2', 'title')]
    expect(toggleTargets(parts, [T('s1', 'slide')])).toEqual([T('s2', 'title'), T('s1', 'slide')])
    expect(toggleTargets([T('s1', 'slide'), T('s2', 'slide')], [T('s1', 'title')])).toEqual([T('s2', 'slide'), T('s1', 'title')])
  })

  it('не больше MAX_TARGETS', () => {
    const many = Array.from({ length: MAX_TARGETS + 5 }, (_, i) => T('s1', 'item', String(i)))
    expect(toggleTargets([], many)).toHaveLength(MAX_TARGETS)
  })
})

/** Элемент с заданной рамкой на экране (в jsdom раскладки нет). */
function boxed(tag: string, rect: { left: number; top: number; width: number; height: number }, attrs: Record<string, string> = {}): HTMLElement {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) {
    element.setAttribute(name, value)
  }
  const dom = new DOMRect(rect.left, rect.top, rect.width, rect.height)
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(dom)
  return element
}

function slideDom(): HTMLElement {
  const root = document.createElement('div')
  root.append(
    boxed('div', { left: 0, top: 0, width: 100, height: 20 }, { class: 'stitle-box' }),
    boxed('div', { left: 0, top: 20, width: 100, height: 10 }, { class: 'ssub-box' }),
    boxed('div', { left: 0, top: 40, width: 100, height: 30 }, { 'data-item': 'a' }),
    boxed('div', { left: 10, top: 45, width: 20, height: 10 }, { 'data-item': 'b' }),
    boxed('div', { left: 0, top: 80, width: 50, height: 10 }, { 'data-item': 'b' }),
    boxed('div', { left: 0, top: 95, width: 0, height: 10 }, { 'data-item': 'a' }),
    boxed('div', { left: 0, top: 100, width: 10, height: 10 }, { 'data-item': 'unknown' }),
  )
  return root
}

const cands = (): Candidate[] => candidates(slideDom(), s1)

describe('выбор мышью', () => {
  it('candidates: заголовок, подзаголовок, пункты (в том числе ячейки шапки)', () => {
    const root = slideDom()
    root.append(boxed('div', { left: 0, top: 0, width: 1, height: 1 }, { 'data-item': 'a-0' }))
    const found = candidates(root, s1)
    expect(found.map(c => targetKey(c.target))).toEqual(['s1|title|', 's1|subtitle|', 's1|item|a', 's1|item|b'])
    expect(found.find(c => c.target.item_id === 'a')?.els).toHaveLength(3)
  })

  it('candidates без заголовков', () => {
    const root = document.createElement('div')
    expect(candidates(root, s1)).toEqual([])
  })

  it('pickAt выбирает самый маленький элемент под точкой', () => {
    expect(pickAt(cands(), 15, 50)).toEqual(T('s1', 'item', 'b'))
    expect(pickAt(cands(), 80, 50)).toEqual(T('s1', 'item', 'a'))
    expect(pickAt(cands(), 5, 5)).toEqual(T('s1', 'title'))
    expect(pickAt(cands(), 500, 500)).toBeUndefined()
  })

  it('pickInRect — всё, что задевает рамка', () => {
    const picked = pickInRect(cands(), { left: 0, top: 15, right: 100, bottom: 42 })
    expect(picked.map(t => t.part)).toEqual(['title', 'subtitle', 'item'])
  })

  it('boundsOf объединяет рамки частей; без видимых частей — undefined', () => {
    const b = cands().find(c => c.target.item_id === 'b')
    expect(b && boundsOf(b)).toEqual({ left: 0, top: 45, right: 50, bottom: 90 })
    expect(boundsOf({ target: T('s1', 'title'), els: [] })).toBeUndefined()
  })
})
