// Copyright (c) 2026 SLOPUS Team
import { useCallback, useRef, useState } from 'react'
import type { ExportFormat, ExportTarget, YandexStatus } from '../api/types'
import { useDismiss } from '../lib/useDismiss'

const FORMATS: { format: ExportFormat; label: string; hint: string }[] = [
  { format: 'pptx', label: 'PowerPoint', hint: 'Можно редактировать' },
  { format: 'pdf', label: 'PDF', hint: 'Для печати и рассылки' },
  { format: 'docx', label: 'Речь докладчика (DOCX)', hint: 'Текст выступления по слайдам' },
]

const BUSY: Record<ExportTarget, string> = { pptx: 'Готовим файл…', pdf: 'Готовим PDF…', docx: 'Готовим речь…', disk: 'Сохраняем на Диск…' }

type Props = {
  exporting: ExportTarget | null
  disabled: boolean
  disk: YandexStatus | null
  onExport: (format: ExportFormat) => void
  onDisk: () => void
  onDiskDisconnect: () => void
}

// Пункт меню с подписью и подсказкой; меню закрывается до действия.
function MenuItem<T>({ value, label, hint, onPick }: { value: T; label: string; hint: string; onPick: (value: T) => void }) {
  const click = useCallback(() => {
    onPick(value)
  }, [onPick, value])
  return (
    <button type="button" role="menuitem" aria-label={`${label}: ${hint}`} onClick={click}>
      <span className="menu-text">
        <span>{label}</span>
        <span className="menu-hint">{hint}</span>
      </span>
    </button>
  )
}

function DiskItems({ disk, onPick }: { disk: YandexStatus | null; onPick: (action: 'save' | 'disconnect') => void }) {
  const disconnect = useCallback(() => {
    onPick('disconnect')
  }, [onPick])
  const account = disk !== null && disk.login !== '' ? ` · ${disk.login}` : ''
  return (
    <>
      <hr className="menu-sep" />
      <MenuItem
        value="save"
        label="На Яндекс Диск"
        hint={disk?.connected === true ? `Сохранить презентацию на ваш Диск${account}` : 'Войти через Яндекс и сохранить презентацию'}
        onPick={onPick}
      />
      {disk?.connected === true && (
        <button type="button" role="menuitem" className="menu-minor" onClick={disconnect}>
          Отключить Яндекс Диск
        </button>
      )}
    </>
  )
}

export function ExportMenu({ exporting, disabled, disk, onExport, onDisk, onDiskDisconnect }: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
  }, [])
  useDismiss(open, ref, close)
  const toggle = useCallback(() => {
    setOpen((o) => !o)
  }, [])
  const pickFormat = useCallback(
    (format: ExportFormat) => {
      setOpen(false)
      onExport(format)
    },
    [onExport],
  )
  const pickDisk = useCallback(
    (action: 'save' | 'disconnect') => {
      setOpen(false)
      if (action === 'save') {
        onDisk()
      } else {
        onDiskDisconnect()
      }
    },
    [onDisk, onDiskDisconnect],
  )
  return (
    <div className="menu-wrap" ref={ref}>
      <button type="button" className="btn primary small" aria-haspopup="menu" aria-expanded={open} onClick={toggle} disabled={disabled || exporting !== null}>
        {exporting === null ? 'Скачать' : BUSY[exporting]}
        {exporting === null && <span className="caret" aria-hidden="true" />}
      </button>
      {open && (
        <div className="menu right" role="menu">
          {FORMATS.map((f) => (
            <MenuItem key={f.format} value={f.format} label={f.label} hint={f.hint} onPick={pickFormat} />
          ))}
          <DiskItems disk={disk} onPick={pickDisk} />
        </div>
      )}
    </div>
  )
}
