// Copyright (c) 2026 SLOPUS Team
import type { Deck, Item, Segment, Slide } from '../api/types'
import { plain, text as toSegments } from '../lib/ops'
import { CARET } from './liveReveal'

// Показ правки ассистента: документ уже обновлён, а на экране ассистент по очереди открывает
// изменённые слайды, стирает старый текст изменённых полей и печатает новый — как при генерации.
// Бюджет — сколько «шагов» печати прошло; стирание в ERASE_SPEED раз быстрее печати.

const ERASE_SPEED = 3
// Пауза перед слайдом (в шагах печати): курсор переезжает, слайд успевает открыться.
export const LEAD = 25

type PathPart = 'title' | 'subtitle' | 'value' | 'text' | number

interface Path { item: string | undefined; part: PathPart }

interface Field { path: Path; old: string; next: Segment[] }

export interface EditStep {
  slideId: string
  // Слайд после правки и сколько шагов займёт его показ.
  next: Slide
  fields: Field[]
  // Пункты, которых не было до правки: появляются, когда до них доходит печать.
  added: Set<string>
  cost: number
}

const cellsOf = (it: Item): Segment[][] => it.cells ?? []

function slideFields(s: Slide): { path: Path; segs: Segment[] }[] {
  const out: { path: Path; segs: Segment[] }[] = [
    { path: { item: undefined, part: 'title' }, segs: s.title },
    { path: { item: undefined, part: 'subtitle' }, segs: s.subtitle },
  ]
  for (const it of s.items) {
    out.push({ path: { item: it.id, part: 'value' }, segs: it.value }, { path: { item: it.id, part: 'text' }, segs: it.text })
    for (const [index, cell] of cellsOf(it).entries()) {
      out.push({ path: { item: it.id, part: index }, segs: cell })
    }
  }
  return out
}

const pathKey = (p: Path) => `${p.item ?? ''}|${String(p.part)}`

const eraseCost = (f: Field) => Math.ceil(f.old.length / ERASE_SPEED)

function fieldCost(f: Field): number {
  return eraseCost(f) + plain(f.next).length
}

/** Слайд до правки, если вид тот же. Сменился вид — другая вёрстка: печатаем слайд заново, как новый. */
function previousOf(old: Map<string, Slide>, next: Slide): Slide | undefined {
  const slide = old.get(next.id)
  if (slide?.kind !== next.kind) {
    return undefined
  }
  return slide
}

/** Тексты полей слайда по их путям; нет слайда — пусто. */
function textsOf(slide: Slide | undefined): Map<string, string> {
  const texts = new Map<string, string>()
  if (!slide) {
    return texts
  }
  for (const f of slideFields(slide)) {
    texts.set(pathKey(f.path), plain(f.segs))
  }
  return texts
}

const itemText = (it: Item) => JSON.stringify([plain(it.value), plain(it.text), ...cellsOf(it).map(c => plain(c))])

/**
 * Какой прежний пункт стоит за каждым пунктом после правки: тот же id, иначе пункт с тем же
 * текстом, иначе свободный прежний на том же месте. Сервер может прислать слайд с новыми id
 * пунктов — без сверки по тексту нетронутый слайд выглядел бы изменённым целиком.
 */
export function matchItems(before: Item[], after: Item[]): Map<string, string> {
  const free = new Map(before.map(it => [it.id, itemText(it)]))
  const out = new Map<string, string>()
  const take = (next: Item, id: string) => {
    out.set(next.id, id)
    free.delete(id)
  }
  for (const it of after.filter(x => free.has(x.id))) {
    take(it, it.id)
  }
  for (const it of after.filter(x => !out.has(x.id))) {
    const same = [...free].find(([, text]) => text === itemText(it))
    if (same) {
      take(it, same[0])
    }
  }
  for (const [index, it] of after.entries()) {
    const id = before[index]?.id
    if (!out.has(it.id) && id !== undefined && free.has(id)) {
      take(it, id)
    }
  }
  return out
}

