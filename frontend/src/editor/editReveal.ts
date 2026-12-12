// Copyright (c) 2026 SLOPUS Team
import type { Deck, Item, Segment, Slide } from '../api/types'
import { plain } from '../lib/ops'
import { CARET } from './liveReveal'

// Показ правки ассистента: документ уже обновлён, а на экране ассистент по очереди открывает
// изменённые слайды, стирает старый текст изменённых полей и печатает новый — как при генерации.
// Бюджет — сколько «шагов» печати прошло; стирание в ERASE_SPEED раз быстрее печати.

const ERASE_SPEED = 3
// Пауза перед слайдом (в шагах печати): курсор переезжает, слайд успевает открыться.
export const LEAD = 25

type Path = { item: string | null; part: 'title' | 'subtitle' | 'value' | 'text' | number }

type Field = { path: Path; old: string; next: Segment[] }

export type EditStep = {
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
    { path: { item: null, part: 'title' }, segs: s.title },
    { path: { item: null, part: 'subtitle' }, segs: s.subtitle },
  ]
  for (const it of s.items) {
    out.push({ path: { item: it.id, part: 'value' }, segs: it.value }, { path: { item: it.id, part: 'text' }, segs: it.text })
    cellsOf(it).forEach((c, i) => {
      out.push({ path: { item: it.id, part: i }, segs: c })
    })
  }
  return out
}

const pathKey = (p: Path) => `${p.item ?? ''}|${String(p.part)}`

function fieldCost(f: Field): number {
  return Math.ceil(f.old.length / ERASE_SPEED) + plain(f.next).length
}

/** Что показать по шагам: изменённые и новые слайды в порядке документа. */
export function planEdit(before: Deck, after: Deck): EditStep[] {
  const old = new Map(before.slides.map((s) => [s.id, s]))
  const steps: EditStep[] = []
  for (const next of after.slides) {
    const prevSlide = old.get(next.id)
    // Сменился вид — другая вёрстка: печатаем слайд заново, как новый.
    const prev = prevSlide?.kind === next.kind ? prevSlide : undefined
    const was = new Map((prev ? slideFields(prev) : []).map((f) => [pathKey(f.path), plain(f.segs)]))
    const fields = slideFields(next)
      .map((f) => ({ path: f.path, old: was.get(pathKey(f.path)) ?? '', next: f.segs }))
      .filter((f) => f.old !== plain(f.next))
    if (fields.length === 0) {
      continue
    }
    const known = new Set(prev?.items.map((it) => it.id) ?? [])
    const added = new Set(next.items.filter((it) => !known.has(it.id)).map((it) => it.id))
    steps.push({ slideId: next.id, next, fields, added, cost: LEAD + fields.reduce((n, f) => n + fieldCost(f), 0) })
  }
  return steps
}

export const planCost = (steps: EditStep[]) => steps.reduce((n, s) => n + s.cost, 0)

type Shown = Map<string, Segment[]>

// Тексты изменённых полей, когда на слайд потрачено budget шагов; поля после печатаемого — старые.
function fieldTexts(step: EditStep, budget: number): { shown: Shown; typing: boolean; reached: Set<string> } {
  const shown: Shown = new Map()
  const reached = new Set<string>()
  let left = budget - LEAD
  let typing = false
  for (const f of step.fields) {
    const key = pathKey(f.path)
    const erase = Math.ceil(f.old.length / ERASE_SPEED)
    const text = plain(f.next)
    if (typing || left < 0) {
      shown.set(key, f.old === '' ? [] : [{ text: f.old }])
      continue
    }
    if (f.path.item !== null) {
      reached.add(f.path.item)
    }
    if (left >= erase + text.length) {
      left -= erase + text.length
      shown.set(key, f.next)
      continue
    }
    typing = true
    const rest = left < erase ? f.old.slice(0, Math.max(0, f.old.length - left * ERASE_SPEED)) : text.slice(0, left - erase)
    shown.set(key, [{ text: rest + CARET }])
    left = 0
  }
  return { shown, typing, reached }
}

function applyShown(step: EditStep, { shown, reached }: { shown: Shown; reached: Set<string> }): Slide {
  const get = (p: Path, segs: Segment[]) => shown.get(pathKey(p)) ?? segs
  const s = step.next
  const items = s.items
    .filter((it) => !step.added.has(it.id) || reached.has(it.id))
    .map((it) => {
      const out: Item = { id: it.id, value: get({ item: it.id, part: 'value' }, it.value), text: get({ item: it.id, part: 'text' }, it.text) }
      if (it.cells) {
        out.cells = it.cells.map((c, i) => get({ item: it.id, part: i }, c))
      }
      return out
    })
  return { ...s, title: get({ item: null, part: 'title' }, s.title), subtitle: get({ item: null, part: 'subtitle' }, s.subtitle), items }
}

export type EditFrame = { step: number; slideId: string; slide: Slide; typing: boolean }

/** Кадр показа: какой слайд открыт и как он выглядит; null — показ закончен. */
export function editFrame(steps: EditStep[], budget: number): EditFrame | null {
  let left = budget
  for (const [i, step] of steps.entries()) {
    if (left < step.cost) {
      const texts = fieldTexts(step, left)
      return { step: i, slideId: step.slideId, slide: applyShown(step, texts), typing: texts.typing }
    }
    left -= step.cost
  }
  return null
}
