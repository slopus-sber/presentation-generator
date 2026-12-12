// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ChatMessage, RunInfo } from '../api/types'
import { slide } from '../test/factories'
import { ChatPanel } from './ChatPanel'
import { useTargets } from './useTargets'

afterEach(() => {
  cleanup()
})

// В jsdom нет прокрутки элементов: список чата прокручивается вниз при новом сообщении.
const scrollTo = vi.fn<(options?: ScrollToOptions) => void>()
beforeAll(() => {
  Object.defineProperty(Element.prototype, 'scrollTo', { value: scrollTo, configurable: true, writable: true })
})

const msg = (id: string, role: ChatMessage['role'], text: string, meta: ChatMessage['meta'] = {}): ChatMessage => ({
  id,
  role,
  text,
  meta,
  created_at: '2026-12-01T10:15:00Z',
})

const run = (over: Partial<RunInfo> = {}): RunInfo => ({ run_id: 'r', kind: 'edit', status: 'running', stage: 0, message: '', ...over })

const NO_MESSAGES: ChatMessage[] = []
const SLIDES = [slide('s1')]
const accept = () => Promise.resolve(true)
const showChat = () => {
  // чат в тестах уже открыт
}

interface HarnessProps {
  messages?: ChatMessage[]
  run?: RunInfo | null
  hasDeck?: boolean
  readOnly?: boolean
  canUndoAi?: boolean
  onSend?: (text: string) => Promise<boolean>
  onUndoAi?: () => void
  onShowAi?: () => void
}

function Harness({ messages = NO_MESSAGES, run: current = null, hasDeck = true, readOnly = false, canUndoAi = false, onSend = accept, onUndoAi = showChat, onShowAi }: Readonly<HarnessProps>) {
  const sel = useTargets(SLIDES, showChat)
  return (
    <ChatPanel
      messages={messages}
      run={current}
      hasDeck={hasDeck}
      canUndoAi={canUndoAi}
      onUndoAi={onUndoAi}
      onShowAi={onShowAi}
      readOnly={readOnly}
      onSend={onSend}
      onClose={showChat}
      slides={SLIDES}
      sel={sel}
    />
  )
}

const input = () => screen.getByLabelText<HTMLTextAreaElement>('Сообщение ассистенту')

async function type(text: string) {
  await act(async () => {
    fireEvent.change(input(), { target: { value: text } })
    await Promise.resolve()
  })
}

const HISTORY = [
  msg('1', 'user', 'Сделай презентацию', { files: ['доклад.docx', 'доклад.docx'], targets: ['Слайд 2 · заголовок'] }),
  msg('2', 'assistant', 'Не получилось', { error: true }),
]
const AI_EDIT = [msg('1', 'assistant', 'Готово', { revision: 2 })]
const TWO_USER = [msg('1', 'user', 'a'), msg('2', 'user', 'b')]

