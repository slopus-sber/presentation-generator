// Copyright (c) 2026 SLOPUS Team
import type { NoticeLink } from './editorState'

export function Notice({ notice, link, onDismiss }: { notice: string; link: NoticeLink | null; onDismiss: () => void }) {
  const external = link?.external === true
  return (
    <output className="notice">
      <span>
        {notice}
        {link && (
          <a href={link.href} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
            {link.label}
          </a>
        )}
      </span>
      <button type="button" className="icon-btn" onClick={onDismiss} aria-label="Закрыть уведомление">
        <span className="ico close" aria-hidden="true" />
      </button>
    </output>
  )
}
