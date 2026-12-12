import { useEffect, useRef, useState } from 'react'
import type { ExportFormat, ExportTarget, YandexStatus } from '../api/types'

const FORMATS: { format: ExportFormat; label: string; hint: string }[] = [
  { format: 'pptx', label: 'PowerPoint (PPTX)', hint: 'Можно редактировать' },
  { format: 'pdf', label: 'PDF', hint: 'Для печати и рассылки' },
]

const BUSY: Record<ExportTarget, string> = { pptx: 'Собираем PPTX…', pdf: 'Собираем PDF…', disk: 'Сохраняем на Диск…' }

type Props = {
  exporting: ExportTarget | null
  disabled: boolean
  disk: YandexStatus | null
  onExport: (format: ExportFormat) => void
  onDisk: () => void
  onDiskDisconnect: () => void
}

export function ExportMenu({ exporting, disabled, disk, onExport, onDisk, onDiskDisconnect }: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) {return}
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) {setOpen(false)}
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
        onClick={() =>{  setOpen(!open); }}
        disabled={disabled || exporting !== null}
      >
        {exporting ? BUSY[exporting] : 'Скачать'}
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
          {disk?.available && (
            <>
              <div className="menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  onDisk()
                }}
              >
                <span className="menu-text">
                  <span>На Яндекс Диск</span>
                  <span className="menu-hint">
                    {disk.connected ? `PPTX в папку приложения${disk.login ? ` · ${disk.login}` : ''}` : 'Войти через Яндекс и сохранить PPTX'}
                  </span>
                </span>
              </button>
              {disk.connected && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-minor"
                  onClick={() => {
                    setOpen(false)
                    onDiskDisconnect()
                  }}
                >
                  Отключить Яндекс Диск
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
