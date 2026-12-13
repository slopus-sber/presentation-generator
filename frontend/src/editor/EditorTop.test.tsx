// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Op } from '../api/types'
import { deck, seg, slide } from '../test/factories'
import { DocumentTitle } from './DocumentTitle'
import { initial, type EditorState } from './editorState'
import { CheckButton } from './TopButtons'

const DECK = deck([{ ...slide('s1', 'title'), title: [seg('Итоги года')] }, slide('s2')], 'Итоги года')
const READY: EditorState = { ...initial, deck: DECK, socket: 'open' }
const OFFLINE: EditorState = { ...READY, socket: 'closed' }
const commit = vi.fn<(ops: Op[], label: string) => void>()

function titleInput(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>('Название презентации')
}

afterEach(() => {
  cleanup()
  commit.mockClear()
})

describe('DocumentTitle', () => {
  it('переименование меняет и титульный слайд с тем же названием', () => {
    render(<DocumentTitle state={READY} project={null} readOnly={false} commit={commit} />)
    fireEvent.change(titleInput(), { target: { value: '  Итоги 2025 ' } })
    fireEvent.blur(titleInput())
    const [ops, label] = commit.mock.calls[0] ?? []
    expect(label).toBe('переименование')
    expect(ops).toEqual([
      { type: 'set_title', title: 'Итоги 2025' },
      { type: 'update_slide', slide: { ...DECK.slides[0], title: [{ text: 'Итоги 2025' }] } },
    ])
    expect(screen.getByText('Сохранено')).toBeTruthy()
  })

  it('пустое и прежнее название не сохраняются; Esc возвращает прежнее', () => {
    render(<DocumentTitle state={READY} project={null} readOnly={false} commit={commit} />)
    fireEvent.change(titleInput(), { target: { value: '   ' } })
    fireEvent.blur(titleInput())
    fireEvent.change(titleInput(), { target: { value: 'Черновик' } })
    fireEvent.keyDown(titleInput(), { key: 'Escape' })
    expect(titleInput().value).toBe('Итоги года')
    expect(commit).not.toHaveBeenCalled()
  })

  it('состояние сохранения и режим просмотра', () => {
    const { rerender } = render(<DocumentTitle state={OFFLINE} project={null} readOnly={false} commit={commit} />)
    expect(screen.getByText(/Нет связи/u)).toBeTruthy()
    rerender(<DocumentTitle state={READY} project={null} readOnly commit={commit} />)
    expect(screen.getByText('Только просмотр')).toBeTruthy()
    expect(screen.queryByLabelText('Название презентации')).toBeNull()
    expect(screen.getByText('Итоги года').className).toBe('title-input static')
    rerender(<DocumentTitle state={initial} project={null} readOnly={false} commit={commit} />)
    expect(screen.getByText('Загружаем…')).toBeTruthy()
  })
})

describe('CheckButton', () => {
  it('число неподтверждённых или галочка', () => {
    const onToggle = vi.fn<() => void>()
    const { rerender } = render(<CheckButton open enabled flagged={3} onToggle={onToggle} />)
    expect(screen.getByLabelText('не подтверждено: 3').className).toBe('check-count bad')
    expect(screen.getByRole('button').className).toBe('btn ghost small check-btn on')
    rerender(<CheckButton open={false} enabled flagged={0} onToggle={onToggle} />)
    expect(screen.getByLabelText('всё подтверждено').textContent).toBe('✓')
    fireEvent.click(screen.getByRole('button'))
    expect(onToggle).toHaveBeenCalledTimes(1)
    rerender(<CheckButton open={false} enabled={false} flagged={0} onToggle={onToggle} />)
    expect(screen.getByLabelText('выключена').textContent).toBe('выкл.')
  })
})
