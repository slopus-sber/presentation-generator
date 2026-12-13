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

function buttonLabel(exporting: ExportTarget | null): string {
  if (exporting === null) {
    return 'Скачать'
  }
  return BUSY[exporting]
}

interface Properties {
  exporting: ExportTarget | null
  disabled: boolean
  disk: YandexStatus | null
  onExport: (format: ExportFormat) => void
  onDisk: () => void
  onDiskDisconnect: () => void
}

// Пункт меню с подписью и подсказкой; меню закрывается до действия.
interface ItemProperties<T> {
  value: T
  label: string
  hint: string
  onPick: (value: T) => void
}

function MenuItem<T>({ value, label, hint, onPick }: Readonly<ItemProperties<T>>) {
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

// Подсказка пункта «На Яндекс Диск»: куда сохраним или что сначала нужно войти.
function diskHint(disk: Readonly<YandexStatus> | null): string {
  if (disk?.connected !== true) {
    return 'Войти через Яндекс и сохранить презентацию'
  }
  if (disk.login === '') {
    return 'Сохранить презентацию на ваш Диск'
  }
  return `Сохранить презентацию на ваш Диск · ${disk.login}`
}

interface DiskProperties {
  disk: YandexStatus | null
  onPick: (action: 'save' | 'disconnect') => void
}

function DiskItems({ disk, onPick }: Readonly<DiskProperties>) {
  const disconnect = useCallback(() => {
    onPick('disconnect')
  }, [onPick])
  return (
    <>
      <hr className="menu-sep" />
      <MenuItem
        value="save"
        label="На Яндекс Диск"
        hint={diskHint(disk)}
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

export function ExportMenu({ exporting, disabled, disk, onExport, onDisk, onDiskDisconnect }: Readonly<Properties>) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
  }, [])
  useDismiss(open, menu, close)
  const toggle = useCallback(() => {
    setOpen(shown => !shown)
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
    <div className="menu-wrap" ref={menu}>
      <button type="button" className="btn primary small" aria-haspopup="menu" aria-expanded={open} onClick={toggle} disabled={disabled || exporting !== null}>
        {buttonLabel(exporting)}
        {exporting === null && <span className="caret" aria-hidden="true" />}
      </button>
      {open && (
        <div className="menu right" role="menu">
          {FORMATS.map(item => (
            <MenuItem key={item.format} value={item.format} label={item.label} hint={item.hint} onPick={pickFormat} />
          ))}
          <DiskItems disk={disk} onPick={pickDisk} />
        </div>
      )}
    </div>
  )
}
