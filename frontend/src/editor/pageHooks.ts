import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api } from '../api/http'
import type { Slide, YandexStatus } from '../api/types'

const CHAT_KEY = 'pg.chat.open'

function readChatOpen() {
  // На узком экране чат открывается поверх слайда, поэтому там он по умолчанию свёрнут.
  const wide = window.matchMedia('(min-width: 1101px)').matches
  try {
    const saved = localStorage.getItem(CHAT_KEY)
    return saved === null ? wide : saved === '1' && wide
  } catch {
    return wide
  }
}

// Чат открыт или скрыт — запоминаем между визитами только выбор пользователя,
// а не значение по умолчанию для узкого экрана.
export function useChatOpen() {
  const [chatOpen, setChatOpen] = useState(readChatOpen)
  const choose = useCallback((open: boolean) => {
    setChatOpen(open)
    try {
      localStorage.setItem(CHAT_KEY, open ? '1' : '0')
    } catch {
      // Хранилище недоступно.
    }
  }, [])
  return [chatOpen, choose] as const
}

// Подсказка внизу экрана исчезает сама через 6 секунд.
export function useToast() {
  const [toast, setToast] = useState<string | null>(null)
  useEffect(() => {
    const t = toast === null ? undefined : window.setTimeout(() => {
      setToast(null)
    }, 6000)
    return () => {
      window.clearTimeout(t)
    }
  }, [toast])
  return [toast, setToast] as const
}

// Несохранённые правки: браузер спросит перед закрытием вкладки.
export function useLeaveWarning(unsaved: boolean) {
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault()
    }
    if (unsaved) {
      window.addEventListener('beforeunload', onLeave)
    }
    return () => {
      window.removeEventListener('beforeunload', onLeave)
    }
  }, [unsaved])
}

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')
const inField = (t: EventTarget | null) => isTyping(t) || (t instanceof HTMLElement && t.closest('dialog') !== null)

// Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y вне полей ввода — отмена и повтор правок документа.
// e.code — чтобы сочетания работали и в русской раскладке.
export function useUndoKeys(undo: () => void, redo: () => void, readOnly: boolean) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (readOnly || inField(e.target) || !(e.ctrlKey || e.metaKey)) {
        return
      }
      if (e.code === 'KeyZ') {
        e.preventDefault()
        if (e.shiftKey) {
          redo()
        } else {
          undo()
        }
      } else if (e.code === 'KeyY') {
        e.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [undo, redo, readOnly])
}

// После правки ассистента показываем изменённый слайд и подсвечиваем его миниатюру.
// Пока человек печатает или показывает слайды, слайд не переключаем — только подсвечиваем.
export function useAiFlash(aiChange: { slideId: string | null; at: number } | null, slides: Slide[], setCurrent: (i: number) => void) {
  const [flash, setFlash] = useState<string | null>(null)
  const show = useCallback(
    (jump: boolean) => {
      const target = aiChange?.slideId ?? null
      const i = target === null ? -1 : slides.findIndex((s) => s.id === target)
      if (i < 0 || target === null) {
        return
      }
      if (jump) {
        setCurrent(i)
      }
      setFlash(target)
      window.setTimeout(() => {
        setFlash(null)
      }, 2000)
    },
    [aiChange, slides, setCurrent],
  )
  const showRef = useRef(show)
  useLayoutEffect(() => {
    showRef.current = show
  })
  const at = aiChange?.at
  useEffect(() => {
    let t: number | undefined
    if (at !== undefined) {
      // Поле чата не в счёт: человек ждёт правку, которую сам попросил.
      const active = document.activeElement
      const typing = isTyping(active) && !(active instanceof HTMLElement && active.closest('.chat') !== null)
      const presenting = document.querySelector('dialog.slideshow[open]') !== null
      // После отрисовки нового документа.
      t = window.setTimeout(() => {
        showRef.current(!typing && !presenting)
      }, 0)
    }
    return () => {
      window.clearTimeout(t)
    }
  }, [at])
  const showAi = useCallback(() => {
    show(true)
  }, [show])
  return { flash, showAi: aiChange ? showAi : undefined }
}

// Яндекс Диск: статус подключения и возврат со страницы входа Яндекса
// (?yandex=connected|denied|error, ?then=disk — продолжить сохранение).
export function useYandexDisk(id: string, exportToDisk: () => void, notify: (n: string) => void) {
  const [disk, setDisk] = useState<YandexStatus | null>(null)
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const result = params.get('yandex')
  const thenDisk = params.get('then') === 'disk'
  const handled = useRef<string | null>(null)
  useEffect(() => {
    void (async () => {
      setDisk(await api.yandexStatus().catch(() => null))
    })()
    if (result === null || result === '' || handled.current === result) {
      return
    }
    handled.current = result
    void navigate(`/p/${id}`, { replace: true })
    if (result === 'connected' && thenDisk) {
      exportToDisk()
    } else if (result === 'denied') {
      notify('Доступ к Яндекс Диску не выдан — файл не сохранён.')
    } else if (result === 'error') {
      notify('Не получилось подключить Яндекс Диск. Попробуйте ещё раз.')
    }
  }, [id, result, thenDisk, navigate, exportToDisk, notify])
  const disconnect = useCallback(() => {
    void (async () => {
      await api.yandexDisconnect().catch(() => null)
      setDisk(await api.yandexStatus().catch(() => null))
    })()
  }, [])
  return { disk, disconnect }
}