describe('ChatPanel: история', () => {
  it('показывает сообщения, вложения без повторов, выделенное и ошибку', () => {
    const { container } = render(<Harness messages={HISTORY} />)
    expect(screen.getByText('Сделай презентацию')).toBeDefined()
    expect(screen.getAllByText('доклад.docx')).toHaveLength(1)
    expect(screen.getByText('Слайд 2 · заголовок')).toBeDefined()
    expect(container.querySelector('.bubble.assistant.err')).not.toBeNull()
    expect(container.querySelector('.bubble.user')?.className).toBe('bubble user')
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
  })

  it('у последней правки ассистента — «Показать слайд» и «Отменить правку»', () => {
    const onUndoAi = vi.fn<() => void>()
    const onShowAi = vi.fn<() => void>()
    render(<Harness messages={AI_EDIT} canUndoAi onUndoAi={onUndoAi} onShowAi={onShowAi} />)
    fireEvent.click(screen.getByText('Отменить правку'))
    fireEvent.click(screen.getByText('Показать слайд'))
    expect(onUndoAi).toHaveBeenCalledOnce()
    expect(onShowAi).toHaveBeenCalledOnce()
  })

  it('в режиме просмотра кнопок правки и поля ввода нет', () => {
    render(<Harness readOnly canUndoAi messages={AI_EDIT} />)
    expect(screen.queryByText('Отменить правку')).toBeNull()
    expect(screen.queryByLabelText('Сообщение ассистенту')).toBeNull()
    expect(screen.getByText(/могут владелец и те, у кого доступ на редактирование/u)).toBeDefined()
  })

  it('пока ассистент работает — индикатор и подсказка', () => {
    const { rerender } = render(<Harness run={run()} />)
    expect(screen.getByText('Выполняю просьбу…')).toBeDefined()
    expect(screen.getByText('Ассистент работает')).toBeDefined()
    expect(screen.getByText('Ассистент работает — можно продолжать править вручную')).toBeDefined()
    rerender(<Harness run={run({ kind: 'generate' })} hasDeck={false} />)
    expect(screen.getByText('Начинаю работу…')).toBeDefined()
    expect(screen.getByText('Ассистент готовит презентацию')).toBeDefined()
    rerender(<Harness run={run({ message: 'Собираю слайды' })} />)
    expect(screen.getAllByText('Собираю слайды')).toHaveLength(2)
  })
})

describe('ChatPanel: отправка', () => {
  it('Enter отправляет и очищает поле, Shift+Enter — нет', async () => {
    const onSend = vi.fn<(text: string) => Promise<boolean>>(accept)
    render(<Harness onSend={onSend} />)
    await type('Сократи слайд')
    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' })
      await Promise.resolve()
    })
    expect(onSend).toHaveBeenCalledWith('Сократи слайд')
    expect(input().value).toBe('')
  })

  it('отказ сервера оставляет текст в поле; пустое не отправляется', async () => {
    const onSend = vi.fn<(text: string) => Promise<boolean>>(() => Promise.resolve(false))
    render(<Harness onSend={onSend} />)
    await act(async () => {
      fireEvent.submit(input().closest('form') ?? input())
      await Promise.resolve()
    })
    expect(onSend).not.toHaveBeenCalled()
    await type('Добавь вывод')
    await act(async () => {
      fireEvent.submit(input().closest('form') ?? input())
      await Promise.resolve()
    })
    expect(onSend).toHaveBeenCalledOnce()
    expect(input().value).toBe('Добавь вывод')
  })

})

describe('ChatPanel: примеры и подсказки', () => {
  it('пример просьбы отправляется сразу и не стирает набранный текст', async () => {
    const onSend = vi.fn<(text: string) => Promise<boolean>>(accept)
    render(<Harness onSend={onSend} />)
    await type('Мой текст')
    await act(async () => {
      fireEvent.click(screen.getByText('Сократи текст на слайдах'))
      await Promise.resolve()
    })
    expect(onSend).toHaveBeenCalledWith('Сократи текст на слайдах')
    expect(input().value).toBe('Мой текст')
  })

  it('после первых правок примеры прячутся за кнопку', () => {
    render(<Harness messages={TWO_USER} />)
    expect(screen.queryByText('Сократи текст на слайдах')).toBeNull()
    fireEvent.click(screen.getByText('Примеры просьб'))
    expect(screen.getByText('Сократи текст на слайдах')).toBeDefined()
    fireEvent.click(screen.getByText('Скрыть примеры'))
    expect(screen.queryByText('Сократи текст на слайдах')).toBeNull()
  })

  it('пока идёт запуск, отправка заблокирована', async () => {
    const onSend = vi.fn<(text: string) => Promise<boolean>>(accept)
    render(<Harness onSend={onSend} run={run()} />)
    await type('Ещё правка')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('подсказка в поле зависит от наличия презентации', () => {
    const { rerender } = render(<Harness />)
    expect(input().placeholder).toContain('Что изменить?')
    rerender(<Harness hasDeck={false} />)
    expect(input().placeholder).toBe('Опишите, что поправить в задании')
  })
})
