// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import type { Slide, SlideKind } from '../api/types'
import { item, seg, slide } from '../test/factories'
import { comparisonStyle, slideStyle, slideText } from './slideTypography'

const LONG = 'Количество выпускников, получивших высокие баллы на едином государственном экзамене по профильной математике'
const KINDS: SlideKind[] = [
  'title', 'section', 'bullets', 'kpi', 'statement', 'closing', 'chart', 'pie', 'progress', 'compare', 'timeline',
  'process', 'cards', 'focus', 'columns', 'table', 'line', 'checklist', 'chevrons', 'blocks', 'insights', 'quote',
]

function sample(kind: SlideKind, n: number, long: boolean): Slide {
  const items = Array.from({ length: n }, (_, index) =>
    item(`i${String(index)}`, long ? `1 234 567,${String(index)} млн` : String(index + 5), long ? LONG : `пункт ${String(index)}`, ['12', long ? LONG : 'да']),
  )
  return slide(`${kind}-${String(n)}`, kind, items, long ? LONG : 'Итоги')
}

describe('slideText', () => {
  it('короткие слова остаются со следующим через неразрывный пробел', () => {
    expect(slideText([seg('  В школе и в классе  ')])).toBe('В школе и в классе')
    expect(slideText([seg('(от 5 до 7)')])).toBe('(от 5 до 7)')
  })
})

describe('slideStyle', () => {
  // Снимок фиксирует кегли и отступы всех видов: при рефакторинге расчёты не должны сдвинуться.
  it.each(KINDS)('%s: кегли для 1, 3, 4 и 6 пунктов, коротких и длинных', (kind) => {
    const styles = [1, 3, 4, 6].flatMap(n => [sample(kind, n, false), sample(kind, n, true)]).map(s => slideStyle(s))
    expect(styles).toMatchSnapshot()
  })

  it('без пунктов — только заголовок, у титульного — ничего', () => {
    expect(Object.keys(slideStyle(slide('b', 'bullets', [], 'Итоги')))).toEqual(['--slide-title'])
    expect(slideStyle(slide('t', 'title', [], 'Итоги'))).toEqual({})
  })

  it('длинный заголовок уменьшает кегль, но не ниже 24', () => {
    expect(slideStyle(slide('a', 'bullets', [], 'Итоги'))).toHaveProperty('--slide-title', '44px')
    expect(slideStyle(slide('b', 'bullets', [], `${LONG} ${LONG} ${LONG}`))).toHaveProperty('--slide-title', '24px')
  })
})

describe('comparisonStyle', () => {
  it('кегли «было → стало»', () => {
    expect(comparisonStyle(item('a', '12 %', 'доля'))).toMatchSnapshot()
    expect(comparisonStyle(item('b', '1 234 567 890 рублей', LONG))).toMatchSnapshot()
  })
})
