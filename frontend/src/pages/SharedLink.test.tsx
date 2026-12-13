// Copyright (c) 2026 SLOPUS Team
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, api } from '../api/http'
import { SharedLink } from './SharedLink'

vi.mock('../components/Header', () => ({ AccountNav: () => <nav />, Brand: () => <span /> }))

const ENTRIES = ['/s/abc']
const PAGE = <SharedLink />
const PROJECT = <p>проект открыт</p>

function visit() {
  render(
    <MemoryRouter initialEntries={ENTRIES}>
      <Routes>
        <Route path="/s/:token" element={PAGE} />
        <Route path="/p/:id" element={PROJECT} />
      </Routes>
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('SharedLink', () => {
  it('по ссылке открывает проект', async () => {
    const open = vi.spyOn(api, 'openShared').mockResolvedValue({ id: 'p1', role: 'viewer' })
    visit()
    expect(screen.getByText('Открываем презентацию…')).toBeTruthy()
    expect(await screen.findByText('проект открыт')).toBeTruthy()
    expect(open).toHaveBeenCalledWith('abc')
  })

  it('отозванная ссылка: объясняет и предлагает создать свою', async () => {
    vi.spyOn(api, 'openShared').mockRejectedValue(new ApiError(404, 'Ссылка больше не действует.'))
    visit()
    const heading = await screen.findByRole('heading')
    expect(heading.textContent).toBe('Не получается открыть презентацию')
    expect(screen.getByText('Ссылка больше не действует. Попросите у автора новую ссылку.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Создать свою презентацию' }).getAttribute('href')).toBe('/')
  })
})
