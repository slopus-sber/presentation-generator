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
  const wide = globalThis.matchMedia('(min-width: 1101px)').matches
  try {
    const saved = localStorage.getItem(CHAT_KEY)
    // Пока пользователь не выбирал — по ширине экрана; на узком чат свёрнут всегда.
    return wide && (saved === null || saved === '1')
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
      localStorage.setItem(CHAT_KEY, String(Number(open)))
    } catch {
      // Хранилище недоступно.
    }
  }, [])
  return [chatOpen, choose] as const
}

// Несохранённые правки: браузер спросит перед закрытием вкладки.
export function useLeaveWarning(unsaved: boolean) {
  useEffect(() => {
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    if (unsaved) {
      globalThis.addEventListener('beforeunload', onLeave)
    }
    return () => {
      globalThis.removeEventListener('beforeunload', onLeave)
    }
  }, [unsaved])
}

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')
const inField = (target: EventTarget | null) => isTyping(target) || (target instanceof HTMLElement && target.closest('dialog') !== null)

// Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y вне полей ввода — отмена и повтор правок документа.
// event.code — чтобы сочетания работали и в русской раскладке.
export function useUndoKeys(undo: () => void, redo: () => void, readOnly: boolean) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (readOnly || inField(event.target) || !(event.ctrlKey || event.metaKey)) {
        return
      }
      switch (event.code) {
        case 'KeyZ': {
          event.preventDefault()
          if (event.shiftKey) {
            redo()
          } else {
            undo()
          }
          break
        }
        case 'KeyY': {
          event.preventDefault()
          redo()
          break
        }
        default: {
          break
        }
      }
    }
    globalThis.addEventListener('keydown', onKey)
    return () => {
      globalThis.removeEventListener('keydown', onKey)
    }
  }, [undo, redo, readOnly])
}

// Сколько подсвечена миниатюра слайда, изменённого ассистентом.
const FLASH_MS = 2000

// После правки ассистента показываем изменённый слайд и подсвечиваем его миниатюру.
// Пока человек печатает или показывает слайды, слайд не переключаем — только подсвечиваем.
export function useAiFlash(aiChange: { slideId: string | null; at: number } | null, slides: Slide[], setCurrent: (index: number) => void) {
  const [flash, setFlash] = useState<string | null>(null)
  const show = useCallback(
    (jump: boolean) => {
      const target = aiChange?.slideId
      const index = slides.findIndex(s => s.id === target)
      if (index === -1 || target === undefined || target === null) {
        return
      }
      if (jump) {
        setCurrent(index)
      }
      setFlash(target)
      globalThis.setTimeout(() => {
        setFlash(null)
      }, FLASH_MS)
    },
    [aiChange, slides, setCurrent],
  )
  const showReference = useRef(show)
  useLayoutEffect(() => {
    showReference.current = show
  })
  const at = aiChange?.at
  useEffect(() => {
    let timer: number | undefined
    if (at !== undefined) {
      // Поле чата не в счёт: человек ждёт правку, которую сам попросил.
      const active = document.activeElement
      const typing = isTyping(active) && !(active instanceof HTMLElement && active.closest('.chat') !== null)
      const presenting = document.querySelector('dialog.slideshow[open]') !== null
      // После отрисовки нового документа.
      timer = globalThis.setTimeout(() => {
        showReference.current(!typing && !presenting)
      }, 0)
    }
    return () => {
      globalThis.clearTimeout(timer)
    }
  }, [at])
  const showAi = useCallback(() => {
    show(true)
  }, [show])
  // Без правки ассистента (например, после перезагрузки) показывать нечего.
  const result: { flash: string | null; showAi?: () => void } = { flash }
  if (aiChange) {
    result.showAi = showAi
  }
  return result
}

// Яндекс Диск: статус подключения и возврат со страницы входа Яндекса
// (?yandex=connected|denied|error, ?then=disk — продолжить сохранение).
export function useYandexDisk(id: string, exportToDisk: () => void, notify: (n: string) => void) {
  const [disk, setDisk] = useState<YandexStatus | null>(null)
  const [parameters] = useSearchParams()
  const navigate = useNavigate()
  const result = parameters.get('yandex')
  const thenDisk = parameters.get('then') === 'disk'
  const handled = useRef<string | undefined>(undefined)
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
      case 'connected': {
        if (thenDisk) {
          exportToDisk()
        }
        break
      }
      case 'denied': {
        notify('Доступ к Яндекс Диску не выдан — файл не сохранён.')
        break
      }
      case 'error': {
        notify('Не получилось подключить Яндекс Диск. Попробуйте ещё раз.')
        break
      }
      default: {
        break
      }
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

/** Запуск генерации, если идёт именно он, а не правка или экспорт. */
function generateRun(run: EditorState['run']): EditorState['run'] {
  if (run?.kind !== 'generate') {
    return null
  }
  return run
}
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
  const asked = messages.find(m => m.role === 'user')?.meta.slides ?? 0
  return Math.max(1, (asked || DEFAULT_PLANNED) - SERVICE_SLIDES)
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
    globalThis.setTimeout(() => {
      setEntered(false)
    }, ENTER_MS)
  }, [setDraft])
  return { show: generating || (live && deck !== null), run: genRun, planned: plannedSlides(messages), stages: genRun?.stages ?? DEFAULT_STAGES, finished: deck !== null, draft, finish, entered }
}

export { useDeleteUndo } from './delete-undo'
export { useCheck } from './useCheck'
export { useTargetedSend } from './useTargets'
export { useAgentView } from './useEditReveal'
