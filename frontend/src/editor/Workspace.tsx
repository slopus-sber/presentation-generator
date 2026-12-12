import { useSlideWheel } from './useSlideWheel'
import type { Slide } from '../api/types'
import { exportFallback, plain } from '../lib/ops'
import { SlideView } from '../components/SlideView'
import type { EditorState } from './editorState'
import { NotesField } from './NotesField'
import { Thumbs } from './Thumbs'
import { Toolbar } from './Toolbar'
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
      onKind={actions.onKind}
      onTransition={actions.onTransition}
      onAddItem={actions.onAddItem}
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
  onSelect: (i: number) => void
}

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
export function Workspace({ slides, slide, index, readOnly, flash, actions, onSelect }: Props) {
  const stage = useSlideWheel(index, slides.length, onSelect)
  // Почему слайд в PPTX выйдет обычным списком.
  const fallback = slide ? exportFallback(slide) : null
  return (
    <>
      <Thumbs slides={slides} current={index} onSelect={onSelect} flash={flash} onMove={readOnly ? undefined : actions.onThumbMove} />
      <main ref={stage} className="canvas">
        {slide && (
          <div className="stage-slide">
            <SlideView key={slide.id} slide={slide} n={index + 1} edit={readOnly ? undefined : actions.edit} />
          </div>
        )}
        {fallback !== null && <p className="edit-hint warn">{fallback}</p>}
        {readOnly && <p className="edit-hint">У вас доступ только на просмотр. Скачать презентацию можно кнопкой «Скачать» сверху.</p>}
        {slide && <NotesField key={slide.id} notes={speakerNotes(slide)} readOnly={readOnly} onCommit={actions.onNotes} />}
      </main>
    </>
  )
}
