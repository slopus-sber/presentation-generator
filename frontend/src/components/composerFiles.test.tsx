// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { checkFiles, MAX_FILES, useFileDrop } from './composerFiles'

const file = (name: string, size = 10) => new File(['x'.repeat(size)], name)

describe('checkFiles', () => {
  it('берёт подходящие файлы', () => {
    expect(checkFiles([file('доклад.docx'), file('слайды.PDF')], [])).toEqual({ ok: [file('доклад.docx'), file('слайды.PDF')], error: null })
  })

  it('объясняет, почему файл не подошёл', () => {
    const { ok, error } = checkFiles([file('фото.jpg'), file('README')], [])
    expect(ok).toEqual([])
    expect(error).toContain('«фото.jpg»: такие файлы пока не открываются')
    expect(error).toContain('«README»')
  })

  it('слишком большой файл', () => {
    const big = new File([new Uint8Array(31 * 1_048_576)], 'большой.pdf')
    expect(checkFiles([big], []).error).toBe('«большой.pdf» больше 30 МБ')
  })

  it('повторы — ни с прикреплёнными, ни внутри одной пачки', () => {
    const attached = [file('a.txt')]
    const { ok } = checkFiles([file('a.txt'), file('b.txt'), file('b.txt'), file('b.txt', 11)], attached)
    expect(ok.map(item => `${item.name}:${String(item.size)}`)).toEqual(['b.txt:10', 'b.txt:11'])
  })

  it('не больше лимита файлов', () => {
    const attached = Array.from({ length: MAX_FILES - 1 }, (_, index) => file(`${String(index)}.txt`))
    const { ok, error } = checkFiles([file('x.txt'), file('y.txt')], attached)
    expect(ok.map(item => item.name)).toEqual(['x.txt'])
    expect(error).toBe('можно прикрепить не больше 10 файлов')
  })
})

function DropForm({ onFiles }: Readonly<{ onFiles: (list: FileList) => void }>) {
  const form = useRef<HTMLFormElement>(null)
  const drag = useFileDrop(form, onFiles)
  return (
    <form ref={form} data-drag={String(drag)}>
      <input />
    </form>
  )
}

afterEach(() => {
  cleanup()
})

describe('useFileDrop', () => {
  it('подсвечивает форму при перетаскивании и отдаёт брошенные файлы', () => {
    const onFiles = vi.fn<(list: FileList) => void>()
    const { container } = render(<DropForm onFiles={onFiles} />)
    const form = container.querySelector('form')
    if (form === null) {
      throw new TypeError('нет формы')
    }
    act(() => {
      fireEvent.dragOver(form)
    })
    expect(form.dataset['drag']).toBe('true')
    // jsdom теряет relatedTarget у DragEvent: шлём событие с ним напрямую.
    act(() => {
      form.dispatchEvent(Object.assign(new Event('dragleave'), { relatedTarget: form.querySelector('input') }))
    })
    expect(form.dataset['drag']).toBe('true')
    act(() => {
      form.dispatchEvent(Object.assign(new Event('dragleave'), { relatedTarget: document.body }))
    })
    expect(form.dataset['drag']).toBe('false')
    const files = { length: 0 }
    fireEvent.drop(form, { dataTransfer: { files } })
    expect(onFiles).toHaveBeenCalledWith(files)
  })

  it('файл, брошенный мимо формы, не открывается вместо страницы', () => {
    render(<DropForm onFiles={vi.fn<(list: FileList) => void>()} />)
    const outside = new Event('drop', { cancelable: true })
    globalThis.dispatchEvent(outside)
    expect(outside.defaultPrevented).toBe(true)
  })
})
