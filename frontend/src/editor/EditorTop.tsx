// Copyright (c) 2026 SLOPUS Team
import { useCallback, useMemo, useState, type FocusEvent, type KeyboardEvent } from 'react'
import type { Deck, ExportFormat, Op, Project, Sharing, Slide, YandexStatus } from '../api/types'
import { Brand } from '../components/Header'
import { MAX_TITLE, plain } from '../lib/ops'
import type { EditorState } from './editorState'
import { ExportMenu } from './ExportMenu'
import { Presence } from './Presence'
import { ShareDialog } from './ShareDialog'
import type { CursorHub } from './cursorHub'
import { Slideshow } from './Slideshow'

// Enter сохраняет название, Esc возвращает прежнее; оба выходят из поля.
const blurOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
  if (e.key === 'Escape') {
    e.currentTarget.value = e.currentTarget.defaultValue
  }
  if (e.key === 'Enter' || e.key === 'Escape') {
    e.currentTarget.blur()
  }
}

// Название презентации. Титульный слайд с тем же названием переименовываем вместе с ней.
function TitleField({ deck, commit }: { deck: Deck; commit: (ops: Op[], label: string) => void }) {
  const blur = useCallback(
    (e: FocusEvent<HTMLInputElement>) => {
      const v = e.target.value.trim()
      if (v === '' || v === deck.title) {
        return
      }
      const cover = deck.slides.find((x) => x.kind === 'title' && plain(x.title).trim() === deck.title.trim())
      commit([{ type: 'set_title', title: v }, ...(cover ? [{ type: 'update_slide' as const, slide: { ...cover, title: [{ text: v }] } }] : [])], 'переименование')
    },
    [deck, commit],
  )
  return <input key={deck.title} className="title-input" defaultValue={deck.title} maxLength={MAX_TITLE} aria-label="Название презентации" title="Нажмите, чтобы переименовать" onBlur={blur} onKeyDown={blurOnEnter} />
}

function saveState(state: EditorState, readOnly: boolean) {
  if (readOnly) {
    return { text: 'Только просмотр', cls: 'ro' }
  }
  if (state.socket === 'closed') {
    return { text: 'Нет связи — правки сохранятся при подключении', cls: 'bad' }
  }
  if (state.pending.length > 0) {
    return { text: 'Сохраняем…', cls: '' }
  }
  return { text: 'Сохранено', cls: 'ok' }
}

// Кнопка «Поделиться» и диалог доступа — только для владельца.
function ShareButton({ project, onSharing }: { project: Project; onSharing: (s: Sharing) => void }) {
  const [open, setOpen] = useState(false)
  const show = useCallback(() => {
    setOpen(true)
  }, [])
  const hide = useCallback(() => {
    setOpen(false)
  }, [])
  const sharing = useMemo<Sharing>(() => ({ role: project.role, access: project.access ?? 'private', share_token: project.share_token ?? null }), [project.role, project.access, project.share_token])
  return (
    <>
      <button type="button" className={`btn ghost small${project.access === 'private' ? '' : ' on'}`} onClick={show} aria-haspopup="dialog">
        <span className="ico i-share" aria-hidden="true" /> Поделиться
      </button>
      {open && <ShareDialog projectId={project.id} sharing={sharing} onChange={onSharing} onClose={hide} />}
    </>
  )
}

type Props = {
  state: EditorState
  project: Project | null
  readOnly: boolean
  slides: Slide[]
  index: number
  chatOpen: boolean
  disk: YandexStatus | null
  commit: (ops: Op[], label: string) => void
  onSelect: (i: number) => void
  onSharing: (s: Sharing) => void
  onToggleChat: () => void
  onExport: (format: ExportFormat) => void
  onDisk: () => void
  onDiskDisconnect: () => void
  cursors: CursorHub
  // Проверка по докладу: открыта ли панель и сколько значений не подтверждено.
  checkOpen: boolean
  flagged: number
  onToggleCheck: () => void
}

// Кнопка отчёта проверки: число неподтверждённых значений или галочка, если всё совпало.
function CheckButton({ open, flagged, onToggle }: { open: boolean; flagged: number; onToggle: () => void }) {
  return (
    <button id="check-toggle" type="button" className={`btn ghost small check-btn${open ? ' on' : ''}`} onClick={onToggle} aria-pressed={open} title="Проверка цифр, дат и фамилий по докладу">
      <span className="check-label">Проверка</span>
      <span className={`check-count${flagged > 0 ? ' bad' : ''}`} aria-label={flagged > 0 ? `не подтверждено: ${String(flagged)}` : 'всё подтверждено'}>
        {flagged > 0 ? flagged : '✓'}
      </span>
    </button>
  )
}

// Название презентации и состояние сохранения.
function DocTitle({ state, project, readOnly, commit }: Pick<Props, 'state' | 'project' | 'readOnly' | 'commit'>) {
  const { deck } = state
  const save = saveState(state, readOnly)
  return (
    <div className="doc-title">
      {deck && !readOnly ? <TitleField deck={deck} commit={commit} /> : <span className="title-input static">{deck?.title ?? project?.title ?? 'Загружаем…'}</span>}
      {deck && <span className={`save ${save.cls}`}>{save.text}</span>}
    </div>
  )
}

export function EditorTop({ state, cursors, project, readOnly, slides, index, chatOpen, disk, commit, onSelect, onSharing, onToggleChat, onExport, onDisk, onDiskDisconnect, checkOpen, flagged, onToggleCheck }: Props) {
  const { deck } = state
  return (
    <header className="top etop">
      <Brand />
      <DocTitle state={state} project={project} readOnly={readOnly} commit={commit} />
      <div className="top-actions">
        <Presence users={state.presence} me={state.me?.principal ?? null} cursors={cursors} slides={slides} onSelect={onSelect} />
        <a href="/help" target="_blank" rel="noopener" className="icon-btn help-link" title="Как пользоваться — откроется в новой вкладке" aria-label="Как пользоваться (в новой вкладке)">
          ?
        </a>
        {slides.length > 0 && !state.revoked && <Slideshow slides={slides} index={index} onSelect={onSelect} />}
        {project?.role === 'owner' && <ShareButton project={project} onSharing={onSharing} />}
        {deck && <CheckButton open={checkOpen} flagged={flagged} onToggle={onToggleCheck} />}
        <button id="chat-toggle" type="button" className={`btn ghost small${chatOpen ? ' on' : ''}`} onClick={onToggleChat} aria-pressed={chatOpen}>
          <span className="ico i-chat" aria-hidden="true" /> Ассистент
        </button>
        <ExportMenu exporting={state.exporting} disabled={!deck || state.revoked || state.pending.length > 0} disk={disk} onExport={onExport} onDisk={onDisk} onDiskDisconnect={onDiskDisconnect} />
      </div>
    </header>
  )
}
