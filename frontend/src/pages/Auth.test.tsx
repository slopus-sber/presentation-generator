// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/http'
import type { User } from '../api/types'
import { SessionContext, type SessionValue } from '../lib/sessionContext'
import { Auth } from './Auth'

vi.mock('../components/Header', () => ({ Header: () => <header /> }))

const USER: User = { id: 'u1', email: 'anna@example.ru', name: 'Анна' }

function Where() {
  const location = useLocation()
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>
}

const setUser = vi.fn<SessionValue['setUser']>()
const SESSION: SessionValue = { user: null, ready: true, setUser }

const LOGIN = ['/login']
const LOGIN_NEXT = ['/login?next=/p/42']
const LOGIN_EVIL = ['/login?next=//evil.example&moved=3']
const OAUTH_CANCELLED = ['/login?oauth_error=cancelled']

async function show(entries: string[]) {
  render(
    <SessionContext value={SESSION}>
      <MemoryRouter initialEntries={entries}>
        <Auth />
        <Where />
      </MemoryRouter>
    </SessionContext>,
  )
  await act(async () => {
    await Promise.resolve()
  })
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

// У поля пароля в подписи ещё и подсказка, поэтому ищем по типу.
function password(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="password"]')
  if (!input) {
    throw new Error('нет поля пароля')
  }
  return input
}

function fillAll(withName: boolean) {
  if (withName) {
    fill('Как к вам обращаться', 'Анна')
  }
  fill('Электронная почта', 'anna@example.ru')
  fireEvent.change(password(), { target: { value: 'secret-pass' } })
}

async function submit() {
  fireEvent.click(screen.getByRole('button', { name: /^(Войти|Зарегистрироваться)$/u }))
  await act(async () => {
    await Promise.resolve()
  })
}

afterEach(() => {
  cleanup()
  setUser.mockClear()
})

describe('Auth: способы входа', () => {
  it('доступный способ — ссылка, недоступный — неактивная кнопка с пояснением', async () => {
    vi.spyOn(api, 'providers').mockResolvedValue(['yandex'])
    await show(LOGIN_NEXT)
    expect(screen.getByText('Войти через Яндекс').getAttribute('href')).toBe('/api/auth/yandex/start?next=%2Fp%2F42')
    expect(screen.getByText('Войти через ВКонтакте').closest('button')?.disabled).toBe(true)
    expect(screen.getByText('Пока недоступен вход через ВКонтакте.')).toBeTruthy()
  })

  it('список способов не загрузился — все недоступны; ошибка входа через сервис — в подсказке', async () => {
    vi.spyOn(api, 'providers').mockRejectedValue(new Error('нет связи'))
    await show(OAUTH_CANCELLED)
    expect(screen.getByText('Пока недоступен вход через ВКонтакте и Яндекс.')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Вход отменён')
  })
})

describe('Auth: вход и регистрация', () => {
  it('вход ведёт на страницу из next', async () => {
    vi.spyOn(api, 'providers').mockResolvedValue([])
    const login = vi.spyOn(api, 'login').mockResolvedValue({ user: USER, moved: 0 })
    await show(LOGIN_NEXT)
    expect(screen.getByRole('heading').textContent).toBe('Вход в генератор презентаций')
    fillAll(false)
    await submit()
    expect(login).toHaveBeenCalledWith('anna@example.ru', 'secret-pass')
    expect(setUser).toHaveBeenCalledWith(USER)
    expect(screen.getByTestId('where').textContent).toBe('/p/42')
  })

  it('регистрация: чужой next заменяется списком, перенесённые презентации — в адресе', async () => {
    vi.spyOn(api, 'providers').mockResolvedValue([])
    const register = vi.spyOn(api, 'register').mockResolvedValue({ user: USER, moved: 3 })
    await show(LOGIN_EVIL)
    expect(screen.getByText(/\(3 презентации\)/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Регистрация' }))
    expect(screen.getByRole('tab', { name: 'Регистрация' }).className).toBe('on')
    expect(screen.getByText('Не короче 8 символов')).toBeTruthy()
    expect(password().minLength).toBe(8)
    fillAll(true)
    await submit()
    expect(register).toHaveBeenCalledWith('anna@example.ru', 'secret-pass', 'Анна')
    expect(screen.getByTestId('where').textContent).toBe('/projects?moved=3')
  })

  it('отказ сервера — сообщение, форма снова доступна', async () => {
    vi.spyOn(api, 'providers').mockResolvedValue([])
    vi.spyOn(api, 'login').mockRejectedValue(new Error('Неверный пароль'))
    await show(LOGIN)
    fillAll(false)
    await submit()
    expect(screen.getByRole('alert').textContent).toBe('Неверный пароль')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Войти' }).disabled).toBe(false)
  })
})
