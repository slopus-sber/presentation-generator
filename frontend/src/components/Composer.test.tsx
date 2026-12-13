// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AttachedFiles } from './AttachedFiles'
import { Composer, type ComposerValue } from './Composer'

const FILES = [new File(['x'.repeat(2048)], 'a1'), new File(['x'.repeat(23)], 'a12'), new File([new Uint8Array(3 * 1_048_576)], 'big.pdf')]
const EMPTY: ComposerValue = { prompt: '', files: [], slides: 0, speaker: '' }

function Form({ start, onSubmit, busy = false, error = null }: Readonly<{ start: ComposerValue; onSubmit: () => void; busy?: boolean; error?: string | null }>) {
  const [value, setValue] = useState(start)
  return <Composer value={value} onChange={setValue} onSubmit={onSubmit} busy={busy} error={error} />
}

function form(start: ComposerValue = EMPTY, options: Readonly<{ busy?: boolean; error?: string | null }> = {}) {
  const onSubmit = vi.fn<() => void>()
  render(<Form start={start} onSubmit={onSubmit} {...options} />)
  return onSubmit
}

const text = () => screen.getByLabelText<HTMLTextAreaElement>('О чём презентация?')
const send = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Создать презентацию' }))
}
const alertText = () => screen.queryByRole('alert')?.textContent

afterEach(() => {
  cleanup()
})

describe('Composer: отправка', () => {
  it('пустой запрос не уходит и объясняет, что сделать; ввод убирает подсказку', () => {
    const onSubmit = form()
    send()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(alertText()).toBe('Напишите тему, вставьте текст доклада или прикрепите файл')
    fireEvent.change(text(), { target: { value: 'Итоги года' } })
    expect(alertText()).toBeUndefined()
    send()
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('Ctrl+Enter отправляет', () => {
    const onSubmit = form({ ...EMPTY, prompt: 'Тема' })
    fireEvent.keyDown(text(), { key: 'Enter', ctrlKey: true })
    expect(onSubmit).toHaveBeenCalledOnce()
    fireEvent.keyDown(text(), { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('число слайдов вне пределов — подсказка вместо отправки', () => {
    const onSubmit = form({ ...EMPTY, prompt: 'Тема', slides: 3 })
    send()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(alertText()).toBe('Слайдов можно от 5 до 20. Или выберите «Автоматически».')
  })

  it('слишком длинный текст не уходит', () => {
    const onSubmit = form({ ...EMPTY, prompt: 'а'.repeat(200_001) })
    send()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(alertText()).toContain('Текст слишком длинный')
  })

  it('пока идёт создание, кнопка говорит об этом; ошибка сервера видна', () => {
    form({ ...EMPTY, prompt: 'Тема' }, { busy: true, error: 'Сервис временно недоступен' })
    expect(screen.getByRole('button', { name: 'Создаём…' })).toHaveProperty('disabled', true)
    expect(alertText()).toBe('Сервис временно недоступен')
  })
})

describe('Composer: файлы и докладчик', () => {
  it('прикреплённый файл можно отправить без текста и убрать', async () => {
    const onSubmit = form()
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')
    if (input === null) {
      throw new TypeError('нет поля файла')
    }
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['доклад'], 'доклад.docx'), new File(['x'], 'фото.jpg')] } })
      await Promise.resolve()
    })
    expect(screen.getByText('доклад.docx')).toBeTruthy()
    expect(alertText()).toContain('«фото.jpg»')
    send()
    expect(onSubmit).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Убрать файл доклад.docx' }))
    expect(screen.queryByText('доклад.docx')).toBeNull()
  })

  it('поле докладчика открывается по ссылке', () => {
    form()
    fireEvent.click(screen.getByRole('button', { name: '+ Указать докладчика' }))
    fireEvent.change(screen.getByLabelText('Кто выступает'), { target: { value: 'А. С. Петрова' } })
    expect(screen.getByLabelText<HTMLInputElement>('Кто выступает').value).toBe('А. С. Петрова')
    expect(screen.queryByRole('button', { name: '+ Указать докладчика' })).toBeNull()
  })
})

describe('AttachedFiles', () => {
  it('размер в КБ и МБ; файлы с похожими именами и размерами не путаются', () => {
    const onRemove = vi.fn<(index: number) => void>()
    render(<AttachedFiles files={FILES} busy={false} onRemove={onRemove} />)
    expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual(['a12 КБ×', 'a121 КБ×', 'big.pdf3.0 МБ×'])
    fireEvent.click(screen.getByRole('button', { name: 'Убрать файл a12' }))
    expect(onRemove).toHaveBeenCalledWith(1)
  })
})
