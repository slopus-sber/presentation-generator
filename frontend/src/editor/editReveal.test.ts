// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import type { Slide } from '../api/types'
import { plain } from '../lib/ops'
import { deck, item, seg, slide } from '../test/factories'
import { LEAD, editFrame, planCost, planEdit } from './editReveal'
import { CARET } from './liveReveal'

const titled = (id: string, title: string, items = [item('a', '', 'пункт')]): Slide => slide(id, 'bullets', items, title)

describe('planEdit', () => {
  it('без изменений — пустой план', () => {
    const d = deck([titled('s1', 'Итоги')])
    expect(planEdit(d, d)).toEqual([])
  })

  it('изменённое поле: старый и новый текст, стоимость со стиранием', () => {
    const before = deck([titled('s1', 'Итоги года'), titled('s2', 'Без изменений')])
    const after = deck([titled('s1', 'Итоги'), titled('s2', 'Без изменений')])
    const [step, ...rest] = planEdit(before, after)
    expect(rest).toEqual([])
    expect(step?.slideId).toBe('s1')
    expect(step?.fields.map(f => [f.old, plain(f.next)])).toEqual([['Итоги года', 'Итоги']])
    // стирание 10 символов втрое быстрее печати: 4 шага, печать 5 — и пауза перед слайдом
    expect(step?.cost).toBe(LEAD + 4 + 5)
    expect(step?.added.size).toBe(0)
  })

  it('новый слайд и новый вид печатаются целиком, новые пункты отмечены', () => {
    const before = deck([titled('s1', 'Итоги')])
    const changedKind = { ...titled('s1', 'Итоги'), kind: 'kpi' as const }
    const after = deck([changedKind, titled('s2', 'Новый', [item('b', '5', 'школ', ['1', ''])])])
    const steps = planEdit(before, after)
    expect(steps.map(s => s.slideId)).toEqual(['s1', 's2'])
    expect(steps[0]?.fields.every(f => f.old === '')).toBe(true)
    expect([...(steps[1]?.added ?? [])]).toEqual(['b'])
    expect(steps[1]?.fields.map(f => plain(f.next))).toEqual(['Новый', '5', 'школ', '1'])
    expect(planCost(steps)).toBe((steps[0]?.cost ?? 0) + (steps[1]?.cost ?? 0))
  })

  it('изменение ячейки таблицы', () => {
    const before = deck([slide('t', 'table', [item('r', '', 'Строка', ['1', '2'])], 'Таблица')])
    const after = deck([slide('t', 'table', [item('r', '', 'Строка', ['1', '3'])], 'Таблица')])
    expect(planEdit(before, after)[0]?.fields.map(f => [f.path.part, f.old, plain(f.next)])).toEqual([[1, '2', '3']])
  })
})

describe('editFrame', () => {
  const before = deck([titled('s1', 'Старый заголовок', [item('a', '', 'пункт')])])
  const after = deck([
    {
      ...titled('s1', 'Новый', [item('a', '', 'пункт'), item('n', '', 'добавлен')]),
      subtitle: [seg('подзаголовок')],
    },
  ])
  const steps = planEdit(before, after)
  const total = planCost(steps)

  it('пока идёт пауза — слайд со старым текстом, новый пункт скрыт', () => {
    const frame = editFrame(steps, 0)
    expect(frame?.step).toBe(0)
    expect(frame?.typing).toBe(false)
    expect(plain(frame?.slide.title ?? [])).toBe('Старый заголовок')
    expect(frame?.slide.items.map(i => i.id)).toEqual(['a'])
  })

  it('стирание, затем печать с курсором', () => {
    const erasing = editFrame(steps, LEAD + 2)
    expect(erasing?.typing).toBe(true)
    expect(plain(erasing?.slide.title ?? [])).toBe(`Старый заг${CARET}`)
    const typing = editFrame(steps, LEAD + 6 + 3)
    expect(plain(typing?.slide.title ?? [])).toBe(`Нов${CARET}`)
    expect(plain(typing?.slide.subtitle ?? [])).toBe('')
  })

  it('новый пункт появляется, когда до него доходит печать', () => {
    const frame = editFrame(steps, total - 3)
    expect(frame?.slide.items.map(i => i.id)).toEqual(['a', 'n'])
    expect(plain(frame?.slide.items[1]?.text ?? [])).toBe(`добав${CARET}`)
  })

  it('бюджет кончился — показ закончен', () => {
    expect(editFrame(steps, total)).toBeUndefined()
    expect(editFrame([], 0)).toBeUndefined()
  })

  it('ячейки таблицы показываются по ходу печати', () => {
    const b = deck([slide('t', 'table', [item('r', '', 'Строка', ['10', '20'])], 'Т')])
    const a = deck([slide('t', 'table', [item('r', '', 'Строка', ['10', '30'])], 'Т')])
    const plan = planEdit(b, a)
    const frame = editFrame(plan, LEAD + 2)
    expect(frame?.slide.items[0]?.cells?.map(c => plain(c))).toEqual(['10', `3${CARET}`])
  })
})
