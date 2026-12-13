// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import { slide } from '../test/factories'
import { deckSeconds, formatDuration, slideSeconds, speakerNotes, speechSeconds, spokenWords } from './speech'

const words = (count: number) => Array.from({ length: count }, () => 'слово').join(' ')

describe('spokenWords', () => {
  it('считает слова и числа так, как их произносят', () => {
    expect(spokenWords('')).toBe(0)
    expect(spokenWords('В регионе работает школа')).toBe(4)
    // «сто двадцать пять» — три слова.
    expect(spokenWords('125 школ')).toBe(4)
    // «двадцать одна тысяча четыреста тридцать» — пробел внутри числа не делит его на два.
    expect(spokenWords('21 430 выпускников')).toBe(5)
    // «семьдесят восемь и четыре» — дробная часть тоже звучит.
    expect(spokenWords('78,4 %')).toBe(3)
    expect(spokenWords('Северо-Запад, т. е. «ИТ»')).toBe(4)
  })
})

describe('время', () => {
  it('110 слов — минута, на слайд ещё пауза, округление вверх до 5 секунд', () => {
    expect(speechSeconds(words(110))).toBe(60)
    expect(slideSeconds(words(110))).toBe(65)
    expect(slideSeconds('')).toBe(5)
    expect(slideSeconds(words(20))).toBe(15)
  })

  it('время выступления — сумма слайдов, пустые заметки титула и финала берутся из шаблона', () => {
    const title = slide('t', 'title', [], 'Итоги года')
    const body = { ...slide('b'), notes: words(110) }
    const closing = slide('c', 'closing', [], 'Спасибо за внимание')
    expect(speakerNotes(title)).toBe('Добрый день! Тема моего выступления — «Итоги года».')
    expect(speakerNotes(closing)).toContain('Спасибо за внимание!')
    expect(speakerNotes(slide('x'))).toBe('')
    const total = deckSeconds([title, body, closing])
    expect(total).toBe(slideSeconds(speakerNotes(title)) + 65 + slideSeconds(speakerNotes(closing)))
  })

  it('формат: секунды, минуты с секундами, ровные минуты', () => {
    expect(formatDuration(45)).toBe('≈ 45 с')
    expect(formatDuration(80)).toBe('≈ 1 мин 20 с')
    expect(formatDuration(720)).toBe('≈ 12 мин')
  })
})
