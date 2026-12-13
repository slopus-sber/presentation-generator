// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SlideKind, Transition } from '../api/types'
import { slide } from '../test/factories'
import { Toolbar } from './Toolbar'

const SLIDE = { ...slide('s1', 'chart'), transition: 'fade' as Transition }

function handlers() {
  return {
    onAdd: vi.fn<(kind: SlideKind) => void>(),
    onDuplicate: vi.fn<() => void>(),
    onDelete: vi.fn<() => void>(),
    onMove: vi.fn<(delta: number) => void>(),
    onTransition: vi.fn<(transition: Transition) => void>(),
    onUndo: vi.fn<() => void>(),
    onRedo: vi.fn<() => void>(),
    onTogglePicking: vi.fn<() => void>(),
  }
}

const base = { index: 1, count: 3, canUndo: true, canRedo: false, disabled: false, picking: false }

afterEach(() => {
  cleanup()
})

describe('Toolbar: действия со слайдом', () => {
  it('отмена с подписью, позиция слайда, перемещение и удаление', () => {
    const h = handlers()
    render(<Toolbar {...base} {...h} slide={SLIDE} undoLabel="правка заголовка" />)
    expect(screen.getByTitle('Отменить: правка заголовка (Ctrl+Z)')).toBeTruthy()
    expect(screen.getByText('Слайд 2 из 3')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Переместить слайд выше'))
    fireEvent.click(screen.getByLabelText('Переместить слайд ниже'))
    expect(h.onMove.mock.calls).toEqual([[-1], [1]])
    fireEvent.click(screen.getByTitle('Удалить слайд'))
    fireEvent.click(screen.getByTitle('Дублировать слайд'))
    expect(h.onDelete).toHaveBeenCalledTimes(1)
    expect(h.onDuplicate).toHaveBeenCalledTimes(1)
    expect(screen.getByTitle<HTMLButtonElement>('Повторить (Ctrl+Shift+Z)').disabled).toBe(true)
    expect(screen.getByText('Диаграмма')).toBeTruthy()
  })

  it('переход и выделение для ассистента', () => {
    const h = handlers()
    render(<Toolbar {...base} {...h} slide={SLIDE} picking />)
    const select = screen.getByLabelText<HTMLSelectElement>('Переход к слайду')
    expect(select.value).toBe('fade')
    fireEvent.change(select, { target: { value: 'wipe' } })
    expect(h.onTransition).toHaveBeenCalledWith('wipe')
    const pick = screen.getByText('Выделить для ассистента').closest('button')
    expect(pick?.className).toBe('tool on')
    if (pick) {
      fireEvent.click(pick)
    }
    expect(h.onTogglePicking).toHaveBeenCalledTimes(1)
  })

  it('без слайда: нет вида, переход и выделение недоступны, отмена без подписи', () => {
    render(<Toolbar {...base} {...handlers()} slide={null} count={1} index={0} />)
    expect(screen.queryByText('Вид слайда:')).toBeNull()
    expect(screen.getByLabelText<HTMLSelectElement>('Переход к слайду').disabled).toBe(true)
    expect(screen.getByTitle('Отменить (Ctrl+Z)')).toBeTruthy()
    expect(screen.getByTitle<HTMLButtonElement>('Удалить слайд').disabled).toBe(true)
  })
})

describe('Toolbar: меню «+ Слайд»', () => {
  it('меню открывается, вид добавляется, меню закрывается', () => {
    const h = handlers()
    render(<Toolbar {...base} {...h} slide={SLIDE} />)
    fireEvent.click(screen.getByLabelText('Добавить слайд'))
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Таблица' }))
    expect(h.onAdd).toHaveBeenCalledWith('table')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
