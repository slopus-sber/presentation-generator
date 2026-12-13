// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import type { DraftDeck } from '../api/types'
import { item, slide } from '../test/factories'
import { CARET, liveDeck, reveal } from './liveReveal'

const A = slide('a', 'bullets', [item('i1', '', 'пункт')], 'Итоги')
const B = slide('b', 'bullets', [], 'План')

function draft(over: Partial<DraftDeck> = {}): DraftDeck {
  return { title: 'Отчёт', speaker: 'Иванов', slides: [A, B], writing: false, complete: false, total: 3, ...over }
}

const text = (segs: { text: string }[]) => segs.map(part => part.text).join('')

describe('liveDeck', () => {
  it('без черновика — заготовки по плану между титульным и финальным', () => {
    const { slides, order, complete } = liveDeck(null, 2)
    expect(slides.map(each => each.kind)).toEqual(['title', 'bullets', 'bullets', 'closing'])
    expect(order).toEqual([])
    expect(complete).toBe(false)
  })

  it('последний слайд ещё пишется: печатаем только дописанные; название пустое', () => {
    const { slides, order } = liveDeck(draft(), 0)
    expect(order).toEqual([1])
    expect(slides).toHaveLength(5)
    expect(slides[0]?.title).toEqual([])
    expect(text(slides[0]?.subtitle ?? [])).toBe('Иванов')
  })

  it('модель начала следующий слайд — предыдущий дописан', () => {
    expect(liveDeck(draft({ writing: true }), 0).order).toEqual([1, 2])
  })

  it('ответ дописан: печатаем и название, и финальный слайд', () => {
    const { slides, order } = liveDeck(draft({ complete: true, total: 2 }), 0)
    expect(order).toEqual([1, 2, 0, 3])
    expect(text(slides[0]?.title ?? [])).toBe('Отчёт')
  })
})

describe('reveal', () => {
  it('печатает по символам с курсором и скрывает недописанные пункты', () => {
    const view = reveal(draft({ writing: true }), 0, 3)
    expect(view.states).toEqual(['pending', 'typing', 'hidden', 'pending', 'pending'])
    expect(view.cursor).toBe(1)
    expect(text(view.slides[1]?.title ?? [])).toBe(`Ито${CARET}`)
    expect(view.slides[1]?.items).toEqual([])
    expect(view.target).toBe('Итоги'.length + 'пункт'.length + 'План'.length)
  })

  it('напечатанный слайд целиком, с заметками', () => {
    const view = reveal(draft({ writing: true }), 0, 100)
    expect(view.states.slice(1, 3)).toEqual(['done', 'done'])
    expect(view.slides[1]).toEqual(A)
  })

  it('печатать нечего: курсор над первым недописанным, а до первого слайда — над титульным', () => {
    expect(reveal(null, 2, 0).cursor).toBe(0)
    expect(reveal(draft({ writing: true }), 0, 100).cursor).toBe(3)
    expect(reveal(draft({ complete: true, total: 2 }), 0, 1000).cursor).toBeNull()
  })
})
