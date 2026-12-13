// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Slide } from '../api/types'
import { slide } from '../test/factories'
import { Slideshow } from './Slideshow'

vi.mock('../components/SlideView', () => ({ SlideView: ({ n }: { n: number }) => <p data-testid="shown">{n}</p> }))

const SLIDES: Slide[] = [slide('a'), { ...slide('b'), transition: 'fade' }, slide('c')]

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true
    },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new Event('close'))
    },
  })
})

afterEach(() => {
  cleanup()
})

/** Показ с текущим слайдом в состоянии — как в редакторе. */
function Deck({ start }: Readonly<{ start: number }>) {
  const [index, setIndex] = useState(start)
  return <Slideshow slides={SLIDES} index={index} onSelect={setIndex} />
}

function key(name: string) {
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: name }))
  })
}

const shown = () => screen.getByTestId('shown').textContent

describe('Slideshow', () => {
  it('показ с текущего слайда, клавиши вперёд/назад/в начало/в конец', () => {
    render(<Deck start={1} />)
    fireEvent.click(screen.getByText('Показ'))
    expect(shown()).toBe('2')
    expect(document.querySelector('.show-fade')).toBeTruthy()
    key('ArrowRight')
    expect(screen.getAllByTestId('shown').map(x => x.textContent)).toEqual(['2', '3'])
    key('Home')
    expect(screen.getAllByTestId('shown').at(-1)?.textContent).toBe('1')
    key('End')
    expect(screen.getByText('3 / 3')).toBeTruthy()
    key('ArrowLeft')
    expect(screen.getByText('2 / 3')).toBeTruthy()
  })

  it('на последнем слайде «вперёд» завершает показ и возвращает фокус на кнопку', () => {
    render(<Deck start={2} />)
    const trigger = screen.getByText('Показ').closest('button')
    if (trigger) {
      fireEvent.click(trigger)
    }
    expect(screen.getByLabelText('Завершить показ', { selector: '.show-advance' })).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Завершить показ', { selector: '.show-controls button' }))
    expect(screen.queryByTestId('shown')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('кнопки показа и выход по Esc', () => {
    render(<Deck start={0} />)
    fireEvent.click(screen.getByText('Показ'))
    expect(screen.getByLabelText<HTMLButtonElement>('Предыдущий слайд').disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Следующий слайд'))
    expect(screen.getByText('2 / 3')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Предыдущий слайд'))
    expect(screen.getByText('1 / 3')).toBeTruthy()
    key('Escape')
    expect(screen.queryByTestId('shown')).toBeNull()
  })
})
