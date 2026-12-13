// Copyright (c) 2026 SLOPUS Team
import type { CursorLayout } from './cursorHooks'

// Курсоры других участников поверх слайда: указатель с именем, рамка поля, которое правят, и выделенный текст.
// Выделенный текст — заливка, каретка — тонкая черта.
function markClass(caret: boolean): string {
  if (caret) {
    return 'rc-caret'
  }
  return 'rc-sel'
}

export function LiveCursors({ layout }: Readonly<{ layout: CursorLayout[] }>) {
  if (layout.length === 0) {
    return false
  }
  return (
    <div className="live-cursors" aria-hidden="true">
      {layout.map(cursor => (
        <div key={cursor.conn} className="rc">
          {cursor.field && (
            <div className="rc-field" style={cursor.field}>
              <span className="rc-tag">{cursor.name}</span>
            </div>
          )}
          {cursor.marks.map(mark => (
            <div key={mark.key} className={markClass(mark.caret)} style={mark.style} />
          ))}
          {cursor.pointer && (
            <div className="rc-pointer" style={cursor.pointer}>
              <svg width="18" height="20" viewBox="0 0 18 20">
                <path d="M1 1l6.5 17 2.4-7.1L17 8.5z" />
              </svg>
              <span className="rc-name">{cursor.name}</span>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
