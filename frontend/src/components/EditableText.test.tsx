// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Segment } from '../api/types'
import { slideText } from '../lib/slideTypography'
import { seg } from '../test/factories'
import { EditableText } from './EditableText'

type Commit = (segs: Segment[]) => void

const SOURCE = [seg('5 школ', 'f1')]
// Так поле показывает исходный текст: с типографикой слайда.
const SHOWN = slideText(SOURCE)

function show(extra: { onEnter?: Commit; onBackspaceEmpty?: () => void } = {}) {
  const onCommit = vi.fn<Commit>()
  const view = render(<EditableText segs={SOURCE} onCommit={onCommit} label="Пункт 1" placeholder="Текст" className="sitem" tag="p" {...extra} />)
  const box = screen.getByRole('textbox', { name: 'Пункт 1' })
  return { onCommit, box, view }
}

function type(box: HTMLElement, text: string) {
  box.focus()
  box.textContent = text
}

afterEach(() => {
  cleanup()
})

describe('EditableText: сохранение', () => {
  it('показывает текст и подсказку, тег и класс из пропсов', () => {
    const { box } = show()
    expect(box.tagName).toBe('P')
    expect(box.className).toBe('edit sitem')
    expect(box.textContent).toBe(SHOWN)
    expect(box.dataset['placeholder']).toBe('Текст')
  })

  it('изменённый текст сохраняется одним сегментом без ссылки на факт', () => {
    const { box, onCommit } = show()
    type(box, '  6   школ ')
    fireEvent.blur(box)
    expect(onCommit).toHaveBeenCalledWith([{ text: '6 школ' }])
  })

  it('без изменений — исходные сегменты не трогаются', () => {
    const { box, onCommit } = show()
    type(box, '5  школ')
    fireEvent.blur(box)
    expect(onCommit).not.toHaveBeenCalled()
    expect(box.textContent).toBe(SHOWN)
  })

  it('стёртый текст — пустой список сегментов', () => {
    const { box, onCommit } = show()
    type(box, '   ')
    fireEvent.blur(box)
    expect(onCommit).toHaveBeenCalledWith([])
  })

  it('поле убрали посреди ввода — текст всё равно сохраняется', () => {
    const { box, onCommit, view } = show()
    type(box, 'Семь школ')
    view.unmount()
    expect(onCommit).toHaveBeenCalledWith([{ text: 'Семь школ' }])
  })
})

describe('EditableText: клавиши и вставка', () => {
  it('Enter отдаёт текст в onEnter и уходит из поля, не сохраняя второй раз', () => {
    const onEnter = vi.fn<Commit>()
    const { box, onCommit } = show({ onEnter })
    type(box, 'Новый')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onEnter).toHaveBeenCalledWith([{ text: 'Новый' }])
    expect(document.activeElement).not.toBe(box)
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('Enter без правки отдаёт исходные сегменты', () => {
    const onEnter = vi.fn<Commit>()
    const { box } = show({ onEnter })
    box.focus()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onEnter).toHaveBeenCalledWith(SOURCE)
  })

  it('Escape возвращает исходный текст; Backspace в пустом поле — удаление пункта', () => {
    const onBackspaceEmpty = vi.fn<() => void>()
    const { box } = show({ onBackspaceEmpty })
    type(box, 'черновик')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(box.textContent).toBe(SHOWN)
    fireEvent.keyDown(box, { key: 'Backspace' })
    expect(onBackspaceEmpty).not.toHaveBeenCalled()
    box.textContent = ''
    fireEvent.keyDown(box, { key: 'Backspace' })
    expect(onBackspaceEmpty).toHaveBeenCalledTimes(1)
  })

  it('вставка — только текст одной строкой', () => {
    const { box } = show()
    box.focus()
    box.textContent = ''
    const range = document.createRange()
    range.selectNodeContents(box)
    globalThis.getSelection()?.removeAllRanges()
    globalThis.getSelection()?.addRange(range)
    act(() => {
      fireEvent.paste(box, { clipboardData: { getData: () => 'две\nстроки' } })
    })
    expect(box.textContent).toBe('две строки')
  })
})
