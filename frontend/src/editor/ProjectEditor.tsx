// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect } from 'react'
import { canUndoAi, editorView, useWorkspace } from './editorLayout'
import { EditorTop } from './EditorTop'
import { NoDeck } from './GenerationProgress'
import { LiveGeneration } from './LiveGeneration'
import { Notice } from './Notices'
import { useAgentView, useAiFlash, useChatOpen, useCheck, useLiveGeneration, useTargetedSend, useYandexDisk } from './pageHooks'
import { SidePanel } from './SidePanel'
import type { useEditor } from './useEditor'
import { EditorToolbar, Workspace } from './Workspace'

type Editor = ReturnType<typeof useEditor>

// Номер открытого слайда для просьбы ассистенту; без презентации слайда нет.
function slideNumber(hasDeck: boolean, index: number): number | undefined {
  if (hasDeck) {
    return index + 1
  }
  return undefined
}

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
  const sendText = useCallback((text: string, targets: Parameters<typeof send>[2] = []) => send(text, slideNumber(hasDeck, index), targets), [send, hasDeck, index])
  return { chatOpen, toggleChat, openChat, closeChat, sendText, setChatOpen }
}

// Правая панель: чат и отчёт проверки занимают одно место, открывается одна из них.
function useSide(editor: Editor, index: number) {
  const chat = useChat(editor, index)
  const check = useCheck(editor.state, chat.setChatOpen, editor.setCheck)
  const { toggleChat } = chat
  const { hide } = check
  const toggleChatOnly = useCallback(() => {
    hide()
    toggleChat()
  }, [hide, toggleChat])
  const { setChatOpen } = chat
  const showChat = useCallback(() => {
    hide()
    setChatOpen(true)
  }, [hide, setChatOpen])
  return { ...chat, toggleChatOnly, showChat, check }
}

function revokedText(owner: boolean): string {
  if (owner) {
    return 'Презентация недоступна: её удалили или вы вошли под другим аккаунтом. Правки не сохраняются — обновите страницу.'
  }
  return 'Владелец закрыл доступ к презентации. Правки больше не сохраняются.'
}

function RevokedNotice({ owner }: Readonly<{ owner: boolean }>) {
  return (
    <div className="notice" role="alert">
      <span>{revokedText(owner)}</span>
    </div>
  )
}

// Заголовок вкладки — название презентации.
function useDocumentTitle({ project, deck }: Editor['state']) {
  const title = deck?.title
  useEffect(() => {
    if (project) {
      document.title = `${title ?? project.title} · Генератор презентаций`
    }
  }, [project, title])
}

export function ProjectEditor({ id, editor }: Readonly<{ id: string; editor: Editor }>) {
  const { state, commit, undo, redo, exportDeck, exportToDisk, notify, setSharing, dismissNotice } = editor
  const { deck, project, run } = state
  const { slides, slide, index, setCurrent, actions, readOnly, deleted } = useWorkspace(editor)
  const { chatOpen, toggleChatOnly, openChat, closeChat, sendText, showChat, check } = useSide(editor, index)
  const { sel, send } = useTargetedSend(slides, showChat, sendText)
  const { flash, showAi } = useAiFlash(state.aiChange, slides, setCurrent)
  const agent = useAgentView(state, slides, setCurrent)
  const { disk, disconnect } = useYandexDisk(id, exportToDisk, notify)
  const gen = useLiveGeneration(state)
  const { showDeck, toolbar, idle, aiStrip, pageClass, bodyClass } = editorView(state, gen, readOnly, { chat: chatOpen, check: check.open })

  useDocumentTitle(state)

  return (
    <div className={pageClass}>
      <EditorTop state={state} cursors={editor.cursors} project={project} readOnly={readOnly} slides={slides} index={index} chatOpen={chatOpen} disk={disk} commit={commit} onSelect={setCurrent} onSharing={setSharing} onToggleChat={toggleChatOnly} onExport={exportDeck} onDisk={exportToDisk} onDiskDisconnect={disconnect} checkOpen={check.open} flagged={check.flagged} checkEnabled={check.enabled} onToggleCheck={check.toggle} />
      {state.revoked && <RevokedNotice owner={project?.role === 'owner'} />}
      {toolbar && <EditorToolbar state={state} slide={slide} index={index} count={slides.length} actions={actions} undo={undo} redo={redo} sel={sel} />}
      {state.notice !== null && <Notice notice={state.notice} link={state.noticeLink} onDismiss={dismissNotice} />}
      <div className={bodyClass}>
        {showDeck && <Workspace slides={slides} slide={slide} index={index} readOnly={readOnly} deleted={deleted} cursors={editor.cursors} flash={flash} actions={actions} unconfirmed={check.unconfirmed} onOpenCheck={check.show} sel={sel} agent={agent} />}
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
        <SidePanel chatOpen={chatOpen} check={check} showDeck={showDeck} messages={state.messages} run={run} hasDeck={deck !== null} canUndoAi={canUndoAi(state)} readOnly={readOnly} onUndoAi={undo} onShowAi={showAi} onSend={send} onCloseChat={closeChat} onSelect={setCurrent} slides={slides} sel={sel} />
      </div>
      {aiStrip && <output className="ai-strip">Ассистент вносит правки… можно продолжать работать, изменения появятся автоматически</output>}
    </div>
  )
}
