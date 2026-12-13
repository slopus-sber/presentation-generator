// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PresenceUser } from '../api/types'
import { slide } from '../test/factories'
import { CursorHub } from './cursorHub'
import { Presence } from './Presence'

const SLIDES = [slide('s1', 'title'), slide('s2', 'bullets')]

function person(conn: string, name: string, role: PresenceUser['role'] = 'editor'): PresenceUser {
  return { conn, principal: `u-${name}`, name, role }
}

function shown(users: PresenceUser[], hub = new CursorHub()) {
  const onSelect = vi.fn<(index: number) => void>()
  const view = render(<Presence users={users} me="u-я" cursors={hub} slides={SLIDES} onSelect={onSelect} />)
  return { onSelect, view }
}

afterEach(() => {
  cleanup()
})

describe('Presence', () => {
  it('без других участников ничего не показывает', () => {
    const { view } = shown([person('c1', 'я')])
    expect(view.container.childElementCount).toBe(0)
  })

  it('одного человека в нескольких вкладках показывает один раз, с ролью', () => {
    shown([person('c1', 'я'), person('c2', 'анна', 'viewer'), person('c3', 'анна', 'viewer')])
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Сейчас в презентации: анна (смотрит)')
    expect(screen.getByText('А').title).toBe('анна (смотрит)')
  })

  it('прячет лишних за счётчиком', () => {
    shown(['а', 'б', 'в', 'г', 'д', 'е'].map((name, index) => person(`c${String(index)}`, name)))
    expect(screen.getByText('+2').title).toContain('Сейчас в презентации')
  })

  it('по аватару открывает слайд, где сейчас человек', () => {
    const hub = new CursorHub()
    hub.setMe('c1')
    const { onSelect } = shown([person('c2', 'борис')], hub)
    act(() => {
      hub.receive({ conn: 'c2', principal: 'u-борис', name: 'борис', slide: 's2', x: 0.5, y: 0.5, field: null, sel: null })
    })
    const avatar = screen.getByRole('button', { name: 'Перейти к слайду, где борис' })
    expect(avatar.title).toBe('борис (редактирует), слайд 2. Нажмите, чтобы перейти к нему')
    fireEvent.click(avatar)
    expect(onSelect).toHaveBeenCalledWith(1)
  })
})
