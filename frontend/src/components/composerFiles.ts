// Copyright (c) 2026 SLOPUS Team
import { useEffect, useState, type RefObject } from 'react'

export const ACCEPT = '.docx,.pdf,.pptx,.txt,.md'
export const MAX_MB = 30
// Лимит как на сервере (pg_api.routes.MAX_FILES).
export const MAX_FILES = 10

// Почему файл не подходит: формат или размер; null — подходит.
function fileProblem(f: File): string | null {
  const ext = f.name.slice(f.name.lastIndexOf('.')).toLowerCase()
  if (!ACCEPT.split(',').includes(ext)) {
    return `«${f.name}»: такие файлы пока не открываются — прикрепите документ Word, PDF, PowerPoint или текстовый файл`
  }
  if (f.size > MAX_MB * 1024 * 1024) {
    return `«${f.name}» больше ${MAX_MB} МБ`
  }
  return null
}

// Проверка новых файлов: формат, размер, повторы и общий лимит.
export function checkFiles(list: FileList, current: File[]) {
  const ok: File[] = []
  const bad: string[] = []
  for (const f of Array.from(list)) {
    const problem = fileProblem(f)
    if (problem !== null) {
      bad.push(problem)
    }
    // Уже прикреплённый файл (то же имя и размер) повторно не добавляем.
    if (problem === null && !current.some((x) => x.name === f.name && x.size === f.size)) {
      ok.push(f)
    }
  }
  const room = MAX_FILES - current.length
  if (ok.length > room) {
    bad.push(`можно прикрепить не больше ${MAX_FILES} файлов`)
    ok.splice(Math.max(0, room))
  }
  return { ok, error: bad.length > 0 ? bad.join('; ') : null }
}

// Перетаскивание файлов на форму. Файл, брошенный мимо формы, браузер открыл бы вместо страницы —
// и введённый текст пропал бы, поэтому вне формы drop гасим.
export function useFileDrop(form: RefObject<HTMLFormElement | null>, onFiles: (list: FileList) => void) {
  const [drag, setDrag] = useState(false)
  useEffect(() => {
    const el = form.current
    const stop = (e: DragEvent) => {
      e.preventDefault()
    }
    const over = (e: DragEvent) => {
      e.preventDefault()
      setDrag(true)
    }
    const leave = (e: DragEvent) => {
      if (!(e.relatedTarget instanceof Node && el?.contains(e.relatedTarget) === true)) {
        setDrag(false)
      }
    }
    const drop = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setDrag(false)
      if (e.dataTransfer) {
        onFiles(e.dataTransfer.files)
      }
    }
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    el?.addEventListener('dragover', over)
    el?.addEventListener('dragleave', leave)
    el?.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
      el?.removeEventListener('dragover', over)
      el?.removeEventListener('dragleave', leave)
      el?.removeEventListener('drop', drop)
    }
  }, [form, onFiles])
  return drag
}
