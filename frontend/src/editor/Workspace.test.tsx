// Copyright (c) 2026 SLOPUS Team
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useMemo } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { CheckEntry, Slide } from '../api/types'
import { item, slide } from '../test/factories'
import { CursorHub } from './cursorHub'
import { useTargets } from './useTargets'
import { Workspace } from './Workspace'

// В jsdom нет раскладки: наблюдатели размеров и прокрутка — заглушки.
class NoResize {
  observe() {
    // размеров в jsdom нет
  }
  unobserve() {
    // размеров в jsdom нет
  }
  disconnect() {
    // размеров в jsdom нет
  }
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', NoResize)
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true, writable: true })
  Object.defineProperty(Range.prototype, 'getClientRects', { value: () => [], configurable: true, writable: true })
  // Шрифты в jsdom не загружаются: слайд меряет текст после document.fonts.ready.
  Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true })
})

afterEach(() => {
  cleanup()
})

const cover: Slide = { ...slide('s1', 'title', [], 'Итоги года'), subtitle: [] }
const chart = slide('s2', 'chart', [item('i1', '5', 'школ')], 'Диаграмма')
const SLIDES = [cover, chart]
const NO_ENTRIES = new Map<string, CheckEntry[]>()
const noop = () => {
  // действие в тесте не нужно
}

function actions() {
  return {
    onTransition: vi.fn(),
    onAdd: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onMove: vi.fn(),
    onThumbMove: vi.fn(),
    onNotes: vi.fn(),
    edit: { onChange: vi.fn() },
  }
}

interface HarnessProps {
  current?: number
  readOnly?: boolean
  frame?: { slideId: string; slide: Slide; typing: boolean }
  thinking?: boolean
  skip?: () => void
  deletedN?: number | null
  unconfirmed?: Map<string, CheckEntry[]>
}

const hub = new CursorHub()
const FRAME_COVER = { slideId: 's1', slide: cover, typing: true }
const FRAME_CHART = { slideId: 's2', slide: chart, typing: false }

function Harness({ current = 0, readOnly = false, frame, thinking = false, skip = noop, deletedN = null, unconfirmed = NO_ENTRIES }: Readonly<HarnessProps>) {
  const sel = useTargets(SLIDES, noop)
  const agent = useMemo(() => ({ frame, thinking, skip, select: noop }), [frame, thinking, skip])
  const deleted = useMemo(() => ({ deletedN, remember: noop, restore: noop, hide: noop }), [deletedN])
  return (
    <Workspace
      slides={SLIDES}
      slide={SLIDES[current] ?? null}
      index={current}
      readOnly={readOnly}
      flash={null}
      actions={actions()}
      deleted={deleted}
      cursors={hub}
      unconfirmed={unconfirmed}
      onOpenCheck={noop}
      sel={sel}
      agent={agent}
    />
  )
}

describe('Workspace', () => {
  it('титульный слайд: заметки докладчика по заголовку', () => {
    render(<Harness />)
    expect(screen.getAllByText('Итоги года').length).toBeGreaterThan(0)
    expect(screen.getByDisplayValue('Добрый день! Тема моего выступления — «Итоги года».')).toBeDefined()
  })

  it('режим просмотра — подсказка о доступе', () => {
    render(<Harness readOnly />)
    expect(screen.getByText(/доступ только на просмотр/u)).toBeDefined()
  })

  it('слайд, который в PPTX станет списком, — предупреждение', () => {
    render(<Harness current={1} />)
    expect(screen.getByText(/станет обычным списком: заполните больше пунктов/u)).toBeDefined()
  })

  it('показ правки ассистента: подсказка и «Показать сразу»', () => {
    const skip = vi.fn<() => void>()
    render(<Harness frame={FRAME_COVER} skip={skip} />)
    expect(screen.getByText('Правлю слайд 1')).toBeDefined()
    fireEvent.click(screen.getByText('Показать сразу'))
    expect(skip).toHaveBeenCalledOnce()
  })

  it('кадр другого слайда не показывается; ассистент думает', () => {
    render(<Harness frame={FRAME_CHART} thinking />)
    expect(screen.queryByText('Показать сразу')).toBeNull()
    expect(screen.getByText('Думаю над правкой')).toBeDefined()
  })

  it('удалённый слайд можно вернуть', () => {
    render(<Harness deletedN={1} />)
    expect(screen.getByText(/удал/iu)).toBeDefined()
  })

  it('неподтверждённые значения — подсказка под слайдом', () => {
    const entry: CheckEntry = { slide_id: 's1', slide: 1, item_id: null, part: 'title', cell: null, start: 0, end: 5, kind: 'number', text: 'Итоги', ok: false, note: '', quote: '' }
    render(<Harness unconfirmed={new Map([['s1', [entry]]])} />)
    expect(screen.getByText(/На слайде 1 значение не подтверждено/u)).toBeDefined()
  })
})
