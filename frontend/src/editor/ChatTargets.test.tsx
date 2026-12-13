// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Target } from '../api/types'
import { item, slide } from '../test/factories'
import { TargetChips } from './ChatTargets'
import type { Targets } from './useTargets'

const SLIDES = [slide('s1', 'bullets', [item('i1', '', 'пункт')], 'Итоги')]
const TITLE: Target = { slide_id: 's1', part: 'title' }
const GONE: Target = { slide_id: 's9', part: 'title' }

function selection(targets: Target[]): Targets {
  return {
    targets,
    picking: false,
    toggle: vi.fn<Targets['toggle']>(),
    remove: vi.fn<Targets['remove']>(),
    clear: vi.fn<Targets['clear']>(),
    togglePicking: vi.fn<Targets['togglePicking']>(),
    stopPicking: vi.fn<Targets['stopPicking']>(),
  }
}

function chips(targets: Target[]) {
  const sel = selection(targets)
  const view = render(<TargetChips slides={SLIDES} sel={sel} />)
  return { sel, view }
}

afterEach(() => {
  cleanup()
})

describe('TargetChips', () => {
  it('без выделения или с выделением на удалённом слайде ничего не показывает', () => {
    expect(chips([]).view.container.childElementCount).toBe(0)
    cleanup()
    expect(chips([GONE]).view.container.childElementCount).toBe(0)
  })

  it('показывает выделенное; крестик снимает одно, «Снять всё» — все', () => {
    const { sel } = chips([TITLE, GONE])
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /^Снять выделение: Слайд 1/u }))
    expect(sel.remove).toHaveBeenCalledWith(TITLE)
    fireEvent.click(screen.getByRole('button', { name: 'Снять всё' }))
    expect(sel.clear).toHaveBeenCalledOnce()
  })
})
