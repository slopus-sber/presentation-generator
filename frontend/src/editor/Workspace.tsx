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

interface ToolbarProperties { state: EditorState; slide: Slide | null; index: number; count: number; actions: Actions; undo: () => void; redo: () => void; sel: Targets }

export function EditorToolbar({ state, slide, index, count, actions, undo, redo, sel }: Readonly<ToolbarProperties>) {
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

interface Properties {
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
  onOpenCheck: (entry: CheckEntry | null) => void
  sel: Targets
  // Ассистент думает над правкой (thinking) или показывает её печатью (frame).
  agent: AgentView
}

// select — выбор слайда пользователем: прекращает показ правки.
interface AgentView { frame: { slideId: string; slide: Slide; typing: boolean } | undefined; thinking: boolean; skip: () => void; select: (index: number) => void }

interface AgentCursorView { label: string; typing: boolean }

interface StageView { shown: Slide | null; revealing: boolean; cursor?: AgentCursorView }

const THINKING: AgentCursorView = { label: 'Думаю над правкой', typing: false }

// Что видно на сцене: слайд как есть или кадр показа правки, и курсор ассистента над ним.
function stageView(slide: Slide | null, n: number, agent: AgentView): StageView {
  const { frame } = agent
  if (frame !== undefined && slide !== null && frame.slideId === slide.id) {
    return { shown: frame.slide, revealing: true, cursor: { label: `Правлю слайд ${String(n)}`, typing: frame.typing } }
  }
  const view: StageView = { shown: slide, revealing: false }
  if (agent.thinking) {
    view.cursor = THINKING
  }
  return view
}

/** Значение для правки, если она сейчас разрешена; иначе — только просмотр. */
function whenEditable<T>(editable: boolean, value: T): T | undefined {
  if (!editable) {
    return undefined
  }
  return value
}

function RevealHint({ onSkip }: Readonly<{ onSkip: () => void }>) {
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
  if (slide.notes.trim() !== '') {
    return slide.notes
  }
  const title = plain(slide.title).trim().replaceAll(/\s+/gu, ' ')
  if (slide.kind === 'title' && title === '') {
    return 'Добрый день! Начнём наше выступление.'
  }
  if (slide.kind === 'title') {
    return `Добрый день! Тема моего выступления — «${title}».`
  }
  if (slide.kind === 'closing' || /^спасибо за внимание[.!]*$/iu.test(title)) {
    return 'Спасибо за внимание! С удовольствием отвечу на ваши вопросы.'
  }
  return ''
}

/** Что сказать о текущем слайде: значения, не подтверждённые докладом, и почему в PPTX он выйдет списком. */
function slideNotes(slide: Slide | null, unconfirmed: Map<string, CheckEntry[]>): { here: CheckEntry[]; fallback: string | null } {
  const here = unconfirmed.get(slide?.id ?? '') ?? NONE
  return { here, fallback: slide && exportFallback(slide) }
}

type StageProperties = Pick<Properties, 'slides' | 'slide' | 'index' | 'readOnly' | 'actions' | 'cursors' | 'onOpenCheck' | 'sel' | 'agent'> & { here: CheckEntry[] }

// Текущий слайд на сцене; пока ассистент показывает правку, слайд только для просмотра.
function SlideStage({ slides, slide, index, readOnly, actions, cursors, here, onOpenCheck, sel, agent }: Readonly<StageProperties>) {
  const { shown, revealing, cursor } = stageView(slide, index + 1, agent)
  const editable = !readOnly && !revealing
  return (
    <>
      {shown && (
        <Stage
          count={slides.length}
          onSelect={agent.select}
          cursors={cursors}
          slide={shown}
          n={index + 1}
          edit={whenEditable(editable, actions.edit)}
          unconfirmed={whenEditable(!revealing, here) ?? NONE}
          onOpenCheck={onOpenCheck}
          sel={whenEditable(editable, sel)}
          agent={cursor}
        />
      )}
      {revealing && <RevealHint onSkip={agent.skip} />}
    </>
  )
}

// Миниатюры, текущий слайд с правкой на месте и заметки докладчика.
export function Workspace({ slides, slide, index, readOnly, flash, actions, deleted, cursors, unconfirmed, onOpenCheck, sel, agent }: Readonly<Properties>) {
  const { here, fallback } = slideNotes(slide, unconfirmed)
  return (
    <>
      {/* Переход на другой слайд прекращает показ правки. */}
      <Thumbs slides={slides} current={index} cursors={cursors} onSelect={agent.select} flash={flash} onMove={whenEditable(!readOnly, actions.onThumbMove)} unconfirmed={unconfirmed} />
      <main className="canvas">
        <SlideStage slides={slides} slide={slide} index={index} readOnly={readOnly} actions={actions} cursors={cursors} here={here} onOpenCheck={onOpenCheck} sel={sel} agent={agent} />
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
