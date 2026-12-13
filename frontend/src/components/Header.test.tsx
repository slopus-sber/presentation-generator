// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/http'
import type { User } from '../api/types'
import { SessionContext, type SessionValue } from '../lib/sessionContext'
import { Header } from './Header'
import { VoiceButton } from './VoiceButton'

const USER: User = { id: 'u1', email: 'anna@example.ru', name: 'Анна' }
const NO_NAME: User = { ...USER, name: '' }

function Where() {
  const location = useLocation()
  return <p data-testid="where">{location.pathname}</p>
}

const setUser = vi.fn<SessionValue['setUser']>()
const GUEST: SessionValue = { user: null, ready: true, setUser }
const ANNA: SessionValue = { ...GUEST, user: USER }
const NAMELESS: SessionValue = { ...GUEST, user: NO_NAME }
const PROJECTS = ['/projects']
const PROJECT = ['/p/42']
const LOGIN = ['/login']

// Окно с ошибкой в тестах не открываем.
function silence(): void {
  // ничего не показываем
}

function header(session: SessionValue, entries: string[] = PROJECTS) {
  setUser.mockClear()
  render(
    <SessionContext value={session}>
      <MemoryRouter initialEntries={entries}>
        <Header />
        <Where />
      </MemoryRouter>
    </SessionContext>,
  )
}

afterEach(() => {
  cleanup()
})

describe('Header: вход', () => {
  it('гость входит и возвращается на ту же страницу', () => {
    header(GUEST, PROJECT)
    expect(screen.getByRole('link', { name: 'Войти' }).getAttribute('href')).toBe('/login?next=%2Fp%2F42')
  })

  it('на странице входа ссылка без возврата', () => {
    header(GUEST, LOGIN)
    expect(screen.getByRole('link', { name: 'Войти' }).getAttribute('href')).toBe('/login')
  })

  it('показывает имя, а без имени — почту', () => {
    header(ANNA)
    expect(screen.getByText('Анна')).toBeTruthy()
    cleanup()
    header(NAMELESS)
    expect(screen.getByText('anna@example.ru')).toBeTruthy()
  })
})

describe('Header: выход', () => {
  it('выход сбрасывает пользователя и ведёт на главную', async () => {
    vi.spyOn(api, 'logout').mockResolvedValue({ user: null })
    header(ANNA)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Выйти' }))
      await Promise.resolve()
    })
    expect(setUser).toHaveBeenCalledWith(null)
    expect(screen.getByTestId('where').textContent).toBe('/')
  })

  it('ошибка выхода объясняет, что делать', async () => {
    vi.spyOn(api, 'logout').mockRejectedValue('сбой')
    const alert = vi.spyOn(globalThis, 'alert').mockImplementation(silence)
    header(ANNA)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Выйти' }))
      await Promise.resolve()
    })
    expect(alert).toHaveBeenCalledWith('Не получилось выйти. Попробуйте ещё раз.')
    expect(setUser).not.toHaveBeenCalled()
  })
})

describe('VoiceButton', () => {
  it.each([
    ['idle', 'Надиктовать голосом', 'ico mic', ''],
    ['recording', 'Закончить запись', 'ico stop', 'Идёт запись'],
  ] as const)('%s: «%s»', (state, label, icon, status) => {
    const onToggle = vi.fn<() => void>()
    const view = render(<VoiceButton state={state} disabled={false} onToggle={onToggle} />)
    const button = screen.getByRole('button', { name: label })
    expect(button.querySelector('span')?.className).toBe(icon)
    expect(button.getAttribute('aria-pressed')).toBe(String(state === 'recording'))
    expect(view.container.querySelector('.sr')?.textContent).toBe(status)
    fireEvent.click(button)
    expect(onToggle).toHaveBeenCalledOnce()
  })

  it('пока речь распознаётся, кнопка занята и крутится', () => {
    const view = render(<VoiceButton state="sending" disabled={false} onToggle={vi.fn<() => void>()} />)
    expect(screen.getByRole('button')).toHaveProperty('disabled', true)
    expect(view.container.querySelector('.spinner')).not.toBeNull()
    expect(view.container.querySelector('.sr')?.textContent).toBe('Распознаём речь')
  })
})
