// Copyright (c) 2026 SLOPUS Team
import type { CheckEntry, Slide } from '../api/types'
import { exportFallback, plain } from '../lib/ops'
import type { EditorState } from './editorState'
import { NotesField } from './NotesField'
import { CheckHint, PickHint, Stage, type CursorHub, type Targets } from './Stage'
import { Thumbs } from './Thumbs'
import { Toolbar } from './Toolbar'
import type { useDeleteUndo } from './pageHooks'
import { UndoToast } from './UndoToast'
import type { useSlideActions } from './useSlideActions'

type Actions = ReturnType<typeof useSlideActions>

type ToolbarProps = { state: EditorState; slide: Slide | null; index: number; count: number; actions: Actions; undo: () => void; redo: () => void; sel: Targets }

export function EditorToolbar({ state, slide, index, count, actions, undo, redo, sel }: ToolbarProps) {
  return (
    <Toolbar
      slide={slide}
      index={index}
      count={count}
      canUndo={state.undo.length > 0}
      canRedo={state.redo.length > 0}
      undoLabel={state.undo.at(-1)?.label}
      disabled={false}
      onUndo={undo}
      onRedo={redo}
      onAdd={actions.onAdd}
      onDuplicate={actions.onDuplicate}
      onDelete={actions.onDelete}
      onMove={actions.onMove}
      onTransition={actions.onTransition}
      picking={sel.picking}
      onTogglePicking={sel.togglePicking}
    />
  )
}

type Props = {
  slides: Slide[]
  slide: Slide | null
  index: number
  readOnly: boolean
  flash: string | null
  actions: Actions
  deleted: ReturnType<typeof useDeleteUndo>
  cursors: CursorHub
  onSelect: (i: number) => void
  // Неподтверждённые докладом значения по слайдам.
  unconfirmed: Map<string, CheckEntry[]>
  onOpenCheck: (e: CheckEntry | null) => void
  sel: Targets
}

const NONE: CheckEntry[] = []

// Как Slide.speaker_notes в pg_core. До ручной правки текст следует за заголовком.
function speakerNotes(slide: Slide) {
  if (slide.notes.trim() !== '') { return slide.notes }
  const title = plain(slide.title).trim().replaceAll(/\s+/gu, ' ')
  if (slide.kind === 'title') {
    return title === '' ? 'Добрый день! Начнём наше выступление.' : `Добрый день! Тема моего выступления — «${title}».`
  }
  if (slide.kind === 'closing' || /^спасибо за внимание[.!]*$/iu.test(title)) {
    return 'Спасибо за внимание! С удовольствием отвечу на ваши вопросы.'
  }
  return ''
}

// Миниатюры, текущий слайд с правкой на месте и заметки докладчика.
export function Workspace({ slides, slide, index, readOnly, flash, actions, deleted, cursors, onSelect, unconfirmed, onOpenCheck, sel }: Props) {
  const here = slide ? (unconfirmed.get(slide.id) ?? NONE) : NONE
  // Почему слайд в PPTX выйдет обычным списком.
  const fallback = slide ? exportFallback(slide) : null
  return (
    <>
      <Thumbs slides={slides} current={index} cursors={cursors} onSelect={onSelect} flash={flash} onMove={readOnly ? undefined : actions.onThumbMove} unconfirmed={unconfirmed} />
      <main className="canvas">
        {slide && <Stage count={slides.length} onSelect={onSelect} cursors={cursors} slide={slide} n={index + 1} edit={readOnly ? undefined : actions.edit} unconfirmed={here} onOpenCheck={onOpenCheck} sel={readOnly ? undefined : sel} />}
        {sel.picking && !readOnly && <PickHint onDone={sel.stopPicking} />}
        <CheckHint entries={here} onOpen={onOpenCheck} />
        {fallback !== null && <p className="edit-hint warn">{fallback}</p>}
        {readOnly && <p className="edit-hint">У вас доступ только на просмотр. Скачать презентацию можно кнопкой «Скачать» сверху.</p>}
        {slide && <NotesField key={slide.id} notes={speakerNotes(slide)} readOnly={readOnly} onCommit={actions.onNotes} />}
      </main>
      {deleted.deletedN !== null && <UndoToast n={deleted.deletedN} onRestore={deleted.restore} onClose={deleted.hide} />}
    </>
  )
}
