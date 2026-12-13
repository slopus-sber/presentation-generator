// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/http'
import { joinText, MAX_SECONDS, useVoice, voiceSupported } from './useVoice'

/** Запись без микрофона: stop() отдаёт один кусок и событие stop. */
class FakeRecorder extends EventTarget {
  static last: FakeRecorder | undefined
  state = 'inactive'
  mimeType = 'audio/ogg;codecs=opus'
  constructor() {
    super()
    FakeRecorder.last = this
  }
  start() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['звук']) }))
    this.dispatchEvent(new Event('stop'))
  }
}

const track = { stop: vi.fn<() => void>() }
const stream = { getTracks: () => [track] }
const getUserMedia = vi.fn<() => Promise<typeof stream>>()

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

/** Нажать на микрофон и дождаться, пока браузер и сервер ответят. */
async function press(voice: { current: { toggle: () => void } }) {
  act(() => {
    voice.current.toggle()
  })
  await flush()
}

beforeEach(() => {
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  getUserMedia.mockResolvedValue(stream)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  track.stop.mockClear()
})

describe('useVoice: вспомогательное', () => {
  it('joinText дописывает через пробел', () => {
    expect(joinText('', 'да')).toBe('да')
    expect(joinText('Итоги ', 'года')).toBe('Итоги года')
    expect(joinText('Итоги', 'года')).toBe('Итоги года')
  })

  it('voiceSupported: нет записи или микрофона (страница не по https) — нет', () => {
    expect(voiceSupported()).toBe(true)
    Reflect.deleteProperty(navigator, 'mediaDevices')
    expect(voiceSupported()).toBe(false)
  })
})

describe('useVoice: запись', () => {
  it('запись → остановка → распознанный текст, микрофон выключен', async () => {
    const transcribe = vi.spyOn(api, 'transcribe').mockResolvedValue({ text: 'пять школ' })
    const onText = vi.fn<(text: string) => void>()
    const { result } = renderHook(() => useVoice(onText))
    act(() => {
      result.current.toggle()
    })
    await flush()
    expect(result.current.state).toBe('recording')
    act(() => {
      result.current.toggle()
    })
    await flush()
    expect(transcribe).toHaveBeenCalledWith(expect.any(Blob), 'voice.ogg')
    expect(onText).toHaveBeenCalledWith('пять школ')
    expect(track.stop).toHaveBeenCalled()
    expect(result.current.state).toBe('idle')
  })

  it('пустое распознавание и отказ сервера — понятная ошибка', async () => {
    const transcribe = vi.spyOn(api, 'transcribe').mockResolvedValueOnce({ text: '' }).mockRejectedValueOnce(new Error('Сервис недоступен'))
    const { result } = renderHook(() => useVoice(vi.fn<(text: string) => void>()))
    await press(result)
    await press(result)
    expect(result.current.error).toMatch(/Не удалось разобрать речь/u)
    await press(result)
    await press(result)
    expect(result.current.error).toMatch(/Сервис недоступен/u)
    expect(transcribe).toHaveBeenCalledTimes(2)
  })

})

describe('useVoice: микрофон и пределы', () => {
  it('нет доступа к микрофону или микрофона нет', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('', 'NotAllowedError')).mockRejectedValueOnce(new DOMException('', 'NotFoundError'))
    const { result } = renderHook(() => useVoice(vi.fn<(text: string) => void>()))
    act(() => {
      result.current.toggle()
    })
    await flush()
    expect(result.current.error).toMatch(/Нет доступа к микрофону/u)
    act(() => {
      result.current.toggle()
    })
    await flush()
    expect(result.current.error).toMatch(/Микрофон не найден/u)
    expect(result.current.state).toBe('idle')
  })

  it('запись останавливается сама после MAX_SECONDS; закрытие — без отправки', async () => {
    vi.useFakeTimers()
    const transcribe = vi.spyOn(api, 'transcribe').mockResolvedValue({ text: 'долго' })
    const { result, unmount } = renderHook(() => useVoice(vi.fn<(text: string) => void>()))
    act(() => {
      result.current.toggle()
    })
    await flush()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAX_SECONDS * 1000 + 500)
    })
    expect(transcribe).toHaveBeenCalledTimes(1)
    act(() => {
      result.current.toggle()
    })
    await flush()
    unmount()
    expect(FakeRecorder.last?.state).toBe('inactive')
    expect(transcribe).toHaveBeenCalledTimes(1)
  })
})
