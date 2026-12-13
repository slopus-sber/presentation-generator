// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatMessage, Project } from '../api/types'
import { later } from '../test/later'
import { NoDeck } from './GenerationProgress'

const PROJECT: Project = {
  id: 'p1',
  title: 'Проект',
  status: 'error',
  slide_count: 0,
  created_at: '',
  updated_at: '',
  role: 'owner',
  access: 'private',
  deck: null,
  revision: 0,
  check: null,
  messages: [],
  sources: [],
  active_run: null,
}

function message(text: string, error: boolean): ChatMessage {
  return { id: text, role: 'assistant', text, meta: { error }, created_at: '' }
}

const NO_MESSAGES: ChatMessage[] = []
const FAILED = [message('Сначала', true), message('Ответ', false), message('Доклад слишком короткий', true)]

function shown(options: Readonly<{ project?: Project | null; messages?: ChatMessage[]; chatOpen?: boolean; readOnly?: boolean }> = {}) {
  const onOpenChat = vi.fn<() => void>()
  const onRetry = vi.fn<(text: string) => Promise<boolean>>()
  render(
    <NoDeck
      project={options.project === undefined ? PROJECT : options.project}
      messages={options.messages ?? NO_MESSAGES}
      chatOpen={options.chatOpen ?? false}
      readOnly={options.readOnly ?? false}
      onOpenChat={onOpenChat}
      onRetry={onRetry}
    />,
  )
  return { onOpenChat, onRetry }
}

afterEach(() => {
  cleanup()
})

describe('NoDeck', () => {
  it('пока проект грузится — говорит об этом', () => {
    shown({ project: null })
    expect(screen.getByText('Загружаем презентацию…')).toBeTruthy()
  })

  it('показывает последнюю причину ошибки', () => {
    shown({ messages: FAILED })
    expect(screen.getByRole('alert').textContent).toContain('Доклад слишком короткий')
    expect(screen.queryByText('Сначала')).toBeNull()
  })

  it('повтор блокирует кнопку, пока запрос идёт', async () => {
    const reply = later(true)
    const { onRetry } = shown()
    onRetry.mockReturnValue(reply.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Попробовать ещё раз' }))
    expect(onRetry).toHaveBeenCalledWith('Попробуй ещё раз.')
    expect(screen.getByRole('button', { name: 'Запускаем…' })).toHaveProperty('disabled', true)
    await act(async () => {
      reply.release()
      await Promise.resolve()
    })
    expect(screen.getByRole('button', { name: 'Попробовать ещё раз' })).toHaveProperty('disabled', false)
  })

  it('кнопка «Уточнить в чате» открывает чат и пропадает, когда он открыт', () => {
    const { onOpenChat } = shown()
    fireEvent.click(screen.getByRole('button', { name: 'Уточнить в чате' }))
    expect(onOpenChat).toHaveBeenCalledOnce()
    cleanup()
    shown({ chatOpen: true })
    expect(screen.queryByRole('button', { name: 'Уточнить в чате' })).toBeNull()
  })

  it('зрителю повторять нельзя', () => {
    shown({ readOnly: true })
    expect(screen.queryByRole('button')).toBeNull()
  })
})
