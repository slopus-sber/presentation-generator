import { useEffect, useRef, useState } from 'react'
import type { ExportFormat } from '../api/types'

const FORMATS: { format: ExportFormat; label: string; hint: string }[] = [
  { format: 'pptx', label: 'PowerPoint (PPTX)', hint: 'Можно редактировать' },
  { format: 'pdf', label: 'PDF', hint: 'Для печати и рассылки' },
]

type Props = {
  exporting: ExportFormat | null
  disabled: boolean
  onExport: (format: ExportFormat) => void
}

export function ExportMenu({ exporting, disabled, onExport }: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return (
    <div className="menu-wrap" ref={ref}>
      <button
        type="button"
        className="btn primary small"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        disabled={disabled || exporting !== null}
      >
        {exporting ? `Собираем ${exporting.toUpperCase()}…` : 'Скачать'}
        {!exporting && <span className="caret" aria-hidden="true" />}
      </button>
      {open && (
        <div className="menu right" role="menu">
          {FORMATS.map((f) => (
            <button
              key={f.format}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                onExport(f.format)
              }}
            >
              <span className="menu-text">
                <span>{f.label}</span>
                <span className="menu-hint">{f.hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
