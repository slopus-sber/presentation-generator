import { useEffect, useRef, useState } from 'react'
import { api } from '../api/http'
import type { AccessMode, Sharing } from '../api/types'

const MODES: { value: AccessMode; title: string; hint: string }[] = [
  { value: 'private', title: 'Только я', hint: 'Презентацию видите только вы' },
  { value: 'view', title: 'Все, у кого есть ссылка, — просмотр', hint: 'Могут смотреть и скачать PPTX, но не менять' },
  { value: 'edit', title: 'Все, у кого есть ссылка, — редактирование', hint: 'Могут править слайды и просить ассистента вместе с вами' },
]

type Props = {
  projectId: string
  sharing: Sharing
  onChange: (s: Sharing) => void
  onClose: () => void
}

// Настройка доступа по ссылке. Видна только владельцу.
export function ShareDialog({ projectId, sharing, onChange, onClose }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const link = sharing.share_token ? api.shareUrl(sharing.share_token) : ''

  useEffect(() => {
    const d = dialog.current
    if (d && !d.open) {d.showModal()}
  }, [])

  const run = async (action: () => Promise<Sharing>) => {
    setBusy(true)
    setError(null)
    try {
      onChange(await action())
      setCopied(false)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
    } catch {
      // буфер обмена недоступен (не https) — выделяем ссылку, чтобы её скопировали вручную
      document.querySelector<HTMLInputElement>('#share-link')?.select()
      return
    }
    setCopied(true)
    window.setTimeout(() =>{  setCopied(false); }, 2500)
  }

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
          <label key={m.value} className={`share-mode${sharing.access === m.value ? ' on' : ''}`}>
            <input type="radio" name="access" value={m.value} checked={sharing.access === m.value} onChange={() => run(() => api.setAccess(projectId, m.value))} />
            <span>
              <b>{m.title}</b>
              <small>{m.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>

      {sharing.access !== 'private' && link && (
        <div className="share-link">
          <label htmlFor="share-link">Ссылка</label>
          <div className="share-row">
            <input id="share-link" readOnly value={link} onFocus={(e) =>{  e.target.select(); }} />
            <button type="button" className="btn primary small" onClick={copy}>
              {copied ? 'Скопировано' : 'Копировать'}
            </button>
          </div>
          <p className="hint">
            Кто откроет ссылку, увидит презентацию у себя в разделе «Мои презентации». Изменения всех участников видны сразу.{' '}
            <button
              type="button"
              className="linkbtn"
              disabled={busy}
              onClick={() => {
                if (window.confirm('Выдать новую ссылку? Старая перестанет работать, и все, кто открыл её, потеряют доступ.')) {run(() => api.resetLink(projectId))}
              }}
            >
              Выдать новую ссылку
            </button>
          </p>
        </div>
      )}
      {error && <p className="alert">{error}</p>}
    </dialog>
  )
}
