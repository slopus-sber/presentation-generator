// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import type { Op, SlideKind } from '../api/types'
import { deck, item, slide } from '../test/factories'
import {
  KIND_ITEMS,
  KIND_LABEL,
  MAX_TITLE,
  applyOp,
  blankItem,
  blankNote,
  blankSlide,
  canAddAfter,
  chartHorizontal,
  exportFallback,
  inverseOp,
  isNote,
  newId,
  plain,
  splitMixed,
  text,
} from './ops'
import { parseNumber, unitKey } from './numbers'

const isKind = (k: string): k is SlideKind => k in KIND_LABEL
const KINDS = Object.keys(KIND_LABEL).filter((k) => isKind(k))

/** Операция неизвестного вида: такой не пропустит TypeScript, но она может прийти от старого клиента. */
function unknownOp(): Op {
  const op: Op = { type: 'set_title', title: 'x' }
  return Object.assign(op, { type: 'nope' })
}

const ids = (d: { slides: { id: string }[] }) => d.slides.map((s) => s.id)

describe('applyOp', () => {
  const base = deck([slide('a'), slide('b'), slide('c')])

  it('update_slide заменяет слайд по id, неизвестный не меняет', () => {
    const next = applyOp(base, { type: 'update_slide', slide: slide('b', 'kpi') })
    expect(next.slides[1]?.kind).toBe('kpi')
    expect(base.slides[1]?.kind).toBe('bullets')
    expect(applyOp(base, { type: 'update_slide', slide: slide('x') }).slides).toEqual(base.slides)
  })

  it('insert_slide вставляет по индексу с ограничением и не дублирует', () => {
    expect(ids(applyOp(base, { type: 'insert_slide', index: 1, slide: slide('n') }))).toEqual(['a', 'n', 'b', 'c'])
    expect(ids(applyOp(base, { type: 'insert_slide', index: 99, slide: slide('n') }))).toEqual(['a', 'b', 'c', 'n'])
    expect(ids(applyOp(base, { type: 'insert_slide', index: -5, slide: slide('n') }))).toEqual(['n', 'a', 'b', 'c'])
    expect(applyOp(base, { type: 'insert_slide', index: 0, slide: slide('b') })).toBe(base)
  })

  it('delete_slide не удаляет последний слайд и неизвестный', () => {
    expect(ids(applyOp(base, { type: 'delete_slide', id: 'b' }))).toEqual(['a', 'c'])
    expect(ids(applyOp(base, { type: 'delete_slide', id: 'x' }))).toEqual(['a', 'b', 'c'])
    const one = deck([slide('a')])
    expect(ids(applyOp(one, { type: 'delete_slide', id: 'a' }))).toEqual(['a'])
  })

  it('move_slide переставляет с ограничением индекса', () => {
    expect(ids(applyOp(base, { type: 'move_slide', id: 'a', index: 2 }))).toEqual(['b', 'c', 'a'])
    expect(ids(applyOp(base, { type: 'move_slide', id: 'c', index: -1 }))).toEqual(['c', 'a', 'b'])
    expect(applyOp(base, { type: 'move_slide', id: 'x', index: 0 })).toBe(base)
  })

  it('set_title обрезает пробелы и длину, пустое не применяет', () => {
    expect(applyOp(base, { type: 'set_title', title: '  Новое  ' }).title).toBe('Новое')
    expect(applyOp(base, { type: 'set_title', title: '   ' }).title).toBe('Презентация')
    expect(applyOp(base, { type: 'set_title', title: 'я'.repeat(500) }).title).toHaveLength(MAX_TITLE)
  })

  it('replace_slides заменяет слайды и дополняет факты, пустой список игнорирует', () => {
    const fact = { id: 'F-1', raw: '5', value: 5, ref: { source: 'a', block: 0 }, context: '' }
    const next = applyOp(base, { type: 'replace_slides', slides: [slide('z')], facts: { 'F-1': fact } })
    expect(ids(next)).toEqual(['z'])
    expect(next.facts['F-1']).toEqual(fact)
    expect(applyOp(base, { type: 'replace_slides', slides: [] })).toBe(base)
  })

  it('неизвестная операция — ошибка', () => {
    expect(() => applyOp(base, unknownOp())).toThrow('Неизвестный вариант: {"type":"nope","title":"x"}')
  })
})

