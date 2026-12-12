import type { Slide } from '../api/types'
import { exportFallback } from '../lib/ops'
import { SlideView } from '../components/SlideView'
import type { EditorState } from './editorState'
import { NotesField } from './NotesField'
import { Thumbs } from './Thumbs'
import { Toolbar } from './Toolbar'
import type { useDeleteUndo } from './pageHooks'
import { UndoToast } from './UndoToast'
import type { useSlideActions } from './useSlideActions'

type Actions = ReturnType<typeof useSlideActions>

type ToolbarProps = { state: EditorState; slide: Slide | null; index: number; count: number; actions: Actions; undo: () => void; redo: () => void }

export function EditorToolbar({ state, slide, index, count, actions, undo, redo }: ToolbarProps) {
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
    />
  )
}

type Props = {
  slides: Slide[]
  slide: Slide | null
  index: number
  readOnly: boolean
  edited: boolean
  flash: string | null
  actions: Actions
  deleted: ReturnType<typeof useDeleteUndo>
  onSelect: (i: number) => void
}

// Миниатюры, текущий слайд с правкой на месте и заметки докладчика.
export function Workspace({ slides, slide, index, readOnly, edited, flash, actions, deleted, onSelect }: Props) {
  // Почему слайд в PPTX выйдет обычным списком.
  const fallback = slide ? exportFallback(slide) : null
  return (
    <>
      <Thumbs slides={slides} current={index} onSelect={onSelect} flash={flash} onMove={readOnly ? undefined : actions.onThumbMove} />
      <main className="canvas">
        {slide && (
          <div className="stage-slide">
            <SlideView key={slide.id} slide={slide} n={index + 1} edit={readOnly ? undefined : actions.edit} />
          </div>
        )}
        {fallback !== null && <p className="edit-hint warn">{fallback}</p>}
        {readOnly && <p className="edit-hint">У вас доступ только на просмотр. Скачать презентацию можно кнопкой «Скачать» сверху.</p>}
        {!readOnly && !edited && <p className="edit-hint">Нажмите на текст, чтобы изменить его. Наведите на пункт: «+» добавит новый рядом, «×» удалит.</p>}
        {slide && <NotesField key={slide.id} notes={slide.notes} readOnly={readOnly} onCommit={actions.onNotes} />}
      </main>
      {deleted.deletedN !== null && <UndoToast n={deleted.deletedN} onRestore={deleted.restore} onClose={deleted.hide} />}
    </>
  )
}
