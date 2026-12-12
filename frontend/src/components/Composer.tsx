import { useEffect, useRef, useState, type DragEvent } from 'react'

export type ComposerValue = { prompt: string; files: File[]; slides: number; speaker: string }

const ACCEPT = '.docx,.pdf,.pptx,.txt,.md'
const MAX_MB = 30
// Лимиты как на сервере (pg_api.routes.MAX_FILES и длина поля prompt)
const MAX_FILES = 10
const MAX_CHARS = 200_000
const SLIDES = [6, 8, 10, 12, 15]

const sizeLabel = (bytes: number) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} МБ` : `${Math.ceil(bytes / 1024)} КБ`)

type Props = { value: ComposerValue; onChange: (v: ComposerValue) => void; onSubmit: () => void; busy: boolean; error: string | null }

// Поле запроса на лендинге: тема одной фразой, текст доклада или файлы с пожеланиями.
export function Composer({ value, onChange, onSubmit, busy, error }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [showSpeaker, setShowSpeaker] = useState(!!value.speaker)
  const [emptyHint, setEmptyHint] = useState(false)
  const set = (patch: Partial<ComposerValue>) =>{  onChange({ ...value, ...patch }); }
  const empty = !value.prompt.trim() && value.files.length === 0
  const tooLong = value.prompt.length > MAX_CHARS

  // Файл, брошенный мимо формы, браузер открыл бы вместо страницы — и введённый текст пропал бы
  useEffect(() => {
    const stop = (e: globalThis.DragEvent) => {
      e.preventDefault()
    }
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => {
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
    }
  }, [])

  const addFiles = (list: FileList | null) => {
    if (!list) {
      return
    }
    const ok: File[] = []
    const bad: string[] = []
    for (const f of Array.from(list)) {
      const ext = f.name.slice(f.name.lastIndexOf('.')).toLowerCase()
      if (!ACCEPT.split(',').includes(ext)) {
        bad.push(`«${f.name}»: такой формат пока не читаем`)
      }
      else if (f.size > MAX_MB * 1024 * 1024) {
        bad.push(`«${f.name}» больше ${MAX_MB} МБ`)
      }
      else if (!value.files.some((x) => x.name === f.name && x.size === f.size)) {
        ok.push(f)
      }
    }
    const room = MAX_FILES - value.files.length
    if (ok.length > room) {
      bad.push(`можно прикрепить не больше ${MAX_FILES} файлов`)
      ok.splice(Math.max(0, room))
    }
    setFileError(bad.length > 0 ? bad.join('; ') : null)
    if (ok.length > 0) {
      set({ files: [...value.files, ...ok] })
      setEmptyHint(false)
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDrag(false)
    if (!busy) {
      addFiles(e.dataTransfer.files)
    }
  }

  return (
    <form
      className={`composer${drag ? ' over' : ''}`}
      onSubmit={(e) => {
        e.preventDefault()
        if (empty) {
          setEmptyHint(true)
        }
        else if (!busy && !tooLong) {
          onSubmit()
        }
      }}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDrag(false)
        }
      }}
      onDrop={onDrop}
    >
      <label className="sr" htmlFor="composer-text">
        О чём презентация
      </label>
      <textarea
        id="composer-text"
        value={value.prompt}
        onChange={(e) => {
          set({ prompt: e.target.value })
          setEmptyHint(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            if (empty) {
              setEmptyHint(true)
            }
            else if (!busy && !tooLong) {
              onSubmit()
            }
          }
        }}
        placeholder="Например: «Итоги учебного года для родительского собрания» — или вставьте текст доклада"
        rows={4}
        disabled={busy}
      />

      {value.files.length > 0 && (
        <ul className="files">
          {value.files.map((f, i) => (
            <li key={f.name + f.size}>
              <span className="ficon" aria-hidden="true" />
              <span className="fname">{f.name}</span>
              <span className="fsize">{sizeLabel(f.size)}</span>
              <button type="button" className="x" aria-label={`Убрать файл ${f.name}`} onClick={() =>{  set({ files: value.files.filter((_, j) => j !== i) }); }} disabled={busy}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {showSpeaker && (
        <label className="speaker">
          <span>Кто выступает</span>
          <input type="text" value={value.speaker} onChange={(e) =>{  set({ speaker: e.target.value }); }} placeholder="Например: А. С. Петрова, заместитель министра" maxLength={200} disabled={busy} />
        </label>
      )}

      <div className="composer-bar">
        <button type="button" className="btn ghost" onClick={() => input.current?.click()} disabled={busy}>
          <span className="clip" aria-hidden="true" /> Прикрепить файлы
        </button>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <label className="select">
          <span>Слайдов</span>
          <select value={value.slides} onChange={(e) =>{  set({ slides: Number(e.target.value) }); }} disabled={busy}>
            {SLIDES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {!showSpeaker && (
          <button type="button" className="linkbtn" onClick={() =>{  setShowSpeaker(true); }} disabled={busy}>
            + Указать докладчика
          </button>
        )}
        <button className="btn primary send" type="submit" disabled={busy}>
          {busy ? 'Создаём…' : 'Создать'}
        </button>
      </div>
      {(fileError || error || emptyHint || tooLong) && (
        <p className="alert" role="alert">
          {fileError ||
            error ||
            (tooLong
              ? `Текст слишком длинный: ${value.prompt.length.toLocaleString('ru-RU')} символов из ${MAX_CHARS.toLocaleString('ru-RU')}. Сократите его или прикрепите доклад файлом.`
              : 'Напишите тему, вставьте текст доклада или прикрепите файл')}
        </p>
      )}
      <p className="hint">
        Можно прикрепить до {MAX_FILES} файлов DOCX, PDF, PPTX или TXT, каждый до {MAX_MB} МБ. ФИО, телефоны и email скрываются до отправки в нейросеть.
      </p>
    </form>
  )
}
