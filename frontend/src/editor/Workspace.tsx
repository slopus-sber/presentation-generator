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
  // Неподтверждённые докладом значения по слайдам.
  unconfirmed: Map<string, CheckEntry[]>
  onOpenCheck: (e: CheckEntry | null) => void
  sel: Targets
  // Ассистент думает над правкой (thinking) или показывает её печатью (frame).
  agent: AgentView
}

// select — выбор слайда пользователем: прекращает показ правки.
type AgentView = { frame: { slideId: string; slide: Slide; typing: boolean } | undefined; thinking: boolean; skip: () => void; select: (i: number) => void }

// Что видно на сцене: слайд как есть или кадр показа правки, и курсор ассистента над ним.
function stageView(slide: Slide | null, n: number, agent: AgentView) {
  const frame = agent.frame !== undefined && slide !== null && agent.frame.slideId === slide.id ? agent.frame : null
  if (frame) {
    return { shown: frame.slide, revealing: true, cursor: { label: `Правлю слайд ${String(n)}`, typing: frame.typing } }
  }
  return { shown: slide, revealing: false, cursor: agent.thinking ? { label: 'Думаю над правкой', typing: false } : null }
}

function RevealHint({ onSkip }: { onSkip: () => void }) {
  return (
    <p className="edit-hint">
      Ассистент показывает, что изменил. Править слайд можно, когда показ закончится.{' '}
      <button type="button" className="linkbtn" onClick={onSkip}>
        Показать сразу
      </button>
    </p>
  )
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
export function Workspace({ slides, slide, index, readOnly, flash, actions, deleted, cursors, unconfirmed, onOpenCheck, sel, agent }: Props) {
  const here = slide ? (unconfirmed.get(slide.id) ?? NONE) : NONE
  // Почему слайд в PPTX выйдет обычным списком.
  const fallback = slide ? exportFallback(slide) : null
  const { shown, revealing, cursor } = stageView(slide, index + 1, agent)
  const { skip } = agent
  // Переход на другой слайд прекращает показ правки.
  const { select } = agent
  return (
    <>
      <Thumbs slides={slides} current={index} cursors={cursors} onSelect={select} flash={flash} onMove={readOnly ? undefined : actions.onThumbMove} unconfirmed={unconfirmed} />
      <main className="canvas">
        {shown && (
          <Stage
            count={slides.length}
            onSelect={select}
            cursors={cursors}
            slide={shown}
            n={index + 1}
            edit={readOnly || revealing ? undefined : actions.edit}
            unconfirmed={revealing ? NONE : here}
            onOpenCheck={onOpenCheck}
            sel={readOnly || revealing ? undefined : sel}
            agent={cursor}
          />
        )}
        {revealing && <RevealHint onSkip={skip} />}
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