describe('inverseOp', () => {
  const base = deck([slide('a'), slide('b', 'kpi'), slide('c')], 'Было')
  const cases: Op[] = [
    { type: 'update_slide', slide: slide('b', 'chart') },
    { type: 'insert_slide', index: 1, slide: slide('n') },
    { type: 'delete_slide', id: 'b' },
    { type: 'move_slide', id: 'a', index: 2 },
    { type: 'set_title', title: 'Стало' },
    { type: 'replace_slides', slides: [slide('z')] },
  ]

  it.each(cases)('применение обратной операции возвращает документ: $type', (op) => {
    const inv = inverseOp(base, op)
    const back = applyOp(applyOp(base, op), inv)
    expect(ids(back)).toEqual(ids(base))
    expect(back.title).toBe(base.title)
    expect(back.slides).toEqual(base.slides)
  })

  it('удаление отсутствующего или единственного слайда — та же операция', () => {
    const op: Op = { type: 'delete_slide', id: 'x' }
    expect(inverseOp(base, op)).toBe(op)
    const single: Op = { type: 'delete_slide', id: 'a' }
    expect(inverseOp(deck([slide('a')]), single)).toBe(single)
  })

  it('обратная к правке неизвестного слайда — сама правка', () => {
    const op: Op = { type: 'update_slide', slide: slide('x') }
    expect(inverseOp(base, op)).toEqual(op)
  })

  it('неизвестная операция — ошибка', () => {
    expect(() => inverseOp(base, unknownOp())).toThrow('Неизвестный вариант')
  })
})

describe('текст', () => {
  it('plain и text', () => {
    expect(plain([{ text: 'a' }, { text: 'b', fact: 'F-1' }])).toBe('ab')
    expect(text('')).toEqual([])
    expect(text('x')).toEqual([{ text: 'x' }])
  })

  it('newId — 12 шестнадцатеричных символов', () => {
    expect(newId()).toMatch(/^[0-9a-f]{12}$/u)
    expect(newId()).not.toBe(newId())
  })
})

describe('parseNumber', () => {
  it.each([
    ['12', 12],
    ['1 742,5 %', 1742.5],
    ['1 000', 1000],
    ['3.5 млн', 3.5],
    ['−7', -7],
    ['-0,5', -0.5],
    ['98,7%', 98.7],
  ])('%s → %d', (raw, n) => {
    expect(parseNumber(raw)).toBe(n)
  })

  it.each(['', 'много', '12.05.2024', 'около 5'])('%s — не число', (raw) => {
    expect(parseNumber(raw)).toBeNull()
  })
})

describe('unitKey', () => {
  it.each([
    ['98,7 %', '%'],
    ['12 процентов', '%'],
    ['1,4 млрд', 'млрд'],
    ['2 миллиарда', 'млрд'],
    ['3 миллиона', 'млн'],
    ['5 тыс.', 'тыс'],
    ['5 тысяч', 'тыс'],
    ['7 руб...', 'руб'],
    ['15', ''],
    // без числа единицы нет (как pg_core.numbers.unit_key)
    ['школ', ''],
  ])('%s → %s', (raw, unit) => {
    expect(unitKey(raw)).toBe(unit)
  })
})

describe('пункты', () => {
  it('blankItem и blankNote', () => {
    const it1 = blankItem()
    expect(it1.text).toEqual([])
    expect(isNote(it1)).toBe(false)
    const note = blankNote()
    expect(isNote(note)).toBe(true)
    expect(isNote(item('x', '5', 'подпись'))).toBe(false)
  })

  it('splitMixed разделяет цифры и пояснения', () => {
    const items = [item('a', '5', 'x'), blankNote(), item('c', '7'), { ...item('d', '', 'пояснение') }]
    expect(splitMixed(items)).toEqual({ numbers: [0, 2], notes: [1, 3] })
  })

  it('chartHorizontal: много столбцов или длинные подписи', () => {
    const short = [item('a', '1', 'x'), item('b', '2', 'y')]
    expect(chartHorizontal(short)).toBe(false)
    expect(chartHorizontal(Array.from({ length: 6 }, (_, i) => item(String(i), '1', 'x')))).toBe(true)
    expect(chartHorizontal([item('a', '1', 'очень длинная подпись столбца')])).toBe(true)
    expect(chartHorizontal([item('a', '1 234 567 890', 'x')])).toBe(true)
  })
})

describe('blankSlide', () => {
  it.each(KINDS)('%s: число пунктов в пределах вида', (kind) => {
    const s = blankSlide(kind)
    expect(s.kind).toBe(kind)
    const spec = KIND_ITEMS[kind]
    if (spec) {
      expect(s.items.length).toBeGreaterThanOrEqual(Math.min(spec.min, 2))
      expect(s.items.length).toBeLessThanOrEqual(spec.max)
    } else {
      expect(s.items).toEqual([])
    }
  })

  it('у таблицы ячейки, у смешанных видов последний пункт — пояснение', () => {
    expect(blankSlide('table').items.every((i) => i.cells?.length === 2)).toBe(true)
    const blocks = blankSlide('blocks').items
    expect(blocks.at(-1) && isNote(blocks.at(-1) ?? blankItem())).toBe(true)
    expect(blankSlide('quote').items).toHaveLength(1)
  })
})

