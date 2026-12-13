// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useDismiss } from './useDismiss'

function Menu({ open, close }: Readonly<{ open: boolean; close: () => void }>) {
  const menu = useRef<HTMLDivElement>(null)
  useDismiss(open, menu, close)
  return (
    <div>
      <button type="button">снаружи</button>
      <div ref={menu}>
        <button type="button" aria-haspopup="menu">меню</button>
        {open && (
          <div role="menu">
            <button type="button" role="menuitem">первый</button>
            <button type="button" role="menuitem">второй</button>
            <button type="button" role="menuitem">третий</button>
          </div>
        )}
      </div>
    </div>
  )
}

function opened() {
  const close = vi.fn<() => void>()
  const view = render(<Menu open close={close} />)
  return { close, view }
}

const item = (name: string) => screen.getByRole('menuitem', { name })

afterEach(() => {
  cleanup()
})

describe('useDismiss: клавиатура', () => {
  it('при открытии ставит фокус на первый пункт; стрелки ходят по кругу, Home и End — к краям', () => {
    opened()
    expect(document.activeElement).toBe(item('первый'))
    fireEvent.keyDown(item('первый'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(item('третий'))
    fireEvent.keyDown(item('третий'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('первый'))
    fireEvent.keyDown(item('первый'), { key: 'End' })
    expect(document.activeElement).toBe(item('третий'))
    fireEvent.keyDown(item('третий'), { key: 'Home' })
    expect(document.activeElement).toBe(item('первый'))
  })

  it('чужие клавиши и клавиши вне пунктов не трогает', () => {
    opened()
    fireEvent.keyDown(item('первый'), { key: 'a' })
    expect(document.activeElement).toBe(item('первый'))
    fireEvent.keyDown(screen.getByRole('button', { name: 'снаружи' }), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('первый'))
  })

  it('Escape закрывает меню', () => {
    const { close } = opened()
    fireEvent.keyDown(item('второй'), { key: 'Escape' })
    expect(close).toHaveBeenCalledOnce()
  })
})

describe('useDismiss: мышь и закрытие', () => {
  it('щелчок вне меню закрывает его, внутри — нет', () => {
    const { close } = opened()
    fireEvent.mouseDown(item('второй'))
    expect(close).not.toHaveBeenCalled()
    fireEvent.mouseDown(screen.getByRole('button', { name: 'снаружи' }))
    expect(close).toHaveBeenCalledOnce()
  })

  it('после закрытия возвращает фокус на кнопку меню', () => {
    const { close, view } = opened()
    view.rerender(<Menu open={false} close={close} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'меню' }))
  })

  it('закрытое меню не слушает клавиши', () => {
    const close = vi.fn<() => void>()
    render(<Menu open={false} close={close} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
  })
})
