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

describe('Admin', () => {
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

  it('блокирует и разблокирует пользователя', async () => {
    vi.spyOn(api, 'adminUsers').mockResolvedValue([ANNA])
    const setBlocked = vi
      .spyOn(api, 'adminSetBlocked')
      .mockResolvedValueOnce({ ...ANNA, blocked: true })
      .mockResolvedValueOnce(ANNA)
    await show()
    fireEvent.click(await screen.findByRole('button', { name: 'Заблокировать' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Разблокировать' }))
    expect(await screen.findByRole('button', { name: 'Заблокировать' })).toBeTruthy()
    expect(setBlocked.mock.calls).toEqual([
      ['u1', true],
      ['u1', false],
    ])
  })
})