/** Путь поля в слайде до правки: пункт сопоставлен по matchItems, новый пункт прежнего не имеет. */
function oldPath(path: Path, match: Map<string, string>): Path {
  if (path.item === undefined) {
    return path
  }
  return { item: match.get(path.item) ?? `new:${path.item}`, part: path.part }
}

/** Что показать по шагам: изменённые и новые слайды в порядке документа. */
export function planEdit(before: Deck, after: Deck): EditStep[] {
  const old = new Map(before.slides.map(s => [s.id, s]))
  const steps: EditStep[] = []
  for (const next of after.slides) {
    const previous = previousOf(old, next)
    const was = textsOf(previous)
    const match = matchItems(previous?.items ?? [], next.items)
    const fields = slideFields(next)
      .map(f => ({ path: f.path, old: was.get(pathKey(oldPath(f.path, match))) ?? '', next: f.segs }))
      .filter(f => f.old !== plain(f.next))
    if (fields.length > 0) {
      const added = new Set(next.items.filter(it => !match.has(it.id)).map(it => it.id))
      steps.push({ next, fields, added, slideId: next.id, cost: LEAD + fields.reduce((n, f) => n + fieldCost(f), 0) })
    }
  }
  return steps
}

export const planCost = (steps: EditStep[]) => steps.reduce((n, s) => n + s.cost, 0)

type Shown = Map<string, Segment[]>

/** Текст поля, на которое осталось left шагов: стирается старый или печатается новый. */
function partialText(f: Field, left: number): string {
  const erase = eraseCost(f)
  if (left < erase) {
    return f.old.slice(0, Math.max(0, f.old.length - left * ERASE_SPEED))
  }
  return plain(f.next).slice(0, left - erase)
}

// Тексты изменённых полей, когда на слайд потрачено budget шагов; поля после печатаемого — старые.
function fieldTexts(step: EditStep, budget: number): { shown: Shown; typing: boolean; reached: Set<string> } {
  const shown: Shown = new Map()
  const reached = new Set<string>()
  let left = budget - LEAD
  let typing = false
  for (const f of step.fields) {
    const key = pathKey(f.path)
    const cost = fieldCost(f)
    // Печать ещё не дошла до поля: показываем старый текст.
    const waiting = typing || left < 0
    if (!waiting && f.path.item !== undefined) {
      reached.add(f.path.item)
    }
    if (waiting) {
      shown.set(key, toSegments(f.old))
    } else if (left >= cost) {
      left -= cost
      shown.set(key, f.next)
    } else {
      typing = true
      shown.set(key, [{ text: partialText(f, left) + CARET }])
      left = 0
    }
  }
  return { shown, typing, reached }
}
function applyShown(step: EditStep, { shown, reached }: { shown: Shown; reached: Set<string> }): Slide {
  const get = (p: Path, segs: Segment[]) => shown.get(pathKey(p)) ?? segs
  const s = step.next
  const items = s.items
    .filter(it => !step.added.has(it.id) || reached.has(it.id))
    .map(it => {
      const out: Item = { id: it.id, value: get({ item: it.id, part: 'value' }, it.value), text: get({ item: it.id, part: 'text' }, it.text) }
      if (it.cells) {
        out.cells = it.cells.map((cell, index) => get({ item: it.id, part: index }, cell))
      }
      return out
    })
  return { ...s, title: get({ item: undefined, part: 'title' }, s.title), subtitle: get({ item: undefined, part: 'subtitle' }, s.subtitle), items }
}

export interface EditFrame { step: number; slideId: string; slide: Slide; typing: boolean }

/** Кадр показа: какой слайд открыт и как он выглядит; undefined — показ закончен. */
export function editFrame(steps: EditStep[], budget: number): EditFrame | undefined {
  let left = budget
  for (const [index, step] of steps.entries()) {
    if (left < step.cost) {
      const texts = fieldTexts(step, left)
      return { step: index, slideId: step.slideId, slide: applyShown(step, texts), typing: texts.typing }
    }
    left -= step.cost
  }
  return undefined
}
