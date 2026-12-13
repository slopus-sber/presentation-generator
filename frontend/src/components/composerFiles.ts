// Copyright (c) 2026 SLOPUS Team
import { useEffect, useState, type RefObject } from 'react'

export const ACCEPT = '.docx,.pdf,.pptx,.txt,.md'
export const MAX_MB = 30
// Лимит как на сервере (pg_api.routes.MAX_FILES).
export const MAX_FILES = 10
const BYTES_IN_MB = 1_048_576

// Почему файл не подходит: формат или размер; null — подходит.
function fileProblem(file: File): string | null {
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
  if (!ACCEPT.split(',').includes(extension)) {
    return `«${file.name}»: такие файлы пока не открываются — прикрепите документ Word, PDF, PowerPoint или текстовый файл`
  }
  if (file.size > MAX_MB * BYTES_IN_MB) {
    return `«${file.name}» больше ${String(MAX_MB)} МБ`
  }
  return null
}

// Тот же файл: имя и размер совпадают.
const sameFile = (one: File, other: File) => one.name === other.name && one.size === other.size

// Проверка новых файлов: формат, размер, повторы и общий лимит.
export function checkFiles(list: Iterable<File>, current: File[]) {
  const ok: File[] = []
  const bad: string[] = []
  for (const file of list) {
    const problem = fileProblem(file)
    if (problem !== null) {
      bad.push(problem)
    }
    // Уже прикреплённый или уже взятый из этой же пачки файл повторно не добавляем.
    if (problem === null && ![...current, ...ok].some(taken => sameFile(taken, file))) {
      ok.push(file)
    }
  }
  const room = MAX_FILES - current.length
  if (ok.length > room) {
    bad.push(`можно прикрепить не больше ${String(MAX_FILES)} файлов`)
    ok.splice(Math.max(0, room))
  }
  if (bad.length === 0) {
    return { ok, error: null }
  }
  return { ok, error: bad.join('; ') }
}

// Перетаскивание файлов на форму. Файл, брошенный мимо формы, браузер открыл бы вместо страницы —
// и введённый текст пропал бы, поэтому вне формы drop гасим.
export function useFileDrop(form: RefObject<HTMLFormElement | null>, onFiles: (list: FileList) => void) {
  const [drag, setDrag] = useState(false)
  useEffect(() => {
    const element = form.current
    const stop = (event: DragEvent) => {
      event.preventDefault()
    }
    const over = (event: DragEvent) => {
      event.preventDefault()
      setDrag(true)
    }
    const leave = (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && element?.contains(event.relatedTarget) === true)) {
        setDrag(false)
      }
    }
    const drop = (event: DragEvent) => {
      event.preventDefault()
      event.stopPropagation()
      setDrag(false)
      if (event.dataTransfer) {
        onFiles(event.dataTransfer.files)
      }
    }
    globalThis.addEventListener('dragover', stop)
    globalThis.addEventListener('drop', stop)
    element?.addEventListener('dragover', over)
    element?.addEventListener('dragleave', leave)
    element?.addEventListener('drop', drop)
    return () => {
      globalThis.removeEventListener('dragover', stop)
      globalThis.removeEventListener('drop', stop)
      element?.removeEventListener('dragover', over)
      element?.removeEventListener('dragleave', leave)
      element?.removeEventListener('drop', drop)
    }
  }, [form, onFiles])
  return drag
}
