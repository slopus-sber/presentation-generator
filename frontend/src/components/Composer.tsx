import { useCallback, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { joinText, useVoice, voiceSupported, type Voice } from '../lib/useVoice'
import { ACCEPT, checkFiles, MAX_FILES, MAX_MB, useFileDrop } from './composerFiles'
import { SlidesPicker } from './SlidesPicker'
import { MAX_SLIDES, MIN_SLIDES, slidesOk } from './slidesLimits'
import { VoiceButton } from './VoiceButton'

// slides: 0 — «Авто» (число слайдов выбирает нейросеть), иначе — сколько ввёл пользователь.
export type ComposerValue = { prompt: string; files: File[]; slides: number; speaker: string }

// Лимит как на сервере (длина поля prompt).
const MAX_CHARS = 200_000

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

type BarProps = { slides: number; busy: boolean; showSpeaker: boolean; voice: Voice | null; onFiles: (list: FileList) => void; onSlides: (n: number) => void; onShowSpeaker: () => void }

function ComposerBar({ slides, busy, showSpeaker, voice, onFiles, onSlides, onShowSpeaker }: BarProps) {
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
      <SlidesPicker slides={slides} busy={busy} onChange={onSlides} />
      {!showSpeaker && (
        <button type="button" className="linkbtn" onClick={onShowSpeaker} disabled={busy}>
          + Указать докладчика
        </button>
      )}
      <div className="composer-actions">
        {voice && <VoiceButton state={voice.state} disabled={busy} onToggle={voice.toggle} />}
        <button className="btn primary send" type="submit" disabled={busy}>
          {busy ? 'Создаём…' : 'Создать'}
        </button>
      </div>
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
    return `Слайдов можно от ${String(MIN_SLIDES)} до ${String(MAX_SLIDES)}. Или выберите «Автоматически».`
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

// Надиктованный текст дописывается в поле запроса.
function useDictation(set: (patch: Partial<ComposerValue>) => void, prompt: string, setEmptyHint: (v: boolean) => void) {
  const dictate = useCallback(
    (text: string) => {
      set({ prompt: joinText(prompt, text) })
      setEmptyHint(false)
    },
    [set, prompt, setEmptyHint],
  )
  return useVoice(dictate)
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
  const voice = useDictation(set, value.prompt, setEmptyHint)
  const submit = useCallback(() => {
    // Пока запись не распознана, не отправляем: надиктованное ещё не в поле.
    if (voice.state !== 'idle') {
      return
    }
    if (value.prompt.trim() === '' && value.files.length === 0) {
      setEmptyHint(true)
    } else if (!slidesOk(value.slides)) {
      setSlidesHint(true)
    } else if (!busy && value.prompt.length <= MAX_CHARS) {
      onSubmit()
    }
  }, [value, busy, onSubmit, voice.state])
  const setPrompt = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => {
      set({ prompt: e.target.value })
      setEmptyHint(false)
    },
    [set],
  )
  return { fileError, hints: { emptyHint, slidesHint }, addFiles, submit, setPrompt, voice, ...useSetters(set, value.files) }
}

// Поле запроса на лендинге: тема одной фразой, текст доклада или файлы с пожеланиями.
export function Composer(props: Props) {
  const { value, busy, error } = props
  const { fileError, hints, addFiles, submit, setPrompt, voice, removeFile, setSpeaker, setSlides } = useComposer(props)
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
  const alert = alertText(fileError ?? voice.error, error, hints, value)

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
      <ComposerBar slides={value.slides} busy={busy} showSpeaker={showSpeaker} voice={voiceSupported() ? voice : null} onFiles={addFiles} onSlides={setSlides} onShowSpeaker={openSpeaker} />
      {alert !== null && (
        <p className="alert" role="alert">
          {alert}
        </p>
      )}
      <p className="hint">
        Можно прикрепить до {MAX_FILES} файлов: документы Word, PDF, презентации PowerPoint или текстовые файлы, каждый до {MAX_MB} МБ.
      </p>
    </form>
  )
}
