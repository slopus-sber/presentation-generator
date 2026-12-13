// Copyright (c) 2026 SLOPUS Team
import { useCallback, useMemo, useState } from 'react'
import type { Slide } from '../api/types'
import { classes } from '../components/slide-classes'
import { useDeleteUndo, useLeaveWarning, useUndoKeys } from './pageHooks'
import type { useEditor } from './useEditor'
import { useSlideActions } from './useSlideActions'

type Editor = ReturnType<typeof useEditor>

interface OpenSlide {
  index: number
  // id показанного слайда: по нему открытый слайд находится после чужих вставок и удалений.
  id: string | undefined
  slides: Slide[]
  // Слайд выбран явно (щелчок, вставка, удаление): номер важнее id.
  chosen: boolean
}

const clampIndex = (index: number, count: number) => Math.min(index, Math.max(0, count - 1))

// Где открытый слайд в новом списке. Пропал (удалили, отменили вставку) — открываем предыдущий.
function followIndex(open: Readonly<OpenSlide>, slides: Slide[]): number {
  if (open.chosen || open.id === undefined) {
    return open.index
  }
  const at = slides.findIndex(slide => slide.id === open.id)
  if (at === -1) {
    return Math.max(0, open.index - 1)
  }
  return at
}

function followOpen(open: Readonly<OpenSlide>, slides: Slide[]): OpenSlide {
  const index = clampIndex(followIndex(open, slides), slides.length)
  return { index, id: slides[index]?.id, slides, chosen: false }
}

// Открытый слайд держится за свой id: правка соавтора или ассистента выше по списку его не сдвигает.
export function useOpenSlide(slides: Slide[]) {
  const [open, setOpen] = useState<OpenSlide>({ index: 0, id: undefined, slides, chosen: false })
  let shown = open
  if (open.chosen || open.slides !== slides) {
    shown = followOpen(open, slides)
    setOpen(shown)
  }
  const select = useCallback((index: number) => {
    setOpen(previous => ({ ...previous, index, chosen: true }))
  }, [])
  return { index: clampIndex(shown.index, slides.length), select }
}

// Документ, текущий слайд и действия над ним.
export function useWorkspace(editor: Editor) {
  const { state, commit, undo, redo } = editor
  const slides = useMemo(() => state.deck?.slides ?? [], [state.deck])
  const { index, select: setCurrent } = useOpenSlide(slides)
  const slide = slides[index] ?? null
  const raw = useSlideActions({ slide, slides, index, commit, setCurrent })
  const deleted = useDeleteUndo(state.undo.at(-1)?.label, undo, setCurrent)
  const { remember } = deleted
  const actions = useMemo(
    () => ({
      ...raw,
      onDelete: () => {
        remember(index)
        raw.onDelete()
      },
    }),
    [raw, remember, index],
  )
  const readOnly = state.project?.role === 'viewer' || state.revoked
  useUndoKeys(undo, redo, readOnly)
  useLeaveWarning(state.pending.length > 0 && !state.revoked)
  return { slides, slide, index, setCurrent, actions, readOnly, deleted }
}

// Последняя правка — от ассистента: её можно отменить из чата.
export function canUndoAi(state: Editor['state']): boolean {
  return state.undo.at(-1)?.label === 'правка ассистента'
}

// Что показывать: документ, живую генерацию или заглушку; строка «Ассистент вносит правки»; классы страницы.
export function editorView(state: Editor['state'], gen: { show: boolean; entered: boolean }, readOnly: boolean, side: { chat: boolean; check: boolean }) {
  const showDeck = state.deck !== null && !gen.show
  // Справа открыт чат или отчёт проверки (он — только рядом со слайдами).
  const sideOpen = side.chat || (side.check && showDeck)
  return {
    showDeck,
    toolbar: showDeck && !readOnly,
    idle: !showDeck && !gen.show,
    aiStrip: state.run !== null && showDeck,
    pageClass: classes('page editor', sideOpen && 'with-chat', gen.entered && 'editor-enter'),
    bodyClass: classes('ebody', !showDeck && 'no-deck'),
  }
}
