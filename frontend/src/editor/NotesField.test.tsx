// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { slide } from '../test/factories'
import { NotesField } from './NotesField'

const words = (count: number) => Array.from({ length: count }, () => 'слово').join(' ')
const FIRST = { ...slide('a'), notes: words(55) }
const SECOND = { ...slide('b'), notes: words(110) }
const SLIDES = [FIRST, SECOND]
const onCommit = vi.fn<(notes: string) => void>()

afterEach(() => {
  cleanup()
  onCommit.mockClear()
})

function time(label: string) {
  return screen.getByText(label).querySelector('b')?.textContent
}

describe('NotesField: хронометраж', () => {
  it('показывает время слайда и всего выступления', () => {
    render(<NotesField slide={FIRST} slides={SLIDES} readOnly={false} onCommit={onCommit} />)
    // 55 слов — 30 с речи и 2 с на смену слайда, вверх до 35 с; второй слайд — 65 с.
    expect(time('Слайд:')).toBe('≈ 35 с')
    expect(time('Всё выступление:')).toBe('≈ 1 мин 40 с')
  })

  it('пересчитывает время, пока докладчик пишет заметки, и сохраняет их', () => {
    render(<NotesField slide={FIRST} slides={SLIDES} readOnly={false} onCommit={onCommit} />)
    const field = screen.getByLabelText('Заметки докладчика')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: words(110) } })
    expect(time('Слайд:')).toBe('≈ 1 мин 5 с')
    expect(time('Всё выступление:')).toBe('≈ 2 мин 10 с')
    fireEvent.blur(field)
    expect(onCommit).toHaveBeenCalledWith(words(110))
  })
})
