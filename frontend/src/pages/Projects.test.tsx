// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/http'
import type { ProjectBrief } from '../api/types'
import { SessionContext, type SessionValue } from '../lib/sessionContext'
import { slide } from '../test/factories'
import { Projects } from './Projects'

vi.mock('../components/Header', () => ({ Header: () => <header /> }))
vi.mock('../components/SlideView', () => ({ SlideView: () => <div data-testid="cover" /> }))

function keepUser() {
  // в тестах вход не меняется
}

const SESSION: SessionValue = { user: { id: 'u1', email: null, name: 'Анна' }, ready: true, setUser: keepUser }

function project(id: string, extra: Partial<ProjectBrief> = {}): ProjectBrief {
  return { id, title: `Доклад ${id}`, status: 'ready', slide_count: 3, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', ...extra }
}

const LIST = ['/projects']
const AFTER_MOVE = ['/projects?moved=2']

async function show(session: SessionValue = SESSION, entries = LIST) {
  render(
    <SessionContext value={session}>
      <MemoryRouter initialEntries={entries}>
        <Projects />
      </MemoryRouter>
    </SessionContext>,
  )
  await act(async () => {
    await Promise.resolve()
  })
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Projects: разделы', () => {
  it('свои и доступные по ссылке — в разных разделах, у чужих нет удаления', async () => {
    vi.spyOn(api, 'projects').mockResolvedValue([
      project('a', { role: 'owner', access: 'view', cover: slide('s1') }),
      project('b', { role: 'viewer', status: 'generating' }),
    ])
    await show()
    expect(screen.getByRole('heading', { name: 'Мои', level: 2 })).toBeTruthy()
    expect(screen.getByText('Доступные по ссылке')).toBeTruthy()
    expect(screen.getByText(/открыт доступ по ссылке/u)).toBeTruthy()
    expect(screen.getByText(/только просмотр/u)).toBeTruthy()
    expect(screen.getByText('Готовится…')).toBeTruthy()
    expect(screen.getAllByTestId('cover')).toHaveLength(1)
    expect(document.querySelectorAll('.slide.placeholder')).toHaveLength(1)
    expect(screen.getByLabelText('Удалить «Доклад a»')).toBeTruthy()
    expect(screen.queryByLabelText('Удалить «Доклад b»')).toBeNull()
  })

  it('пустой список — приглашение создать первую презентацию', async () => {
    vi.spyOn(api, 'projects').mockResolvedValue([])
    await show()
    expect(screen.getByText('Здесь появятся ваши презентации')).toBeTruthy()
  })

  it('гостю и после переноса — подсказки', async () => {
    vi.spyOn(api, 'projects').mockResolvedValue([project('a', { role: 'viewer' })])
    await show({ ...SESSION, user: null }, AFTER_MOVE)
    expect(screen.getByText(/теперь в вашем аккаунте: 2/u)).toBeTruthy()
    expect(screen.getByText(/Вы не вошли/u)).toBeTruthy()
    expect(screen.getByText('Своих презентаций пока нет')).toBeTruthy()
  })

})

describe('Projects: ошибки', () => {
  it('ошибка загрузки и повтор', async () => {
    const load = vi.spyOn(api, 'projects').mockRejectedValueOnce(new Error('Нет связи')).mockResolvedValue([project('a')])
    await show()
    expect(screen.getByRole('alert').textContent).toContain('Нет связи')
    fireEvent.click(screen.getByText('Повторить'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(load).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('Доклад a')).toBeTruthy()
  })

})

describe('Projects: удаление и обновление', () => {
  it('удаление после подтверждения убирает карточку; отказ — ничего не делает', async () => {
    vi.spyOn(api, 'projects').mockResolvedValue([project('a'), project('b')])
    const remove = vi.spyOn(api, 'deleteProject').mockImplementation(async (): Promise<undefined> => {
      // сервер удалил проект, ответ пустой
    })
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await show()
    fireEvent.click(screen.getByLabelText('Удалить «Доклад a»'))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Удалить «Доклад a»'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(remove).toHaveBeenCalledWith('a')
    expect(screen.queryByText('Доклад a')).toBeNull()
    expect(screen.getByText('Доклад b')).toBeTruthy()
  })

  it('не получилось удалить — сообщение об ошибке', async () => {
    vi.spyOn(api, 'projects').mockResolvedValue([project('a')])
    vi.spyOn(api, 'deleteProject').mockRejectedValue(new Error('Нет прав'))
    vi.spyOn(globalThis, 'confirm').mockReturnValue(true)
    await show()
    fireEvent.click(screen.getByLabelText('Удалить «Доклад a»'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('alert').textContent).toContain('Нет прав')
  })

  it('пока что-то готовится, список перечитывается сам', async () => {
    vi.useFakeTimers()
    const load = vi.spyOn(api, 'projects').mockResolvedValue([project('a', { status: 'generating' })])
    await show()
    expect(load).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(load).toHaveBeenCalledTimes(2)
  })
})
