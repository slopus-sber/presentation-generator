// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, api } from '../api/http'
import type { YandexStatus } from '../api/types'
import type { Action } from './editorState'
import { useExports } from './useExports'

const READY = { ready: true, export_id: 'e1' }
const QUEUED = { ready: false, run_id: 'r1' }
const CONNECTED: YandexStatus = { available: true, connected: true, login: 'anna' }
const FOUR_MINUTES = 240_000

function tracker() {
  const dispatch = vi.fn<(action: Action) => void>()
  const { result } = renderHook(() => useExports('p1', dispatch))
  return { dispatch, exports: result.current }
}

// Дать отработать промисам внутри обработчиков.
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

const notices = (dispatch: ReturnType<typeof tracker>['dispatch']) =>
  dispatch.mock.calls.map(([action]) => action).filter(action => action.type === 'notice')

let clicked: string[] = []

beforeEach(() => {
  vi.useFakeTimers()
  clicked = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function record(this: HTMLAnchorElement) {
    clicked.push(this.getAttribute('href') ?? '')
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useExports: скачивание', () => {
  it('готовый файл скачивается сразу', async () => {
    vi.spyOn(api, 'requestExport').mockResolvedValue(READY)
    const { dispatch, exports } = tracker()
    exports.exportDeck('pdf')
    await settle()
    expect(dispatch).toHaveBeenCalledWith({ type: 'exporting', value: 'pdf' })
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'exporting', value: null })
    expect(clicked).toEqual(['/api/exports/e1/file'])
  })

  it('файл в сборке: ждём событие нужного формата', async () => {
    vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { exports } = tracker()
    exports.exportDeck('pptx')
    await settle()
    exports.onExport({ t: 'export', ok: true, export_id: 'e2', format: 'pdf' })
    expect(clicked).toEqual([])
    exports.onExport({ t: 'export', ok: true, export_id: 'e2', format: 'pptx' })
    expect(clicked).toEqual(['/api/exports/e2/file'])
  })

  it('сборка не удалась: текст сервера', async () => {
    vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { dispatch, exports } = tracker()
    exports.exportDeck('pptx')
    await settle()
    exports.onExport({ t: 'export', ok: false, error: 'Не получилось собрать файл' })
    expect(notices(dispatch)).toEqual([{ type: 'notice', notice: 'Не получилось собрать файл' }])
  })

  it('событие потерялось: через четыре минуты кнопка освобождается', async () => {
    vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { dispatch, exports } = tracker()
    exports.exportDeck('pptx')
    await settle()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOUR_MINUTES)
    })
    expect(notices(dispatch)[0]?.notice).toContain('дольше обычного')
  })

})

describe('useExports: переподключение', () => {
  it('после переподключения спрашивает ещё раз и скачивает готовый', async () => {
    const request = vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { exports } = tracker()
    exports.exportDeck('docx')
    await settle()
    request.mockResolvedValue(READY)
    exports.onReconnect()
    await settle()
    expect(clicked).toEqual(['/api/exports/e1/file'])
  })
})

describe('useExports: сбои скачивания', () => {
  it('ошибка запроса — уведомление', async () => {
    vi.spyOn(api, 'requestExport').mockRejectedValue(new ApiError(500, 'Сервис временно недоступен'))
    const { dispatch, exports } = tracker()
    exports.exportDeck('pdf')
    await settle()
    expect(notices(dispatch)).toEqual([{ type: 'notice', notice: 'Сервис временно недоступен' }])
  })

  it('падение сборки освобождает кнопку', async () => {
    vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { dispatch, exports } = tracker()
    exports.exportDeck('pdf')
    await settle()
    exports.onRunError()
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'exporting', value: null })
  })
})

describe('useExports: Яндекс Диск', () => {
  it('сохраняет и показывает ссылку на файл', async () => {
    vi.spyOn(api, 'yandexStatus').mockResolvedValue(CONNECTED)
    const request = vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { dispatch, exports } = tracker()
    exports.exportToDisk()
    await settle()
    expect(request).toHaveBeenCalledWith('p1', 'pptx', 'yandex_disk')
    exports.onDisk({ t: 'disk', ok: true, name: 'Итоги.pptx', url: 'https://disk.yandex.ru/x' })
    expect(notices(dispatch)).toEqual([
      { type: 'notice', notice: 'Сохранено на Яндекс Диск: «Итоги.pptx»', link: { href: 'https://disk.yandex.ru/x', label: 'Открыть в Яндекс Документах', external: true } },
    ])
  })

  it('без ссылки — только текст; повторное событие не дублирует уведомление', async () => {
    vi.spyOn(api, 'yandexStatus').mockResolvedValue(CONNECTED)
    vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { dispatch, exports } = tracker()
    exports.exportToDisk()
    await settle()
    exports.onDisk({ t: 'disk', ok: true, name: 'Итоги.pptx' })
    exports.onDisk({ t: 'disk', ok: true, name: 'Итоги.pptx' })
    expect(notices(dispatch)).toEqual([{ type: 'notice', notice: 'Сохранено на Яндекс Диск: «Итоги.pptx»' }])
  })

})

describe('useExports: сбои Яндекс Диска', () => {
  it('вход устарел — предлагает подключить заново', async () => {
    vi.spyOn(api, 'yandexStatus').mockResolvedValue(CONNECTED)
    vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { dispatch, exports } = tracker()
    exports.exportToDisk()
    await settle()
    exports.onDisk({ t: 'disk', ok: false, reconnect: true })
    expect(notices(dispatch)[0]).toMatchObject({ notice: 'Подключите Яндекс Диск заново.', link: { label: 'Подключить заново' } })
  })

  it('событие потерялось: через четыре минуты кнопка освобождается', async () => {
    vi.spyOn(api, 'yandexStatus').mockResolvedValue(CONNECTED)
    vi.spyOn(api, 'requestExport').mockResolvedValue(QUEUED)
    const { dispatch, exports } = tracker()
    exports.exportToDisk()
    await settle()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOUR_MINUTES)
    })
    expect(notices(dispatch).at(-1)?.notice).toContain('дольше обычного')
    exports.onDisk({ t: 'disk', ok: true, name: 'поздно.pptx' })
    expect(notices(dispatch)).toHaveLength(1)
  })

  it('Диск не настроен на сервере — объясняет и не уводит со страницы', async () => {
    vi.spyOn(api, 'yandexStatus').mockResolvedValue({ ...CONNECTED, available: false, connected: false })
    const { dispatch, exports } = tracker()
    exports.exportToDisk()
    await settle()
    expect(notices(dispatch)[0]?.notice).toContain('не настроено')
  })

  it('ошибка сервера — уведомление', async () => {
    vi.spyOn(api, 'yandexStatus').mockRejectedValue(new ApiError(502, 'Сервис временно недоступен'))
    const { dispatch, exports } = tracker()
    exports.exportToDisk()
    await settle()
    expect(notices(dispatch)).toEqual([{ type: 'notice', notice: 'Сервис временно недоступен' }])
  })
})
