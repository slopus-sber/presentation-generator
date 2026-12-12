// Copyright (c) 2026 SLOPUS Team
import type { Slide, Target } from '../api/types'

// Выделение элементов слайда мышью для просьбы ассистенту. Подписи — как pg_core.targets.Resolved.label.

export const MAX_TARGETS = 30

export function targetKey(t: Target): string {
  return `${t.slide_id}|${t.part}|${t.item_id ?? ''}`
}

/** Что выделено на слайде: «заголовок», «пункт 2», «весь слайд». */
export function targetWhat(slide: Slide, t: Target): string {
  if (t.part === 'title') {
    return 'заголовок'
  }
  if (t.part === 'subtitle') {
    return 'подзаголовок'
  }
  if (t.part === 'slide') {
    return 'весь слайд'
  }
  const index = slide.items.findIndex(it => it.id === t.item_id)
  if (slide.kind !== 'table') {
    return `пункт ${String(index + 1)}`
  }
  if (index === 0) {
    return 'шапка таблицы'
  }
  return `строка ${String(index)}`
}

/** «Слайд 3 · заголовок»; undefined — элемента уже нет в документе. */
export function targetLabel(slides: Slide[], t: Target): string | undefined {
  const n = slides.findIndex(s => s.id === t.slide_id)
  const slide = slides[n]
  if (!slide || (t.part === 'item' && !slide.items.some(it => it.id === t.item_id))) {
    return undefined
  }
  return `Слайд ${String(n + 1)} · ${targetWhat(slide, t)}`
}

/** Убирает выделение удалённых слайдов и пунктов. Тот же массив, если убирать нечего. */
export function pruneTargets(slides: Slide[], targets: Target[]): Target[] {
  const kept = targets.filter(t => targetLabel(slides, t) !== undefined)
  if (kept.length === targets.length) {
    return targets
  }
  return kept
}

/**
 * Добавляет выделенное мышью или, если всё оно уже выделено, снимает.
 * Весь слайд и его части не выделяются вместе: выбранное последним заменяет прежнее.
 */
export function toggleTargets(current: Target[], picked: Target[]): Target[] {
  if (picked.length === 0) {
    return current
  }
  const keys = new Set(current.map(t => targetKey(t)))
  if (picked.every(t => keys.has(targetKey(t)))) {
    const drop = new Set(picked.map(t => targetKey(t)))
    return current.filter(t => !drop.has(targetKey(t)))
  }
  const slides = new Set(picked.map(t => t.slide_id))
  const whole = new Set(picked.filter(t => t.part === 'slide').map(t => t.slide_id))
  const next = current.filter(t => {
    if (!slides.has(t.slide_id)) {
      return true
    }
    // Новый выбор всего слайда снимает его части, выбор части — весь слайд.
    return !whole.has(t.slide_id) && t.part !== 'slide'
  })
  const seen = new Set(next.map(t => targetKey(t)))
  for (const t of picked) {
    if (!seen.has(targetKey(t))) {
      seen.add(targetKey(t))
      next.push(t)
    }
  }
  return next.slice(0, MAX_TARGETS)
}

export interface Candidate { target: Target; els: HTMLElement[] }

/** Пункт по data-item: у ячеек шапки таблицы к id пункта добавлен номер столбца. */
function itemIdOf(slide: Slide, raw: string): string | undefined {
  const exact = slide.items.find(it => it.id === raw)
  if (exact) {
    return exact.id
  }
  return slide.items.find(it => raw.startsWith(`${it.id}-`))?.id
}

/** Элементы слайда, которые можно выделить: заголовок, подзаголовок и пункты. */
export function candidates(root: HTMLElement, slide: Slide): Candidate[] {
  const out: Candidate[] = []
  const title = root.querySelector<HTMLElement>('.stitle-box')
  if (title) {
    out.push({ target: { slide_id: slide.id, part: 'title' }, els: [title] })
  }
  const sub = root.querySelector<HTMLElement>('.ssub-box')
  if (sub) {
    out.push({ target: { slide_id: slide.id, part: 'subtitle' }, els: [sub] })
  }
  const items = new Map<string, HTMLElement[]>()
  for (const element of root.querySelectorAll<HTMLElement>('[data-item]')) {
    const id = itemIdOf(slide, element.dataset['item'] ?? '')
    if (id !== undefined) {
      items.set(id, [...(items.get(id) ?? []), element])
    }
  }
  for (const [id, els] of items) {
    out.push({ target: { slide_id: slide.id, part: 'item', item_id: id }, els })
  }
  return out
}

export interface Rect { left: number; top: number; right: number; bottom: number }

function rectsOf(c: Candidate): DOMRect[] {
  return c.els.map(element => element.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0)
}

/** Точка внутри рамки, включая края. */
function contains(r: DOMRect, x: number, y: number): boolean {
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
}

/** Самый маленький элемент под точкой: у вложенных пунктов выбирается внутренний. */
export function pickAt(cands: Candidate[], x: number, y: number): Target | undefined {
  let best: Target | undefined
  let area = Infinity
  for (const c of cands) {
    for (const r of rectsOf(c)) {
      if (contains(r, x, y) && r.width * r.height < area) {
        area = r.width * r.height
        best = c.target
      }
    }
  }
  return best
}

/** Элементы, которые задевает рамка. */
export function pickInRect(cands: Candidate[], box: Rect): Target[] {
  return cands
    .filter(c => rectsOf(c).some(r => r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top))
    .map(c => c.target)
}

/** Рамка элемента на экране: объединение рамок всех его частей. */
export function boundsOf(c: Candidate): Rect | undefined {
  const rs = rectsOf(c)
  if (rs.length === 0) {
    return undefined
  }
  return {
    left: Math.min(...rs.map(r => r.left)),
    top: Math.min(...rs.map(r => r.top)),
    right: Math.max(...rs.map(r => r.right)),
    bottom: Math.max(...rs.map(r => r.bottom)),
  }
}
