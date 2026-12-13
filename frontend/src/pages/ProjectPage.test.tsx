// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { initial, type EditorState } from '../editor/editorState'
import { ProjectPage } from './ProjectPage'

const editorState = vi.hoisted(() => ({ current: undefined as EditorState | undefined }))

vi.mock('../components/Header', () => ({ AccountNav: () => <nav />, Brand: () => <span /> }))
vi.mock('../editor/ProjectEditor', () => ({ ProjectEditor: ({ id }: Readonly<{ id: string }>) => <p>редактор {id}</p> }))
vi.mock('../editor/useEditor', () => ({ useEditor: () => ({ state: editorState.current }) }))

const ENTRIES = ['/p/42']
const PAGE = <ProjectPage />

function page(state: EditorState) {
  editorState.current = state
  render(
    <MemoryRouter initialEntries={ENTRIES}>
      <Routes>
        <Route path="/p/:id" element={PAGE} />
      </Routes>
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
})

describe('ProjectPage', () => {
  it('открывает редактор проекта', () => {
    page(initial)
    expect(screen.getByText('редактор 42')).toBeTruthy()
  })

  it.each([404, 403])('нет проекта или доступа (%i): объясняет и предлагает создать новую', status => {
    page({ ...initial, error: 'Не найдено', errorStatus: status })
    expect(screen.getByRole('heading').textContent).toBe('Презентация не найдена')
    expect(screen.getByRole('link', { name: 'Создать новую' }).getAttribute('href')).toBe('/')
  })

  it('другая ошибка: показывает её и даёт повторить', () => {
    const reload = vi.fn<() => void>()
    vi.stubGlobal('location', { reload })
    page({ ...initial, error: 'Сервис временно недоступен', errorStatus: 502 })
    expect(screen.getByRole('heading').textContent).toBe('Не получилось открыть презентацию')
    expect(screen.getByText('Сервис временно недоступен')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Попробовать ещё раз' }))
    expect(reload).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })
})
