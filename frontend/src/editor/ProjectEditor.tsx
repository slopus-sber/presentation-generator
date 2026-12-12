import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChatPanel } from './ChatPanel'
import { EditorTop } from './EditorTop'
import { NoDeck } from './GenerationProgress'
import { Notice, Toast } from './Notices'
import { useAiFlash, useChatOpen, useLeaveWarning, useToast, useUndoKeys, useYandexDisk } from './pageHooks'
import type { useEditor } from './useEditor'
import { useSlideActions } from './useSlideActions'
import { EditorToolbar, Workspace } from './Workspace'

type Editor = ReturnType<typeof useEditor>

function useChat(editor: Editor, index: number) {
  const [chatOpen, setChatOpen] = useChatOpen()
  const { send } = editor
  const hasDeck = editor.state.deck !== null
  const toggleChat = useCallback(() => {
    setChatOpen((v) => !v)
  }, [setChatOpen])
  const openChat = useCallback(() => {
    setChatOpen(true)
  }, [setChatOpen])
  const closeChat = useCallback(() => {
    setChatOpen(false)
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
  const actions = useSlideActions({ slide, slides, index, commit, setCurrent, setToast })
  const readOnly = state.project?.role === 'viewer' || state.revoked
  useUndoKeys(undo, redo, readOnly)
  useLeaveWarning(state.pending.length > 0 && !state.revoked)
  const undoToast = useCallback(() => {
    undo()
    setToast(null)
  }, [undo, setToast])
  return { slides, slide, index, setCurrent, actions, readOnly, toast, undoToast }
}

export function ProjectEditor({ id, editor }: { id: string; editor: Editor }) {
  const { state, commit, undo, redo, exportDeck, exportToDisk, notify, setSharing, dismissNotice } = editor
  const { deck, project, run } = state
  const { slides, slide, index, setCurrent, actions, readOnly, toast, undoToast } = useWorkspace(editor)
  const { chatOpen, toggleChat, openChat, closeChat, sendText } = useChat(editor, index)
  const { flash, showAi } = useAiFlash(state.aiChange, slides, setCurrent)
  const { disk, disconnect } = useYandexDisk(id, exportToDisk, notify)

  useEffect(() => {
    if (project) {
      document.title = `${deck?.title ?? project.title} · Генератор презентаций`
    }
  }, [project, deck?.title])

  return (
    <div className={`page editor${chatOpen ? ' with-chat' : ''}`}>
      <EditorTop state={state} project={project} readOnly={readOnly} slides={slides} index={index} chatOpen={chatOpen} disk={disk} commit={commit} onSelect={setCurrent} onSharing={setSharing} onToggleChat={toggleChat} onExport={exportDeck} onDisk={exportToDisk} onDiskDisconnect={disconnect} />
      {state.revoked && (
        <div className="notice" role="alert">
          <span>Владелец закрыл доступ к презентации. Правки больше не сохраняются.</span>
        </div>
      )}
      {deck && !readOnly && <EditorToolbar state={state} slide={slide} index={index} count={slides.length} actions={actions} undo={undo} redo={redo} />}
      {state.notice !== null && <Notice notice={state.notice} link={state.noticeLink} onDismiss={dismissNotice} />}
      <div className={`ebody${deck ? '' : ' no-deck'}`}>
        {deck ? (
          <Workspace slides={slides} slide={slide} index={index} readOnly={readOnly} edited={state.undo.length > 0} flash={flash} actions={actions} onSelect={setCurrent} />
        ) : (
          <main className="canvas generating">
            <NoDeck project={project} run={run} chatOpen={chatOpen} onOpenChat={openChat} />
          </main>
        )}
        {chatOpen && <ChatPanel messages={state.messages} run={run} hasDeck={deck !== null} canUndoAi={state.undo.at(-1)?.label === 'правка ассистента'} onUndoAi={undo} onShowAi={showAi} readOnly={readOnly} onSend={sendText} onClose={closeChat} />}
      </div>
      {run && deck && <output className="ai-strip">Ассистент вносит правки… можно продолжать работать, изменения появятся автоматически</output>}
      {toast !== null && !run && <Toast text={toast} onUndo={undoToast} />}
    </div>
  )
}
