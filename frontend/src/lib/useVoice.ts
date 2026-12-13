// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorText } from '../api/http'

export type VoiceState = 'idle' | 'recording' | 'sending'
export interface Voice {
  state: VoiceState
  error: string | null
  toggle: () => void
}

// Дольше — запись останавливается сама: длинную речь надёжнее распознавать частями.
export const MAX_SECONDS = 300

// Без микрофона в браузере (или на странице не по https) кнопку не показываем.
// На странице не по https mediaDevices нет вовсе, хотя по типам он есть всегда.
export const voiceSupported = () => typeof MediaRecorder !== 'undefined' && 'mediaDevices' in navigator && typeof navigator.mediaDevices.getUserMedia === 'function'

// Надиктованное дописывается к набранному через пробел.
export function joinText(current: string, add: string): string {
  if (current === '' || /\s$/u.test(current)) {
    return current + add
  }
  return `${current} ${add}`
}

const micError = (failure: unknown) => {
  let name = ''
  if (failure instanceof DOMException) {
    name = failure.name
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Нет доступа к микрофону. Разрешите его в настройках браузера — значок слева от адреса сайта — и нажмите на микрофон ещё раз.'
  }
  if (name === 'NotFoundError') {
    return 'Микрофон не найден. Подключите микрофон и попробуйте ещё раз.'
  }
  return 'Не получилось включить микрофон. Закройте программы, которые могут его занимать, и попробуйте ещё раз.'
}

// Расширение имени файла по типу записи: Chrome пишет webm, Safari — mp4.
const fileName = (mime: string) => `voice.${/^audio\/(\w+)/u.exec(mime)?.[1] ?? 'webm'}`

const release = (stream: MediaStream) => {
  for (const track of stream.getTracks()) {
    track.stop()
  }
}

// Как часто обновляется счётчик секунд записи.
const TICK_MS = 250
const SECOND_MS = 1000

// Секунды с момента since; null — запись не идёт.
function useSeconds(since: number | null) {
  const [now, setNow] = useState(0)
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    if (since !== null) {
      timer = setInterval(() => {
        setNow(Date.now())
      }, TICK_MS)
    }
    return () => {
      clearInterval(timer)
    }
  }, [since])
  if (since === null) {
    return 0
  }
  return Math.max(0, Math.floor((now - since) / SECOND_MS))
}

function useTranscribe(onText: (text: string) => void) {
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(onText)
  useEffect(() => {
    latest.current = onText
  })
  const send = useCallback((blob: Blob) => {
    setSending(true)
    void (async () => {
      try {
        const { text } = await api.transcribe(blob, fileName(blob.type))
        if (text === '') {
          setError('Не удалось разобрать речь. Говорите чуть громче или ближе к микрофону и попробуйте ещё раз.')
        } else {
          latest.current(text)
        }
      } catch (sendError) {
        setError(errorText(sendError))
      }
      setSending(false)
    })()
  }, [])
  return { sending, error, setError, send }
}

// Запускает запись потока; onStop получает готовую запись, микрофон к этому моменту выключен.
function record(stream: MediaStream, onStop: (rec: MediaRecorder, blob: Blob) => void) {
  const rec = new MediaRecorder(stream)
  const chunks: Blob[] = []
  rec.addEventListener('dataavailable', event => {
    chunks.push(event.data)
  })
  rec.addEventListener('stop', () => {
    release(stream)
    onStop(rec, new Blob(chunks, { type: rec.mimeType }))
  })
  rec.start()
  return rec
}

// Запись с микрофона; по остановке готовая запись уходит в onBlob.
function useRecorder(onBlob: (blob: Blob) => void, onError: (text: string | null) => void) {
  const [since, setSince] = useState<number | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const opening = useRef(false)
  const alive = useRef(true)
  const start = useCallback(async () => {
    if (opening.current || recorder.current !== null) {
      return
    }
    onError(null)
    opening.current = true
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((openError: unknown) => {
      onError(micError(openError))
    })
    opening.current = false
    if (!stream || !alive.current) {
      // Страницу закрыли, пока браузер спрашивал разрешение: микрофон не оставляем включённым.
      if (stream) {
        release(stream)
      }
      return
    }
    recorder.current = record(stream, (rec, blob) => {
      // Компонент закрыли во время записи — отправлять некуда.
      if (recorder.current === rec) {
        recorder.current = null
        setSince(null)
        onBlob(blob)
      }
    })
    setSince(Date.now())
  }, [onBlob, onError])
  const stop = useCallback(() => {
    if (recorder.current?.state === 'recording') {
      recorder.current.stop()
    }
  }, [])
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      const rec = recorder.current
      recorder.current = null
      rec?.stop()
    }
  }, [])
  return { since, start, stop }
}

function voiceState(since: number | null, sending: boolean): VoiceState {
  if (since !== null) {
    return 'recording'
  }
  if (sending) {
    return 'sending'
  }
  return 'idle'
}

// Голосовой ввод: запись с микрофона, распознавание на сервере, текст — в onText.
export function useVoice(onText: (text: string) => void): Voice {
  const { sending, error, setError, send } = useTranscribe(onText)
  const { since, start, stop } = useRecorder(send, setError)
  const seconds = useSeconds(since)
  useEffect(() => {
    if (seconds >= MAX_SECONDS) {
      stop()
    }
  }, [seconds, stop])
  const state = voiceState(since, sending)
  // Пока запись распознаётся, нажатие ничего не делает.
  const toggle = useCallback(() => {
    if (state === 'recording') {
      stop()
      return
    }
    if (state === 'idle') {
      void start()
    }
  }, [state, start, stop])
  return { state, error, toggle }
}
