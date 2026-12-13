// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import type { CheckEntry, CheckReport } from '../api/types'
import { deck, item, seg, slide } from '../test/factories'
import { KIND_LABEL, entryKey, liveEntries, unconfirmedBySlide } from './check'

function entry(over: Partial<CheckEntry>): CheckEntry {
  return {
    slide_id: 's1',
    slide: 99,
    item_id: null,
    part: 'title',
    cell: null,
    start: 0,
    end: 2,
    kind: 'number',
    text: '12',
    ok: true,
    note: '',
    quote: '',
    ...over,
  }
}

const report = (entries: CheckEntry[]): CheckReport => ({ revision: 1, has_report: true, enabled: true, entries })

describe('liveEntries', () => {
  const d = deck([
    { ...slide('s1', 'kpi', [item('i1', '12 %', 'доля', ['5', ''])], '12 школ'), subtitle: [seg('за 2024 год')] },
    slide('s2', 'bullets', [], 'Итоги'),
  ])

  it('без отчёта или документа — пусто', () => {
    expect(liveEntries(null, d)).toEqual([])
    expect(liveEntries(report([entry({})]), null)).toEqual([])
  })

  it('совпавшая запись получает номер слайда по текущему порядку', () => {
    expect(liveEntries(report([entry({})]), d)).toEqual([entry({ slide: 1 })])
  })

  it('находит значения в подзаголовке, цифре, подписи и ячейке', () => {
    const entries = [
      entry({ part: 'subtitle', start: 3, end: 7, text: '2024', kind: 'date' }),
      entry({ part: 'value', item_id: 'i1', text: '12' }),
      entry({ part: 'text', item_id: 'i1', start: 0, end: 4, text: 'доля' }),
      entry({ part: 'cell', item_id: 'i1', cell: 0, start: 0, end: 1, text: '5' }),
    ]
    expect(liveEntries(report(entries), d).map((e) => e.part)).toEqual(['subtitle', 'value', 'text', 'cell'])
  })

  it('отбрасывает записи с изменённым текстом, удалённым слайдом или пунктом', () => {
    const entries = [
      entry({ text: '13' }),
      entry({ slide_id: 'gone' }),
      entry({ part: 'value', item_id: 'gone' }),
      entry({ part: 'cell', item_id: 'i1', cell: 5 }),
      entry({ part: 'cell', item_id: 'i1', cell: null }),
    ]
    expect(liveEntries(report(entries), d)).toEqual([])
  })
})

describe('unconfirmedBySlide', () => {
  it('группирует только неподтверждённые записи по слайдам', () => {
    const a = entry({ ok: false })
    const b = entry({ ok: false, start: 5 })
    const c = entry({ ok: false, slide_id: 's2' })
    const m = unconfirmedBySlide([a, entry({ ok: true }), b, c])
    expect([...m.keys()]).toEqual(['s1', 's2'])
    expect(m.get('s1')).toEqual([a, b])
    expect(m.get('s2')).toEqual([c])
  })
})

describe('entryKey', () => {
  it('различает поле, пункт, ячейку и место', () => {
    const keys = new Set([
      entryKey(entry({})),
      entryKey(entry({ part: 'subtitle' })),
      entryKey(entry({ item_id: 'i1' })),
      entryKey(entry({ cell: 1 })),
      entryKey(entry({ start: 3 })),
    ])
    expect(keys.size).toBe(5)
    expect(entryKey(entry({}))).toBe('s1::title::0')
  })

  it('подписи видов значений', () => {
    expect(KIND_LABEL).toEqual({ number: 'Число', date: 'Дата', name: 'Фамилия' })
  })
})
