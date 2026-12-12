import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChatPanel } from './ChatPanel'
import { EditorTop } from './EditorTop'
import { NoDeck } from './GenerationProgress'
import { LiveGeneration } from './LiveGeneration'
import { Notice, Toast } from './Notices'
import { useAiFlash, useChatOpen, useLeaveWarning, useLiveGeneration, useToast, useUndoKeys, useYandexDisk } from './pageHooks'
import type { useEditor } from './useEditor'
import { useSlideActions } from './useSlideActions'
import { EditorToolbar, Workspace } from './Workspace'

type Editor = ReturnType<typeof useEditor>

function useChat(editor: Editor, index: number) {
  const [chatOpen, setChatOpen] = useChatOpen()
  const { send } = editor
  const hasDeck = editor.state.deck !== null
  const toggleChat = useCallback(() => {
    setChatOpen(!chatOpen)
  }, [setChatOpen, chatOpen])
  const openChat = useCallback(() => {
    setChatOpen(true)
  }, [setChatOpen])
  const closeChat = useCallback(() => {
    setChatOpen(false)
    // Кнопка «Скрыть чат» пропадает вместе с панелью — фокус переводим на кнопку «Чат».
    document.querySelector<HTMLElement>('#chat-toggle')?.focus()
  }, [setChatOpen])
  const sendText = useCallback((t: string) => send(t, hasDeck ? index + 1 : undefined), [send, hasDeck, index])
  return { chatOpen, toggleChat, openChat, closeChat, sendText }
}

// Документ, текущий слайд и действия над ним.
function useWorkspace(editor: Editor) {
  const { state, commit, undo, redo } = editor
  const slides = useMemo(() => state.deck?.slides ?? [], [state.deck])
  const [current, setCurrent] = useState(0)
  const index = Math.min(current, Math.max(0, slides.length - 1))
  const slide = slides[index] ?? null
  const [toast, setToast] = useToast()
  // Глубина стека отмены сразу после смены вида: «Отменить» в тосте отменяет только её.
  const toastStepRef = useRef(0)
  const undoDepth = state.undo.length
  const actions = useSlideActions({ slide, slides, index, commit, setCurrent, setToast, undoDepth, toastStepRef })
  const readOnly = state.project?.role === 'viewer' || state.revoked
  useUndoKeys(undo, redo, readOnly)
  useLeaveWarning(state.pending.length > 0 && !state.revoked)
  const topLabel = state.undo.at(-1)?.label
  const undoToast = useCallback(() => {
    // Отменяем только смену вида, если после неё не было других правок.
    if (undoDepth === toastStepRef.current && topLabel === 'смена вида слайда') {
      undo()
    }
    setToast(null)
  }, [undo, setToast, undoDepth, topLabel])
  return { slides, slide, index, setCurrent, actions, readOnly, toast, undoToast }
}

export function ProjectEditor({ id, editor }: { id: string; editor: Editor }) {
  const { state, commit, undo, redo, exportDeck, exportToDisk, notify, setSharing, dismissNotice } = editor
  const { deck, project, run } = state
  const { slides, slide, index, setCurrent, actions, readOnly, toast, undoToast } = useWorkspace(editor)
  const { chatOpen, toggleChat, openChat, closeChat, sendText } = useChat(editor, index)
  const { flash, showAi } = useAiFlash(state.aiChange, slides, setCurrent)
  const { disk, disconnect } = useYandexDisk(id, exportToDisk, notify)
  const gen = useLiveGeneration(state)
  const showDeck = deck !== null && !gen.show

  useEffect(() => {
    if (project) {
      document.title = `${deck?.title ?? project.title} · Генератор презентаций`
    }
  }, [project, deck?.title])

  return (
    <div className={`page editor${chatOpen ? ' with-chat' : ''}${gen.entered ? ' editor-enter' : ''}`}>
      <EditorTop state={state} project={project} readOnly={readOnly} slides={slides} index={index} chatOpen={chatOpen} disk={disk} commit={commit} onSelect={setCurrent} onSharing={setSharing} onToggleChat={toggleChat} onExport={exportDeck} onDisk={exportToDisk} onDiskDisconnect={disconnect} />
      {state.revoked && (
        <div className="notice" role="alert">
          <span>
            {project?.role === 'owner'
              ? 'Презентация недоступна: её удалили или вы вошли под другим аккаунтом. Правки не сохраняются — обновите страницу.'
              : 'Владелец закрыл доступ к презентации. Правки больше не сохраняются.'}
          </span>
        </div>
      )}
      {showDeck && !readOnly && <EditorToolbar state={state} slide={slide} index={index} count={slides.length} actions={actions} undo={undo} redo={redo} />}
      {state.notice !== null && <Notice notice={state.notice} link={state.noticeLink} onDismiss={dismissNotice} />}
      <div className={`ebody${showDeck ? '' : ' no-deck'}`}>
        {showDeck && <Workspace slides={slides} slide={slide} index={index} readOnly={readOnly} edited={state.undo.length > 0} flash={flash} actions={actions} onSelect={setCurrent} />}
        {gen.show && (
          <main className="live-main">
            <LiveGeneration draft={gen.draft} run={gen.run} planned={gen.planned} stages={gen.stages} finished={gen.finished} onDone={gen.finish} />
          </main>
        )}
        {!showDeck && !gen.show && (
          <main className="canvas generating">
            <NoDeck project={project} messages={state.messages} chatOpen={chatOpen} readOnly={readOnly} onOpenChat={openChat} onRetry={sendText} />
          </main>
        )}
        {chatOpen && <ChatPanel messages={state.messages} run={run} hasDeck={deck !== null} canUndoAi={state.undo.at(-1)?.label === 'правка ассистента'} onUndoAi={undo} onShowAi={showAi} readOnly={readOnly} onSend={sendText} onClose={closeChat} />}
      </div>
      {run && showDeck && <output className="ai-strip">Ассистент вносит правки… можно продолжать работать, изменения появятся автоматически</output>}
      {toast !== null && !run && <Toast text={toast} onUndo={undoToast} />}
    </div>
  )
}
