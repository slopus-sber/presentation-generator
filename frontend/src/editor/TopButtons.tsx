// Copyright (c) 2026 SLOPUS Team
// Кнопки шапки редактора: доступ по ссылке, проверка по докладу, ассистент.
import { useCallback, useMemo, useState } from 'react'
import type { Project, Sharing } from '../api/types'
import { classes } from '../components/slide-classes'
import { ShareDialog } from './ShareDialog'

// Кнопка «Поделиться» и диалог доступа — только для владельца.
export function ShareButton({ project, onSharing }: Readonly<{ project: Project; onSharing: (s: Sharing) => void }>) {
  const [open, setOpen] = useState(false)
  const show = useCallback(() => {
    setOpen(true)
  }, [])
  const hide = useCallback(() => {
    setOpen(false)
  }, [])
  const sharing = useMemo<Sharing>(() => ({ role: project.role, access: project.access, share_token: project.share_token }), [project.role, project.access, project.share_token])
  return (
    <>
      <button type="button" className={classes('btn ghost small', project.access !== 'private' && 'on')} onClick={show} title="Поделиться" aria-haspopup="dialog">
        <span className="ico i-share" aria-hidden="true" /> <span className="action-text">Поделиться</span>
      </button>
      {open && <ShareDialog projectId={project.id} sharing={sharing} onChange={onSharing} onClose={hide} />}
    </>
  )
}

// Кнопка отчёта проверки: число неподтверждённых значений, галочка, если всё совпало, или «выкл.».
function CheckCount({ enabled, flagged }: Readonly<{ enabled: boolean; flagged: number }>) {
  if (!enabled) {
    return (
      <span className="check-count off" aria-label="выключена">
        выкл.
      </span>
    )
  }
  if (flagged === 0) {
    return (
      <span className="check-count" aria-label="всё подтверждено">
        ✓
      </span>
    )
  }
  return (
    <span className="check-count bad" aria-label={`не подтверждено: ${String(flagged)}`}>
      {flagged}
    </span>
  )
}

export function CheckButton({ open, enabled, flagged, onToggle }: Readonly<{ open: boolean; enabled: boolean; flagged: number; onToggle: () => void }>) {
  return (
    <button id="check-toggle" type="button" className={classes('btn ghost small check-btn', open && 'on')} onClick={onToggle} aria-pressed={open} title="Проверка цифр, дат и фамилий по докладу">
      <span className="check-label">Проверка</span>
      <CheckCount enabled={enabled} flagged={flagged} />
    </button>
  )
}

export function ChatButton({ open, onToggle }: Readonly<{ open: boolean; onToggle: () => void }>) {
  return (
    <button id="chat-toggle" type="button" title="Ассистент" className={classes('btn ghost small', open && 'on')} onClick={onToggle} aria-pressed={open}>
      <span className="ico i-chat" aria-hidden="true" /> <span className="action-text">Ассистент</span>
    </button>
  )
}
