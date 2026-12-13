// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { SlidesPicker } from './SlidesPicker'

function Picker({ start }: Readonly<{ start: number }>) {
  const [slides, setSlides] = useState(start)
  return (
    <>
      <SlidesPicker slides={slides} busy={false} onChange={setSlides} />
      <p data-testid="value">{slides}</p>
    </>
  )
}

const value = () => screen.getByTestId('value').textContent
const field = () => screen.getByRole<HTMLInputElement>('textbox')

function openPicker(start = 0) {
  render(<Picker start={start} />)
  fireEvent.click(screen.getByRole('button', { name: /Слайдов/u }))
}

afterEach(() => {
  cleanup()
})

describe('SlidesPicker', () => {
  it('по умолчанию «авто»; «Задать вручную» берёт 10', () => {
    openPicker()
    expect(screen.getByRole('button', { name: /Слайдов/u }).textContent).toBe('Слайдов: авто')
    fireEvent.click(screen.getByRole('radio', { name: /Задать вручную/u }))
    expect(value()).toBe('10')
    fireEvent.click(screen.getByRole('radio', { name: /Автоматически/u }))
    expect(value()).toBe('0')
  })

  it('кнопки − и + меняют число в пределах', () => {
    openPicker(5)
    expect(screen.getByRole('button', { name: 'Меньше слайдов' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: 'Больше слайдов' }))
    expect(value()).toBe('6')
    expect(field().value).toBe('6')
  })

  it('вписанное число вне пределов поправляется после ввода', () => {
    openPicker(10)
    fireEvent.change(field(), { target: { value: '9а9' } })
    expect(value()).toBe('99')
    fireEvent.blur(field())
    expect(value()).toBe('20')
    fireEvent.change(field(), { target: { value: '' } })
    fireEvent.blur(field())
    expect(field().value).toBe('20')
  })

  it('набранный ноль не переключает на «авто»', () => {
    openPicker(10)
    fireEvent.change(field(), { target: { value: '0' } })
    expect(value()).toBe('10')
    expect(screen.getByRole('radio', { name: /Задать вручную/u })).toHaveProperty('checked', true)
    fireEvent.blur(field())
    expect(value()).toBe('5')
  })

  it('Escape с недописанным числом поправляет его', () => {
    openPicker(10)
    fireEvent.change(field(), { target: { value: '3' } })
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(value()).toBe('5')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
