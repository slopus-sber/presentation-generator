// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DraftDeck, RunInfo } from '../api/types'
import { item, slide } from '../test/factories'
import { LiveGeneration } from './LiveGeneration'
import { DEFAULT_STAGES } from './liveReveal'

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
  Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true })
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true, writable: true })
  Object.defineProperty(Range.prototype, 'getClientRects', { value: () => [], configurable: true, writable: true })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { value: () => new DOMRect(), configurable: true, writable: true })
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', NoResize)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const run = (over: Partial<RunInfo> = {}): RunInfo => ({ run_id: 'r', kind: 'generate', status: 'running', stage: 1, message: '', ...over })
const draft: DraftDeck = {
  title: 'Итоги года',
  speaker: '',
  slides: [slide('a', 'bullets', [item('i1', '', 'Первый пункт')], 'Главное'), slide('b', 'bullets', [item('i2', '', 'Второй')], 'Планы')],
  writing: false,
  complete: true,
  total: 2,
}
const noop = () => {
  // в этом тесте конец показа не важен
}

describe('LiveGeneration', () => {
  it('до черновика: заготовки слайдов, этапы и статус', () => {
    render(<LiveGeneration draft={null} run={run({ status: 'queued' })} planned={3} stages={DEFAULT_STAGES} finished={false} onDone={noop} />)
    expect(screen.getByText('Начинаем работу')).toBeDefined()
    expect(screen.getByText('Начинаю')).toBeDefined()
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(DEFAULT_STAGES.length)
    expect(screen.getByText(DEFAULT_STAGES[0] ?? '').className).toBe('')
  })

  it('этап запуска и сообщение модели', () => {
    const { rerender } = render(<LiveGeneration draft={null} run={run({ stage: 1, message: 'Читаем доклад' })} planned={3} stages={DEFAULT_STAGES} finished={false} onDone={noop} />)
    expect(screen.getAllByText('Читаем доклад').length).toBeGreaterThan(0)
    expect(screen.getByText('Читаю материалы')).toBeDefined()
    expect(screen.getByText(DEFAULT_STAGES[0] ?? '').className).toBe('done')
    expect(screen.getByText(DEFAULT_STAGES[1] ?? '').className).toBe('now')
    rerender(<LiveGeneration draft={null} run={run({ stage: 4 })} planned={3} stages={DEFAULT_STAGES} finished={false} onDone={noop} />)
    expect(screen.getByText('Работаем')).toBeDefined()
    expect(screen.getByText('Продумываю слайды')).toBeDefined()
  })

  it('черновик печатается; готовые слайды попадают в ленту и счётчик', () => {
    render(<LiveGeneration draft={draft} run={run({ stage: 3 })} planned={2} stages={DEFAULT_STAGES} finished={false} onDone={noop} />)
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(screen.getByText(/Пишу название|Рисую слайд/u)).toBeDefined()
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(screen.getByText('Слайд 2 готов: «Главное»')).toBeDefined()
    expect(screen.getByText('Слайд 3 готов: «Планы»')).toBeDefined()
    expect(screen.getByText('Слайдов: 2 из 2')).toBeDefined()
  })

})

describe('LiveGeneration: конец генерации', () => {
  it('документ готов: «Дорисовываю», все этапы пройдены и вызывается onDone', () => {
    const onDone = vi.fn<() => void>()
    render(<LiveGeneration draft={draft} run={null} planned={2} stages={DEFAULT_STAGES} finished onDone={onDone} />)
    expect(screen.getByText('Почти готово — дорисовываем слайды')).toBeDefined()
    expect(screen.getByText(DEFAULT_STAGES.at(-1) ?? '').className).toBe('done')
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(onDone).toHaveBeenCalled()
  })

  it('таймер показывает минуты и секунды', () => {
    render(<LiveGeneration draft={null} run={run()} planned={3} stages={DEFAULT_STAGES} finished={false} onDone={noop} />)
    act(() => {
      vi.advanceTimersByTime(65_000)
    })
    expect(screen.getByText('1:05')).toBeDefined()
  })
})
