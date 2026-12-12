// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChatPanel } from './ChatPanel'
import { EditorTop } from './EditorTop'
import { NoDeck } from './GenerationProgress'
import { LiveGeneration } from './LiveGeneration'
import { Notice } from './Notices'
import { useAiFlash, useChatOpen, useDeleteUndo, useLeaveWarning, useLiveGeneration, useUndoKeys, useYandexDisk } from './pageHooks'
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

// Что показывать: документ, живую генерацию или заглушку; строка «Ассистент вносит правки»; классы страницы.
function editorView(state: Editor['state'], gen: { show: boolean; entered: boolean }, readOnly: boolean, chatOpen: boolean) {
  const showDeck = state.deck !== null && !gen.show
  return {
    showDeck,
    toolbar: showDeck && !readOnly,
    idle: !showDeck && !gen.show,
    aiStrip: state.run !== null && showDeck,
    pageClass: `page editor${chatOpen ? ' with-chat' : ''}${gen.entered ? ' editor-enter' : ''}`,
    bodyClass: `ebody${showDeck ? '' : ' no-deck'}`,
  }
}

function RevokedNotice({ owner }: { owner: boolean }) {
  return (
    <div className="notice" role="alert">
      <span>
        {owner
          ? 'Презентация недоступна: её удалили или вы вошли под другим аккаунтом. Правки не сохраняются — обновите страницу.'
          : 'Владелец закрыл доступ к презентации. Правки больше не сохраняются.'}
      </span>
    </div>
  )
}

export function ProjectEditor({ id, editor }: { id: string; editor: Editor }) {
  const { state, commit, undo, redo, exportDeck, exportToDisk, notify, setSharing, dismissNotice } = editor
  const { deck, project, run } = state
  const { slides, slide, index, setCurrent, actions, readOnly, deleted } = useWorkspace(editor)
  const { chatOpen, toggleChat, openChat, closeChat, sendText } = useChat(editor, index)
  const { flash, showAi } = useAiFlash(state.aiChange, slides, setCurrent)
  const { disk, disconnect } = useYandexDisk(id, exportToDisk, notify)
  const gen = useLiveGeneration(state)
  const { showDeck, toolbar, idle, aiStrip, pageClass, bodyClass } = editorView(state, gen, readOnly, chatOpen)

  useEffect(() => {
    if (project) {
      document.title = `${deck?.title ?? project.title} · Генератор презентаций`
    }
  }, [project, deck?.title])

  return (
    <div className={pageClass}>
      <EditorTop state={state} cursors={editor.cursors} project={project} readOnly={readOnly} slides={slides} index={index} chatOpen={chatOpen} disk={disk} commit={commit} onSelect={setCurrent} onSharing={setSharing} onToggleChat={toggleChat} onExport={exportDeck} onDisk={exportToDisk} onDiskDisconnect={disconnect} />
      {state.revoked && <RevokedNotice owner={project?.role === 'owner'} />}
      {toolbar && <EditorToolbar state={state} slide={slide} index={index} count={slides.length} actions={actions} undo={undo} redo={redo} />}
      {state.notice !== null && <Notice notice={state.notice} link={state.noticeLink} onDismiss={dismissNotice} />}
      <div className={bodyClass}>
        {showDeck && <Workspace slides={slides} slide={slide} index={index} readOnly={readOnly} deleted={deleted} cursors={editor.cursors} flash={flash} actions={actions} onSelect={setCurrent} />}
        {gen.show && (
          <main className="live-main">
            <LiveGeneration draft={gen.draft} run={gen.run} planned={gen.planned} stages={gen.stages} finished={gen.finished} onDone={gen.finish} />
          </main>
        )}
        {idle && (
          <main className="canvas generating">
            <NoDeck project={project} messages={state.messages} chatOpen={chatOpen} readOnly={readOnly} onOpenChat={openChat} onRetry={sendText} />
          </main>
        )}
        {chatOpen && <ChatPanel messages={state.messages} run={run} hasDeck={deck !== null} canUndoAi={state.undo.at(-1)?.label === 'правка ассистента'} onUndoAi={undo} onShowAi={showAi} readOnly={readOnly} onSend={sendText} onClose={closeChat} />}
      </div>
      {aiStrip && <output className="ai-strip">Ассистент вносит правки… можно продолжать работать, изменения появятся автоматически</output>}
    </div>
  )
}
