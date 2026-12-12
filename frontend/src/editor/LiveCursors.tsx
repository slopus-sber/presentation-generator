// Copyright (c) 2026 SLOPUS Team
import type { CursorLayout } from './cursorHooks'

// Курсоры других участников поверх слайда: указатель с именем, рамка поля, которое правят, и выделенный текст.
export function LiveCursors({ layout }: { layout: CursorLayout[] }) {
  if (layout.length === 0) {
    return null
  }
  return (
    <div className="live-cursors" aria-hidden="true">
      {layout.map((c) => (
        <div key={c.conn} className="rc">
          {c.field && (
            <div className="rc-field" style={c.field}>
              <span className="rc-tag">{c.name}</span>
            </div>
          )}
          {c.marks.map((m) => (
            <div key={m.key} className={m.caret ? 'rc-caret' : 'rc-sel'} style={m.style} />
          ))}
          {c.pointer && (
            <div className="rc-pointer" style={c.pointer}>
              <svg width="18" height="20" viewBox="0 0 18 20">
                <path d="M1 1l6.5 17 2.4-7.1L17 8.5z" />
              </svg>
              <span className="rc-name">{c.name}</span>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
