// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api } from '../api/http'
import type { DraftDeck, Slide, YandexStatus } from '../api/types'
import type { EditorState } from './editorState'
import { DEFAULT_STAGES } from './liveReveal'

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
      switch (e.code) {
        case 'KeyZ':
          e.preventDefault()
          if (e.shiftKey) {
            redo()
          } else {
            undo()
          }
          break
        case 'KeyY':
          e.preventDefault()
          redo()
          break
        default:
          break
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
    switch (result) {
      case 'connected':
        if (thenDisk) {
          exportToDisk()
        }
        break
      case 'denied':
        notify('Доступ к Яндекс Диску не выдан — файл не сохранён.')
        break
      case 'error':
        notify('Не получилось подключить Яндекс Диск. Попробуйте ещё раз.')
        break
      default:
        break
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

// Сколько слайдов просили при создании: заготовки миниатюр до первого черновика.
// Как ориентир генератора для «Авто» по теме (composer.AUTO_TOPIC) плюс титульный и финальный.
const DEFAULT_PLANNED = 10
const SERVICE_SLIDES = 2
const ENTER_MS = 600

const generateRun = (run: EditorState['run']) => (run?.kind === 'generate' ? run : null)
type GenerateRun = ReturnType<typeof generateRun>

// Черновик текущего запуска генерации.
function useRunDraft(genRun: GenerateRun) {
  const [draft, setDraft] = useState<DraftDeck | null>(null)
  const [runId, setRunId] = useState('')
  // Новый запуск (повтор после ошибки) начинает с чистого листа: слайды прошлой попытки не показываем.
  const restarted = genRun !== null && genRun.run_id !== '' && genRun.run_id !== runId
  if (restarted) {
    setRunId(genRun.run_id)
    setDraft(genRun.draft ?? null)
  }
  // Событие run без черновика (этап после него) не стирает уже показанные слайды.
  const next = genRun?.draft
  if (!restarted && next && next !== draft) {
    setDraft(next)
  }
  return [draft, setDraft] as const
}

const isGenerating = ({ deck, project }: EditorState, genRun: GenerateRun) =>
  deck === null && project !== null && (genRun !== null || project.status === 'generating')

// 0 — «Авто»: сколько выйдет, решает нейросеть, до черновика рисуем обычное число заготовок.
function plannedSlides(messages: EditorState['messages']) {
  const asked = messages.find((m) => m.role === 'user')?.meta.slides ?? 0
  return Math.max(1, (asked === 0 ? DEFAULT_PLANNED : asked) - SERVICE_SLIDES)
}

// Живая отрисовка генерации. Показывается, пока документа нет, и ещё немного после его прихода —
// пока не допечатается черновик; затем открывается редактор.
export function useLiveGeneration(state: EditorState) {
  const { deck, messages } = state
  const genRun = generateRun(state.run)
  const [draft, setDraft] = useRunDraft(genRun)
  const [live, setLive] = useState(false)
  const [entered, setEntered] = useState(false)
  const generating = isGenerating(state, genRun)
  if (generating && !live) {
    setLive(true)
  }
  // Генерация не удалась: документа нет и не будет.
  if (!generating && live && deck === null) {
    setLive(false)
    setDraft(null)
  }
  const finish = useCallback(() => {
    setLive(false)
    setDraft(null)
    setEntered(true)
    // Плавное появление редактора — один раз, а не при каждой перерисовке холста.
    window.setTimeout(() => {
      setEntered(false)
    }, ENTER_MS)
  }, [setDraft])
  return { show: generating || (live && deck !== null), draft, run: genRun, planned: plannedSlides(messages), stages: genRun?.stages ?? DEFAULT_STAGES, finished: deck !== null, finish, entered }
}

const SHOW_MS = 8000
const DELETE_LABEL = 'удаление слайда'

type Deleted = { n: number; at: number }

/**
 * Удаление слайда — без вопроса «Вы уверены?», но с кнопкой «Вернуть» на несколько секунд.
 * Подсказка исчезает сама, после любой следующей правки или когда удаление уже отменено.
 */
export function useDeleteUndo(lastLabel: string | undefined, undo: () => void, setCurrent: (i: number) => void) {
  const [deleted, setDeleted] = useState<Deleted | null>(null)
  const remember = useCallback((index: number) => {
    setDeleted({ n: index + 1, at: Date.now() })
  }, [])
  const at = deleted?.at
  useEffect(() => {
    let t: number | undefined
    if (at !== undefined) {
      t = window.setTimeout(() => {
        setDeleted(null)
      }, SHOW_MS)
    }
    return () => {
      window.clearTimeout(t)
    }
  }, [at])
  const restore = useCallback(() => {
    if (deleted === null) {
      return
    }
    undo()
    setCurrent(deleted.n - 1)
    setDeleted(null)
  }, [deleted, undo, setCurrent])
  const hide = useCallback(() => {
    setDeleted(null)
  }, [])
  const visible = deleted !== null && lastLabel === DELETE_LABEL
  return { deletedN: visible ? deleted.n : null, remember, restore, hide }
}

export { useCheck } from './useCheck'
export { useTargetedSend } from './useTargets'
export { useAgentView } from './useEditReveal'
