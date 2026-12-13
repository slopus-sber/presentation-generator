// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, api } from '../api/http'
import type { AdminUser } from '../api/types'
import { Admin } from './Admin'

vi.mock('../components/Header', () => ({ Brand: () => <span /> }))

const ANNA: AdminUser = { id: 'u1', email: 'anna@example.ru', name: 'Анна', social: false, blocked: false, created_at: '2026-12-01T10:00:00Z' }

async function show() {
  render(<Admin />)
  await act(async () => {
    await Promise.resolve()
  })
}

describe('Admin: вход', () => {
  afterEach(cleanup)

  it('без сессии просит войти и после входа показывает пользователей', async () => {
    const users = vi.spyOn(api, 'adminUsers').mockRejectedValueOnce(new ApiError(401, 'Войдите в админку')).mockResolvedValue([ANNA])
    const login = vi.spyOn(api, 'adminLogin').mockResolvedValue({ ok: true })
    await show()
    fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'admin' } })
    fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(login).toHaveBeenCalledWith('admin', 'secret')
    expect(users).toHaveBeenCalledTimes(2)
    expect(await screen.findByText('anna@example.ru')).toBeTruthy()
  })

  it('неверный пароль показывает ошибку', async () => {
    vi.spyOn(api, 'adminUsers').mockRejectedValue(new ApiError(401, 'Войдите в админку'))
    vi.spyOn(api, 'adminLogin').mockRejectedValue(new ApiError(401, 'Неверный логин или пароль'))
    await show()
    fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'admin' } })
    fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'bad' } })
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Неверный логин или пароль')
  })

})

describe('Admin: пользователи', () => {
  afterEach(cleanup)

  it('блокирует и разблокирует пользователя, обновляя список', async () => {
    vi.spyOn(api, 'adminUsers')
      .mockResolvedValueOnce([ANNA])
      .mockResolvedValueOnce([{ ...ANNA, blocked: true }])
      .mockResolvedValueOnce([ANNA])
    const block = vi.spyOn(api, 'adminBlock').mockResolvedValue({ ...ANNA, blocked: true })
    const unblock = vi.spyOn(api, 'adminUnblock').mockResolvedValue(ANNA)
    await show()
    fireEvent.click(await screen.findByRole('button', { name: 'Заблокировать' }))
    expect(await screen.findByText('Заблокирован')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Разблокировать' }))
    expect(await screen.findByRole('button', { name: 'Заблокировать' })).toBeTruthy()
    expect(block).toHaveBeenCalledWith('u1')
    expect(unblock).toHaveBeenCalledWith('u1')
  })

  it('ошибка блокировки видна в строке, а выход возвращает к форме входа', async () => {
    vi.spyOn(api, 'adminUsers').mockResolvedValue([{ ...ANNA, name: '', email: null, social: true }])
    vi.spyOn(api, 'adminBlock').mockRejectedValue(new ApiError(404, 'Пользователь не найден'))
    vi.spyOn(api, 'adminLogout').mockResolvedValue({ ok: true })
    await show()
    expect(await screen.findByText('Вход через ВКонтакте или Яндекс')).toBeTruthy()
    expect(screen.getByText('—')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Заблокировать' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Пользователь не найден')
    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }))
    expect(await screen.findByLabelText('Логин')).toBeTruthy()
  })
})
