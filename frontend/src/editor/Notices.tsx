// Copyright (c) 2026 SLOPUS Team
import type { NoticeLink } from './editorState'

// Внешняя ссылка (Яндекс) открывается в новой вкладке, своя — в этой.
function linkTarget(link: Readonly<NoticeLink>) {
  if (link.external === true) {
    return { target: '_blank', rel: 'noopener noreferrer' }
  }
  return {}
}

export function Notice({ notice, link, onDismiss }: Readonly<{ notice: string; link: NoticeLink | null; onDismiss: () => void }>) {
  return (
    <output className="notice">
      <span>
        {notice}
        {link && (
          <a href={link.href} {...linkTarget(link)}>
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
