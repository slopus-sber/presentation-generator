// Copyright (c) 2026 SLOPUS Team
import type { ExportFormat, Op, Project, Sharing, Slide, YandexStatus } from '../api/types'
import { Brand } from '../components/Header'
import { DocumentTitle } from './DocumentTitle'
import type { EditorState } from './editorState'
import { ExportMenu } from './ExportMenu'
import { Presence } from './Presence'
import type { CursorHub } from './cursorHub'
import { Slideshow } from './Slideshow'
import { ChatButton, CheckButton, ShareButton } from './TopButtons'

interface Properties {
  state: EditorState
  project: Project | null
  readOnly: boolean
  slides: Slide[]
  index: number
  chatOpen: boolean
  disk: YandexStatus | null
  commit: (ops: Op[], label: string) => void
  onSelect: (index: number) => void
  onSharing: (s: Sharing) => void
  onToggleChat: () => void
  onExport: (format: ExportFormat) => void
  onDisk: () => void
  onDiskDisconnect: () => void
  cursors: CursorHub
  // Проверка по докладу: открыта ли панель и сколько значений не подтверждено.
  checkOpen: boolean
  checkEnabled: boolean
  flagged: number
  onToggleCheck: () => void
}

/** Выгрузка недоступна, пока нет презентации, доступ отозван или правки ещё не сохранены. */
const exportLocked = (state: EditorState) => !state.deck || state.revoked || state.pending.length > 0

export function EditorTop({ state, cursors, project, readOnly, slides, index, chatOpen, disk, commit, onSelect, onSharing, onToggleChat, onExport, onDisk, onDiskDisconnect, checkOpen, checkEnabled, flagged, onToggleCheck }: Readonly<Properties>) {
  const { deck } = state
  const showing = slides.length > 0 && !state.revoked
  return (
    <header className="top etop">
      <Brand />
      <DocumentTitle state={state} project={project} readOnly={readOnly} commit={commit} />
      <div className="top-actions">
        <Presence users={state.presence} me={state.me?.principal} cursors={cursors} slides={slides} onSelect={onSelect} />
        <a href="/help" target="_blank" rel="noopener" className="icon-btn help-link" title="Как пользоваться — откроется в новой вкладке" aria-label="Как пользоваться (в новой вкладке)">
          ?
        </a>
        {showing && <Slideshow slides={slides} index={index} onSelect={onSelect} />}
        {project?.role === 'owner' && <ShareButton project={project} onSharing={onSharing} />}
        {deck && <CheckButton open={checkOpen} enabled={checkEnabled} flagged={flagged} onToggle={onToggleCheck} />}
        <ChatButton open={chatOpen} onToggle={onToggleChat} />
        <ExportMenu exporting={state.exporting} disabled={exportLocked(state)} disk={disk} onExport={onExport} onDisk={onDisk} onDiskDisconnect={onDiskDisconnect} />
      </div>
    </header>
  )
}
