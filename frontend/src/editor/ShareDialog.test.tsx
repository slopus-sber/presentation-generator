// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ApiError, api } from '../api/http'
import type { Sharing } from '../api/types'
import { stubDialog } from '../test/dialog'
import { ShareDialog } from './ShareDialog'

const PRIVATE: Sharing = { role: 'owner', access: 'private', share_token: null }
const SHARED: Sharing = { role: 'owner', access: 'view', share_token: 't1' }

function dialog(sharing: Sharing) {
  const onChange = vi.fn<(next: Sharing) => void>()
  const onClose = vi.fn<() => void>()
  render(<ShareDialog projectId="p1" sharing={sharing} onChange={onChange} onClose={onClose} />)
  return { onChange, onClose }
}

async function settle() {
  await act(async () => {
    await Promise.resolve()
  })
}

beforeAll(() => {
  stubDialog()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('ShareDialog: доступ', () => {
  it('закрытая презентация: ссылки нет, выбран «Только я»', () => {
    dialog(PRIVATE)
    expect(screen.getByRole('radio', { name: 'Только я' })).toHaveProperty('checked', true)
    expect(screen.queryByLabelText('Ссылка')).toBeNull()
  })

  it('смена режима сохраняется на сервере', async () => {
    const setAccess = vi.spyOn(api, 'setAccess').mockResolvedValue(SHARED)
    const { onChange } = dialog(PRIVATE)
    fireEvent.click(screen.getByRole('radio', { name: 'Все, у кого есть ссылка, — просмотр' }))
    await settle()
    expect(setAccess).toHaveBeenCalledWith('p1', 'view')
    expect(onChange).toHaveBeenCalledWith(SHARED)
  })

  it('ошибка сервера показывается в окне', async () => {
    vi.spyOn(api, 'setAccess').mockRejectedValue(new ApiError(403, 'Нет доступа'))
    const { onChange } = dialog(PRIVATE)
    fireEvent.click(screen.getByRole('radio', { name: 'Все, у кого есть ссылка, — редактирование' }))
    await settle()
    expect(screen.getByText('Нет доступа')).toBeTruthy()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('кнопка закрытия закрывает окно', () => {
    const { onClose } = dialog(PRIVATE)
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('ShareDialog: ссылка', () => {
  it('копирует ссылку и на время говорит «Скопировано»', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    dialog(SHARED)
    expect(screen.getByLabelText<HTMLInputElement>('Ссылка').value).toBe(`${location.origin}/s/t1`)
    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }))
    await settle()
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/s/t1`)
    expect(screen.getByRole('button', { name: 'Скопировано' })).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
    })
    expect(screen.getByRole('button', { name: 'Копировать' })).toBeTruthy()
    vi.unstubAllGlobals()
  })

  it('без доступа к буферу выделяет ссылку для ручного копирования', async () => {
    vi.stubGlobal('navigator', {})
    dialog(SHARED)
    const input = screen.getByLabelText<HTMLInputElement>('Ссылка')
    const select = vi.spyOn(input, 'select')
    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }))
    await settle()
    expect(select).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Скопировано' })).toBeNull()
    vi.unstubAllGlobals()
  })

  it('новая ссылка — только после подтверждения', async () => {
    const reset = vi.spyOn(api, 'resetLink').mockResolvedValue({ ...SHARED, share_token: 't2' })
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false)
    dialog(SHARED)
    fireEvent.click(screen.getByRole('button', { name: 'Выдать новую ссылку' }))
    expect(reset).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Выдать новую ссылку' }))
    await settle()
    expect(reset).toHaveBeenCalledWith('p1')
  })
})
