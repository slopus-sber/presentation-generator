// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useRef, useState, type FocusEvent } from 'react'
import { api, errorText } from '../api/http'
import type { AccessMode, Sharing } from '../api/types'

type Mode = { value: AccessMode; title: string; hint: string }

const MODES: Mode[] = [
  { value: 'private', title: 'Только я', hint: 'Презентацию видите только вы' },
  { value: 'view', title: 'Все, у кого есть ссылка, — просмотр', hint: 'Могут смотреть и скачивать, но не менять' },
  { value: 'edit', title: 'Все, у кого есть ссылка, — редактирование', hint: 'Могут править слайды и просить ассистента вместе с вами' },
]

type Props = {
  projectId: string
  sharing: Sharing
  onChange: (s: Sharing) => void
  onClose: () => void
}

function ModeOption({ mode, on, onPick }: { mode: Mode; on: boolean; onPick: (m: AccessMode) => void }) {
  const change = useCallback(() => {
    onPick(mode.value)
  }, [onPick, mode.value])
  return (
    <label className={`share-mode${on ? ' on' : ''}`} aria-label={mode.title}>
      <input type="radio" name="access" value={mode.value} checked={on} onChange={change} />
      <span>
        <b>{mode.title}</b>
        <small>{mode.hint}</small>
      </span>
    </label>
  )
}

const selectAll = (e: FocusEvent<HTMLInputElement>) => {
  e.target.select()
}

function LinkBlock({ link, busy, onReset }: { link: string; busy: boolean; onReset: () => void }) {
  const [copied, setCopied] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const copy = useCallback(() => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(link)
      } catch {
        // Буфер обмена недоступен (не https): выделяем ссылку, чтобы её скопировали вручную.
        input.current?.select()
        return
      }
      setCopied(true)
      window.setTimeout(() => {
        setCopied(false)
      }, 2500)
    })()
  }, [link])
  return (
    <div className="share-link">
      <label htmlFor="share-link">Ссылка</label>
      <div className="share-row">
        <input id="share-link" ref={input} readOnly value={link} onFocus={selectAll} />
        <button type="button" className="btn primary small" onClick={copy}>
          {copied ? 'Скопировано' : 'Копировать'}
        </button>
      </div>
      <p className="hint">
        Кто откроет ссылку, увидит презентацию у себя в разделе «Мои презентации». Изменения всех участников видны сразу.{' '}
        <button type="button" className="linkbtn" disabled={busy} onClick={onReset}>
          Выдать новую ссылку
        </button>
      </p>
    </div>
  )
}

// Смена режима доступа и выдача новой ссылки: занятость и ошибка общие.
function useSharing(projectId: string, onChange: (s: Sharing) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = useCallback(
    (action: () => Promise<Sharing>) => {
      void (async () => {
        setBusy(true)
        setError(null)
        try {
          onChange(await action())
        } catch (e) {
          setError(errorText(e))
        } finally {
          setBusy(false)
        }
      })()
    },
    [onChange],
  )
  const pick = useCallback(
    (access: AccessMode) => {
      run(() => api.setAccess(projectId, access))
    },
    [run, projectId],
  )
  const reset = useCallback(() => {
    if (window.confirm('Выдать новую ссылку? Старая перестанет работать, и все, кто открыл её, потеряют доступ.')) {
      run(() => api.resetLink(projectId))
    }
  }, [run, projectId])

  return { busy, error, pick, reset }
}

// Настройка доступа по ссылке. Видна только владельцу.
export function ShareDialog({ projectId, sharing, onChange, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const token = sharing.share_token ?? ''
  const link = token === '' ? '' : api.shareUrl(token)

  // Диалог удаляется из DOM, и браузер не возвращает фокус сам — возвращаем туда,
  // где он был до открытия (кнопка «Поделиться»).
  const back = useRef(document.activeElement)

  useEffect(() => {
    const d = dialog.current
    const before = back.current
    if (d && !d.open) {
      d.showModal()
    }
    return () => {
      if (before instanceof HTMLElement) {
        before.focus()
      }
    }
  }, [])

  const { busy, error, pick, reset } = useSharing(projectId, onChange)

  return (
    <dialog ref={dialog} className="share-dialog" aria-labelledby="share-title" onClose={onClose} onCancel={onClose}>
      <div className="share-head">
        <h2 id="share-title">Доступ к презентации</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Закрыть">
          <span className="ico close" aria-hidden="true" />
        </button>
      </div>

      <fieldset className="share-modes" disabled={busy}>
        <legend className="sr">Кто может открыть презентацию</legend>
        {MODES.map((m) => (
          <ModeOption key={m.value} mode={m} on={sharing.access === m.value} onPick={pick} />
        ))}
      </fieldset>

      {sharing.access !== 'private' && link !== '' && <LinkBlock key={link} link={link} busy={busy} onReset={reset} />}
      {error !== null && <p className="alert">{error}</p>}
    </dialog>
  )
}
