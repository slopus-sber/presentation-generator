// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useState } from 'react'

// Удаление слайда с кнопкой «Вернуть» (реэкспорт — из pageHooks.ts).

const SHOW_MS = 8000
const DELETE_LABEL = 'удаление слайда'

interface Deleted { n: number; at: number }

/**
 * Удаление слайда — без вопроса «Вы уверены?», но с кнопкой «Вернуть» на несколько секунд.
 * Подсказка исчезает сама, после любой следующей правки или когда удаление уже отменено.
 */
export function useDeleteUndo(lastLabel: string | undefined, undo: () => void, setCurrent: (index: number) => void) {
  const [deleted, setDeleted] = useState<Deleted | undefined>()
  const remember = useCallback((index: number) => {
    setDeleted({ n: index + 1, at: Date.now() })
  }, [])
  const at = deleted?.at
  useEffect(() => {
    let timer: number | undefined
    if (at !== undefined) {
      timer = globalThis.setTimeout(() => {
        setDeleted(undefined)
      }, SHOW_MS)
    }
    return () => {
      globalThis.clearTimeout(timer)
    }
  }, [at])
  const restore = useCallback(() => {
    if (deleted === undefined) {
      return
    }
    undo()
    setCurrent(deleted.n - 1)
    setDeleted(undefined)
  }, [deleted, undo, setCurrent])
  const hide = useCallback(() => {
    setDeleted(undefined)
  }, [])
  // Номер удалённого слайда для подсказки «Вернуть»; null — подсказки нет.
  let deletedN: number | null = null
  if (deleted !== undefined && lastLabel === DELETE_LABEL) {
    deletedN = deleted.n
  }
  return { deletedN, remember, restore, hide }
}