describe('exportFallback', () => {
  it('виды без рисунка всегда выходят как в редакторе', () => {
    expect(exportFallback(slide('a', 'bullets'))).toBeNull()
    expect(exportFallback(slide('a', 'title'))).toBeNull()
  })

  it('мало заполненных пунктов', () => {
    expect(exportFallback(slide('a', 'chart', [item('1', '5', 'a')]))).toContain('заполните больше пунктов')
  })

  it('таблица без шапки и с шапкой', () => {
    const rows = [item('h', '', 'Показатель', ['', '']), item('r1', '', 'a', ['1', '2']), item('r2', '', 'b', ['3', '4'])]
    expect(exportFallback(slide('t', 'table', rows))).toContain('шапку')
    rows[0] = item('h', '', 'Показатель', ['2023', '2024'])
    expect(exportFallback(slide('t', 'table', rows))).toBeNull()
  })

  it('главная цифра пустая', () => {
    expect(exportFallback(slide('f', 'focus', [item('1', '', 'подпись'), item('2', '', 'ещё')]))).toContain('главную цифру')
    expect(exportFallback(slide('f', 'focus', [item('1', '5', 'подпись')]))).toBeNull()
  })

  it('не число в диаграмме', () => {
    const s = slide('c', 'chart', [item('1', 'много', 'a'), item('2', '5', 'b')])
    expect(exportFallback(s)).toContain('«много» — не число')
  })

  it('разные единицы на оси и в круге', () => {
    expect(exportFallback(slide('c', 'chart', [item('1', '5 %', 'a'), item('2', '7 млн', 'b')]))).toContain('у столбцов разные единицы')
    expect(exportFallback(slide('p', 'pie', [item('1', '5 %', 'a'), item('2', '7 млн', 'b')]))).toContain('у частей разные единицы')
  })

  it('круг с неположительной частью и корректный круг', () => {
    expect(exportFallback(slide('p', 'pie', [item('1', '0', 'a'), item('2', '7', 'b')]))).toContain('положительное значение')
    expect(exportFallback(slide('p', 'pie', [item('1', '3', 'a'), item('2', '7', 'b')]))).toBeNull()
  })

  it('смешанные виды считают только пункты с цифрой, цитата — только с текстом', () => {
    expect(exportFallback(slide('b', 'blocks', [item('1', '', 'пояснение')]))).toContain('заполните больше')
    expect(exportFallback(slide('b', 'blocks', [item('1', '5', 'цифра')]))).toBeNull()
    expect(exportFallback(slide('q', 'quote', [item('1', 'автор', '')]))).toContain('заполните больше')
    expect(exportFallback(slide('q', 'quote', [item('1', '', 'цитата')]))).toBeNull()
  })

  it('пояснение без цифры в смешанном виде не мешает, разные единицы в kpi допустимы', () => {
    expect(exportFallback(slide('k', 'kpi', [item('1', '5 %', 'a'), item('2', '7 млн', 'b')]))).toBeNull()
  })
})

const tableRow = (id: string, cells: number) => item(id, id, '', Array.from({ length: cells }, () => 'ячейка'))

const wideTable = (cells: number, rows: number) =>
  slide('t', 'table', [tableRow('h', cells), ...Array.from({ length: rows }, (_, k) => tableRow(`r${String(k)}`, cells))])

describe('canAddAfter: слайд должен поместиться', () => {
  it('таблица в 3–4 столбца — не больше 5 строк, в 1–2 столбца — до предела вида', () => {
    expect(canAddAfter(wideTable(4, 4), 1)).toBe(true)
    expect(canAddAfter(wideTable(4, 5), 1)).toBe(false)
    expect(canAddAfter(wideTable(3, 5), 1)).toBe(false)
    expect(canAddAfter(wideTable(2, 5), 1)).toBe(true)
    expect(canAddAfter(wideTable(2, 7), 1)).toBe(false)
  })

  it('в блоках не больше двух цифр, пояснения добавляются', () => {
    const blocks = slide('b', 'blocks', [item('a', '1 240', 'подпись'), item('b', '96 %', 'подпись'), item('n', '', 'пояснение')])
    expect(canAddAfter(blocks, 0)).toBe(false)
    expect(canAddAfter(blocks, 2)).toBe(true)
    expect(canAddAfter({ ...blocks, items: blocks.items.slice(1) }, 0)).toBe(true)
  })
})
