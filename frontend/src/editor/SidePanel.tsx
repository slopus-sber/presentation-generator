// Copyright (c) 2026 SLOPUS Team
import type { ChatMessage, RunInfo, Slide } from '../api/types'
import { ChatPanel } from './ChatPanel'
import { CheckPanel } from './CheckPanel'
import type { useCheck } from './pageHooks'
import type { Targets } from './useTargets'

interface Properties {
  chatOpen: boolean
  check: ReturnType<typeof useCheck>
  // Отчёт показываем только рядом с готовыми слайдами.
  showDeck: boolean
  messages: ChatMessage[]
  run: RunInfo | null
  hasDeck: boolean
  canUndoAi: boolean
  readOnly: boolean
  onUndoAi: () => void
  onShowAi: (() => void) | undefined
  onSend: (text: string) => Promise<boolean>
  onCloseChat: () => void
  onSelect: (index: number) => void
  slides: Slide[]
  sel: Targets
}

// Правая панель редактора: чат с ассистентом или отчёт проверки по докладу — одна из двух.
export function SidePanel({ chatOpen, check, showDeck, messages, run, hasDeck, canUndoAi, readOnly, onUndoAi, onShowAi, onSend, onCloseChat, onSelect, slides, sel }: Readonly<Properties>) {
  if (chatOpen) {
    return <ChatPanel messages={messages} run={run} hasDeck={hasDeck} canUndoAi={canUndoAi} onUndoAi={onUndoAi} onShowAi={onShowAi} readOnly={readOnly} onSend={onSend} onClose={onCloseChat} slides={slides} sel={sel} />
  }
  if (!check.open || !showDeck) {
    return false
  }
  return <CheckPanel report={check.report} entries={check.entries} focus={check.focus} readOnly={readOnly} switching={check.switching} onSwitch={check.setEnabled} onSelect={onSelect} onClose={check.close} />
}
