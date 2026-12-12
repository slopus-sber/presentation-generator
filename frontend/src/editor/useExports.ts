// Copyright (c) 2026 SLOPUS Team
import { useEffect, useMemo, type Dispatch } from 'react'
import { ApiError, api, errorText } from '../api/http'
import type { ExportFormat, ServerEvent } from '../api/types'
import type { Action } from './editorState'

const EXPORT_TIMEOUT_MS = 4 * 60_000

type ExportEvent = Extract<ServerEvent, { t: 'export' }>
type DiskEvent = Extract<ServerEvent, { t: 'disk' }>

function download(exportId: string) {
  const a = document.createElement('a')
  a.href = api.exportUrl(exportId)
  a.download = ''
  document.body.append(a)
  a.click()
  a.remove()
}

function diskNotice(e: DiskEvent, projectId: string): Action {
  if (e.ok) {
    const link = e.url === undefined || e.url === '' ? undefined : { href: e.url, label: 'Открыть в Яндекс Документах', external: true }
    return { type: 'notice', notice: `Сохранено на Яндекс Диск: «${e.name ?? ''}»`, link }
  }
  if (e.reconnect === true) {
    return { type: 'notice', notice: e.error ?? 'Подключите Яндекс Диск заново.', link: { href: api.yandexLoginUrl(`/p/${projectId}?then=disk`), label: 'Подключить заново' } }
  }
  return { type: 'notice', notice: e.error ?? 'Не получилось сохранить на Яндекс Диск.' }
}

// Сборка файла идёт в фоне: ждём события export (или disk для Яндекс Диска) по WebSocket.
// Методы — стрелочные поля: их можно передавать в обработчики как есть.
class ExportTracker {
  private readonly projectId: string
  private readonly dispatch: Dispatch<Action>
  private format: ExportFormat | null = null
  private disk = false
  private timer: number | undefined

  constructor(projectId: string, dispatch: Dispatch<Action>) {
    this.projectId = projectId
    this.dispatch = dispatch
  }

  dispose = () => {
    window.clearTimeout(this.timer)
  }

  private stop(notice?: string) {
    this.format = null
    window.clearTimeout(this.timer)
    this.dispatch({ type: 'exporting', value: null })
    if (notice !== undefined) {
      this.dispatch({ type: 'notice', notice })
    }
  }

  private finish(exportId: string) {
    this.stop()
    download(exportId)
  }

  // Сборка не должна блокировать кнопку навсегда, если событие о готовности потерялось.
  private wait(format: ExportFormat) {
    this.format = format
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      if (this.format === format) {
        this.stop('Файл готовится дольше обычного. Попробуйте скачать ещё раз через минуту.')
      }
    }, EXPORT_TIMEOUT_MS)
  }

  onExport = (e: ExportEvent) => {
    const format = this.format
    if (format === null || (e.format !== undefined && e.format !== null && e.format !== format)) {
      return
    }
    if (e.ok && e.export_id !== undefined && e.export_id !== '') {
      this.finish(e.export_id)
    } else {
      // Текст сервера уже готов для пользователя и сам говорит, что не получилось.
      this.stop(e.error ?? 'Не получилось подготовить файл. Попробуйте ещё раз.')
    }
  }

  onDisk = (e: DiskEvent) => {
    if (!this.disk) {
      return
    }
    this.disk = false
    this.dispatch({ type: 'exporting', value: null })
    this.dispatch(diskNotice(e, this.projectId))
  }

  // Сборка упала до события export: кнопку не держим, если не ждём Диск.
  onRunError = () => {
    if (!this.disk) {
      this.stop()
    }
  }

  // После переподключения событие о готовом файле могло потеряться — спрашиваем ещё раз.
  onReconnect = () => {
    const format = this.format
    if (format === null) {
      return
    }
    void (async () => {
      try {
        const res = await api.requestExport(this.projectId, format)
        if (res.ready && res.export_id !== undefined && this.format === format) {
          this.finish(res.export_id)
        }
      } catch {
        // Нет связи — дождёмся события export или таймаута.
      }
    })()
  }

  exportDeck = (format: ExportFormat) => {
    void (async () => {
      this.dispatch({ type: 'exporting', value: format })
      try {
        const res = await api.requestExport(this.projectId, format)
        if (res.ready && res.export_id !== undefined && res.export_id !== '') {
          this.dispatch({ type: 'exporting', value: null })
          download(res.export_id)
        } else {
          this.wait(format)
        }
      } catch (e) {
        this.dispatch({ type: 'exporting', value: null })
        this.dispatch({ type: 'notice', notice: errorText(e) })
      }
    })()
  }

  // PPTX — в папку приложения на Яндекс Диске; без подключённого Диска — сначала вход через Яндекс ID.
  exportToDisk = () => {
    const login = () => {
      window.location.assign(api.yandexLoginUrl(`/p/${this.projectId}?then=disk`))
    }
    void (async () => {
      this.dispatch({ type: 'exporting', value: 'disk' })
      try {
        const status = await api.yandexStatus()
        if (!status.available) {
          this.dispatch({ type: 'exporting', value: null })
          this.dispatch({ type: 'notice', notice: 'Сохранение на Яндекс Диск не настроено на сервере. Пока можно скачать PowerPoint.' })
          return
        }
        if (!status.connected) {
          login()
          return
        }
        this.disk = true
        await api.requestExport(this.projectId, 'pptx', 'yandex_disk')
      } catch (e) {
        this.disk = false
        if (e instanceof ApiError && e.status === 409 && e.message.includes('Яндекс')) {
          login()
          return
        }
        this.dispatch({ type: 'exporting', value: null })
        this.dispatch({ type: 'notice', notice: errorText(e) })
      }
    })()
  }
}

export function useExports(projectId: string, dispatch: Dispatch<Action>) {
  const tracker = useMemo(() => new ExportTracker(projectId, dispatch), [projectId, dispatch])
  useEffect(() => tracker.dispose, [tracker])
  return tracker
}
