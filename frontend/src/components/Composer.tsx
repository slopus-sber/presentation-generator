// Copyright (c) 2026 SLOPUS Team
import { useCallback, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { joinText, useVoice, voiceSupported, type Voice } from '../lib/useVoice'
import { AttachedFiles } from './AttachedFiles'
import { ACCEPT, checkFiles, useFileDrop } from './composerFiles'
import { classes } from './slide-classes'
import { SlidesPicker } from './SlidesPicker'
import { MAX_SLIDES, MIN_SLIDES, slidesOk } from './slidesLimits'
import { VoiceButton } from './VoiceButton'

// slides: 0 — «Авто» (число слайдов выбирает нейросеть), иначе — сколько ввёл пользователь.
export interface ComposerValue {
  prompt: string
  files: File[]
  slides: number
  speaker: string
}

// Лимит как на сервере (длина поля prompt).
const MAX_CHARS = 200_000

interface Properties {
  value: ComposerValue
  onChange: (value: ComposerValue) => void
  onSubmit: () => void
  busy: boolean
  error: string | null
}

interface PromptProperties {
  prompt: string
  busy: boolean
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void
  onSubmit: () => void
}

// Ctrl+Enter (Cmd+Enter) отправляет форму.
function PromptField({ prompt, busy, onChange, onSubmit }: Readonly<PromptProperties>) {
  const keyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        onSubmit()
      }
    },
    [onSubmit],
  )
  return (
    <>
      <label className="composer-label" htmlFor="composer-text">
        О чём презентация?
      </label>
      <textarea
        id="composer-text"
        value={prompt}
        onChange={onChange}
        onKeyDown={keyDown}
        placeholder="Напишите тему одной фразой или вставьте текст доклада"
        rows={3}
        disabled={busy}
      />
    </>
  )
}

interface BarProperties {
  slides: number
  busy: boolean
  showSpeaker: boolean
  voice: Voice | undefined
  onFiles: (list: FileList) => void
  onSlides: (count: number) => void
  onShowSpeaker: () => void
}

function ComposerBar({ slides, busy, showSpeaker, voice, onFiles, onSlides, onShowSpeaker }: Readonly<BarProperties>) {
  const input = useRef<HTMLInputElement>(null)
  const pick = useCallback(() => {
    input.current?.click()
  }, [])
  const picked = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (event.target.files) {
        onFiles(event.target.files)
      }
      event.target.value = ''
    },
    [onFiles],
  )
  return (
    <div className="composer-bar">
      <button type="button" className="btn ghost" aria-label="Прикрепить файлы" onClick={pick} disabled={busy}>
        <span className="clip" aria-hidden="true" />
        <span>Прикрепить<span className="file-word"> файлы</span></span>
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
        <button className="btn primary send" aria-label={busy ? 'Создаём…' : 'Создать презентацию'} type="submit" disabled={busy}>
          {busy && 'Создаём…'}
          {!busy && 'Создать'}
        </button>
      </div>
    </div>
  )
}

interface Hints {
  emptyHint: boolean
  slidesHint: boolean
}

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
  if (emptyHint) {
    return 'Напишите тему, вставьте текст доклада или прикрепите файл'
  }
  return null
}

function useSetters(set: (patch: Partial<ComposerValue>) => void, files: File[]) {
  const removeFile = useCallback(
    (index: number) => {
      set({ files: files.filter((_, other) => other !== index) })
    },
    [set, files],
  )
  const setSpeaker = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      set({ speaker: event.target.value })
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
function useComposer({ value, onChange, onSubmit, busy }: Readonly<Properties>) {
  const [fileError, setFileError] = useState<string | null>(null)
  const [emptyHint, setEmptyHint] = useState(false)
  const [slidesHint, setSlidesHint] = useState(false)
  const set = useCallback((patch: Partial<ComposerValue>) => { onChange({ ...value, ...patch }) }, [onChange, value])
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
      return
    }
    if (!slidesOk(value.slides)) {
      setSlidesHint(true)
      return
    }
    if (!busy && value.prompt.length <= MAX_CHARS) {
      onSubmit()
    }
  }, [value, busy, onSubmit, voice.state])
  const setPrompt = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      set({ prompt: event.target.value })
      setEmptyHint(false)
    },
    [set],
  )
  return { fileError, hints: { emptyHint, slidesHint }, addFiles, submit, setPrompt, voice, ...useSetters(set, value.files) }
}

// Кнопка микрофона — только там, где браузер умеет записывать звук.
function supportedVoice(voice: Voice): Voice | undefined {
  if (voiceSupported()) {
    return voice
  }
  return undefined
}

// Поле запроса на лендинге: тема одной фразой, текст доклада или файлы с пожеланиями.
export function Composer(properties: Readonly<Properties>) {
  const { value, busy, error } = properties
  const { fileError, hints, addFiles, submit, setPrompt, voice, removeFile, setSpeaker, setSlides } = useComposer(properties)
  const form = useRef<HTMLFormElement>(null)
  const drag = useFileDrop(form, addFiles)
  const [showSpeaker, setShowSpeaker] = useState(value.speaker !== '')
  const formSubmit = useCallback(
    (event: { preventDefault: () => void }) => {
      event.preventDefault()
      submit()
    },
    [submit],
  )
  const openSpeaker = useCallback(() => {
    setShowSpeaker(true)
  }, [])
  const alert = alertText(fileError ?? voice.error, error, hints, value)

  return (
    <form ref={form} className={classes('composer', drag && 'over')} onSubmit={formSubmit}>
      <PromptField prompt={value.prompt} busy={busy} onChange={setPrompt} onSubmit={submit} />
      <AttachedFiles files={value.files} busy={busy} onRemove={removeFile} />
      {showSpeaker && (
        <label className="speaker">
          <span>Кто выступает</span>
          <input type="text" value={value.speaker} onChange={setSpeaker} placeholder="Например: А. С. Петрова, заместитель министра" maxLength={200} disabled={busy} />
        </label>
      )}
      <ComposerBar slides={value.slides} busy={busy} showSpeaker={showSpeaker} voice={supportedVoice(voice)} onFiles={addFiles} onSlides={setSlides} onShowSpeaker={openSpeaker} />
      {alert !== null && (
        <p className="alert" role="alert">
          {alert}
        </p>
      )}
    </form>
  )
}
