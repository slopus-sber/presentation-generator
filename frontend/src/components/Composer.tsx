import { useCallback, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { ACCEPT, checkFiles, MAX_FILES, MAX_MB, useFileDrop } from './composerFiles'

// slides: 0 — «Авто» (число слайдов выбирает нейросеть), иначе — сколько ввёл пользователь.
export type ComposerValue = { prompt: string; files: File[]; slides: number; speaker: string }

// Лимиты как на сервере (длина поля prompt, число слайдов вместе с титульным и финальным).
const MAX_CHARS = 200_000
const MIN_SLIDES = 5
const MAX_SLIDES = 20
const SLIDES_DIGITS = 2

const slidesOk = (n: number) => n === 0 || (n >= MIN_SLIDES && n <= MAX_SLIDES)
const clampSlides = (n: number) => Math.min(MAX_SLIDES, Math.max(MIN_SLIDES, n))

const sizeLabel = (bytes: number) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} МБ` : `${Math.ceil(bytes / 1024)} КБ`)

type Props = { value: ComposerValue; onChange: (v: ComposerValue) => void; onSubmit: () => void; busy: boolean; error: string | null }

function FileRow({ file, index, busy, onRemove }: { file: File; index: number; busy: boolean; onRemove: (i: number) => void }) {
  const remove = useCallback(() => {
    onRemove(index)
  }, [onRemove, index])
  return (
    <li>
      <span className="ficon" aria-hidden="true" />
      <span className="fname">{file.name}</span>
      <span className="fsize">{sizeLabel(file.size)}</span>
      <button type="button" className="x" aria-label={`Убрать файл ${file.name}`} onClick={remove} disabled={busy}>
        ×
      </button>
    </li>
  )
}

function Files({ files, busy, onRemove }: { files: File[]; busy: boolean; onRemove: (i: number) => void }) {
  if (files.length === 0) {
    return null
  }
  return (
    <ul className="files">
      {files.map((f, i) => (
        <FileRow key={f.name + f.size} file={f} index={i} busy={busy} onRemove={onRemove} />
      ))}
    </ul>
  )
}

type PromptProps = { prompt: string; busy: boolean; onChange: (e: ChangeEvent<HTMLTextAreaElement>) => void; onSubmit: () => void }

// Ctrl+Enter (Cmd+Enter) отправляет форму.
function PromptField({ prompt, busy, onChange, onSubmit }: PromptProps) {
  const keyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        onSubmit()
      }
    },
    [onSubmit],
  )
  return (
    <>
      <label className="sr" htmlFor="composer-text">
        О чём презентация
      </label>
      <textarea
        id="composer-text"
        value={prompt}
        onChange={onChange}
        onKeyDown={keyDown}
        placeholder="Например: «Итоги учебного года для родительского собрания» — или вставьте текст доклада"
        rows={4}
        disabled={busy}
      />
    </>
  )
}

type SlidesProps = { slides: number; busy: boolean; onSlides: (n: number) => void }

// Число слайдов: «Авто» по умолчанию или своё число от 5 до 20.
function SlidesField({ slides, busy, onSlides }: SlidesProps) {
  const [text, setText] = useState(slides === 0 ? '' : String(slides))
  const auto = text === ''
  const chooseAuto = useCallback(() => {
    setText('')
    onSlides(0)
  }, [onSlides])
  const typed = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const digits = e.target.value.replaceAll(/\D/gu, '').slice(0, SLIDES_DIGITS)
      setText(digits)
      onSlides(digits === '' ? 0 : Number(digits))
    },
    [onSlides],
  )
  // Число вне пределов поправляем, когда человек закончил ввод.
  const blur = useCallback(() => {
    if (text !== '') {
      const n = clampSlides(Number(text))
      setText(String(n))
      onSlides(n)
    }
  }, [text, onSlides])
  return (
    <fieldset className="slides-field">
      <legend className="sr">Число слайдов</legend>
      <span aria-hidden="true">Слайдов</span>
      <div className="seg">
        <button type="button" className={auto ? 'on' : ''} aria-pressed={auto} onClick={chooseAuto} disabled={busy} title="Нейросеть сама выберет число слайдов по объёму материала">
          Авто
        </button>
        <input
          type="text"
          inputMode="numeric"
          className={auto ? '' : 'on'}
          value={text}
          onChange={typed}
          onBlur={blur}
          placeholder={`${String(MIN_SLIDES)}–${String(MAX_SLIDES)}`}
          aria-label={`Своё число слайдов, от ${String(MIN_SLIDES)} до ${String(MAX_SLIDES)}`}
          disabled={busy}
        />
      </div>
    </fieldset>
  )
}

type BarProps = { slides: number; busy: boolean; showSpeaker: boolean; onFiles: (list: FileList) => void; onSlides: (n: number) => void; onShowSpeaker: () => void }

function ComposerBar({ slides, busy, showSpeaker, onFiles, onSlides, onShowSpeaker }: BarProps) {
  const input = useRef<HTMLInputElement>(null)
  const pick = useCallback(() => {
    input.current?.click()
  }, [])
  const picked = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      if (e.target.files) {
        onFiles(e.target.files)
      }
      e.target.value = ''
    },
    [onFiles],
  )
  return (
    <div className="composer-bar">
      <button type="button" className="btn ghost" onClick={pick} disabled={busy}>
        <span className="clip" aria-hidden="true" /> Прикрепить файлы
      </button>
      <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={picked} />
      <SlidesField slides={slides} busy={busy} onSlides={onSlides} />
      {!showSpeaker && (
        <button type="button" className="linkbtn" onClick={onShowSpeaker} disabled={busy}>
          + Указать докладчика
        </button>
      )}
      <button className="btn primary send" type="submit" disabled={busy}>
        {busy ? 'Создаём…' : 'Создать'}
      </button>
    </div>
  )
}

type Hints = { emptyHint: boolean; slidesHint: boolean }

function alertText(fileError: string | null, error: string | null, { emptyHint, slidesHint }: Hints, value: ComposerValue) {
  const { prompt } = value
  if (fileError !== null) {
    return fileError
  }
  // Пока число набирается, не мешаем: подсказка — только при попытке отправить.
  if (slidesHint && !slidesOk(value.slides)) {
    return `Слайдов можно от ${String(MIN_SLIDES)} до ${String(MAX_SLIDES)}. Или нажмите «Авто» — нейросеть выберет сама.`
  }
  if (error !== null) {
    return error
  }
  if (prompt.length > MAX_CHARS) {
    return `Текст слишком длинный: ${prompt.length.toLocaleString('ru-RU')} символов из ${MAX_CHARS.toLocaleString('ru-RU')}. Сократите его или прикрепите доклад файлом.`
  }
  return emptyHint ? 'Напишите тему, вставьте текст доклада или прикрепите файл' : null
}

function useSetters(set: (patch: Partial<ComposerValue>) => void, files: File[]) {
  const removeFile = useCallback(
    (i: number) => {
      set({ files: files.filter((_, j) => j !== i) })
    },
    [set, files],
  )
  const setSpeaker = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      set({ speaker: e.target.value })
    },
    [set],
  )
  const setSlides = useCallback(
    (slides: number) => {
      set({ slides })
    },
    [set],
  )
  return { removeFile, setSpeaker, setSlides }
}

// Состояние формы: изменения значения, файлы, подсказка о пустом запросе, отправка.
function useComposer({ value, onChange, onSubmit, busy }: Props) {
  const [fileError, setFileError] = useState<string | null>(null)
  const [emptyHint, setEmptyHint] = useState(false)
  const [slidesHint, setSlidesHint] = useState(false)
  const set = useCallback(
    (patch: Partial<ComposerValue>) => {
      onChange({ ...value, ...patch })
    },
    [onChange, value],
  )
  const addFiles = useCallback(
    (list: FileList) => {
      if (busy) {
        return
      }
      const { ok, error } = checkFiles(list, value.files)
      setFileError(error)
      if (ok.length > 0) {
        set({ files: [...value.files, ...ok] })
        setEmptyHint(false)
      }
    },
    [busy, value.files, set],
  )
  const submit = useCallback(() => {
    if (value.prompt.trim() === '' && value.files.length === 0) {
      setEmptyHint(true)
    } else if (!slidesOk(value.slides)) {
      setSlidesHint(true)
    } else if (!busy && value.prompt.length <= MAX_CHARS) {
      onSubmit()
    }
  }, [value, busy, onSubmit])
  const setPrompt = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => {
      set({ prompt: e.target.value })
      setEmptyHint(false)
    },
    [set],
  )
  return { fileError, hints: { emptyHint, slidesHint }, addFiles, submit, setPrompt, ...useSetters(set, value.files) }
}

// Поле запроса на лендинге: тема одной фразой, текст доклада или файлы с пожеланиями.
export function Composer(props: Props) {
  const { value, busy, error } = props
  const { fileError, hints, addFiles, submit, setPrompt, removeFile, setSpeaker, setSlides } = useComposer(props)
  const form = useRef<HTMLFormElement>(null)
  const drag = useFileDrop(form, addFiles)
  const [showSpeaker, setShowSpeaker] = useState(value.speaker !== '')
  const formSubmit = useCallback(
    (e: { preventDefault: () => void }) => {
      e.preventDefault()
      submit()
    },
    [submit],
  )
  const openSpeaker = useCallback(() => {
    setShowSpeaker(true)
  }, [])
  const alert = alertText(fileError, error, hints, value)

  return (
    <form ref={form} className={`composer${drag ? ' over' : ''}`} onSubmit={formSubmit}>
      <PromptField prompt={value.prompt} busy={busy} onChange={setPrompt} onSubmit={submit} />
      <Files files={value.files} busy={busy} onRemove={removeFile} />
      {showSpeaker && (
        <label className="speaker">
          <span>Кто выступает</span>
          <input type="text" value={value.speaker} onChange={setSpeaker} placeholder="Например: А. С. Петрова, заместитель министра" maxLength={200} disabled={busy} />
        </label>
      )}
      <ComposerBar slides={value.slides} busy={busy} showSpeaker={showSpeaker} onFiles={addFiles} onSlides={setSlides} onShowSpeaker={openSpeaker} />
      {alert !== null && (
        <p className="alert" role="alert">
          {alert}
        </p>
      )}
      <p className="hint">
        Можно прикрепить до {MAX_FILES} файлов DOCX, PDF, PPTX или TXT, каждый до {MAX_MB} МБ. ФИО, телефоны и email скрываются до отправки в нейросеть.
      </p>
    </form>
  )
}
