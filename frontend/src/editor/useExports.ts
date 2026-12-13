// Copyright (c) 2026 SLOPUS Team
import { useEffect, useMemo, type Dispatch } from 'react'
import { ApiError, api, errorText } from '../api/http'
import type { ExportFormat, ServerEvent } from '../api/types'
import type { Action } from './editorState'

// Дольше четырёх минут файл не собирается: событие о готовности потерялось.
const EXPORT_TIMEOUT_MS = 240_000
// Сервер отвечает 409 с текстом про Яндекс, когда вход через Яндекс устарел.
const HTTP_CONFLICT = 409

type ExportEvent = Extract<ServerEvent, { t: 'export' }>
type DiskEvent = Extract<ServerEvent, { t: 'disk' }>

function download(exportId: string) {
  const link = document.createElement('a')
  link.href = api.exportUrl(exportId)
  link.download = ''
  document.body.append(link)
  link.click()
  link.remove()
}

// Вход через Яндекс ID с возвратом в проект и сохранением на Диск.
const diskLoginUrl = (projectId: string) => api.yandexLoginUrl(`/p/${projectId}?then=disk`)

function loginToDisk(projectId: string) {
  globalThis.location.assign(diskLoginUrl(projectId))
}

function diskNotice(event: DiskEvent, projectId: string): Action {
  if (event.ok) {
    const notice = `Сохранено на Яндекс Диск: «${event.name ?? ''}»`
    if (event.url === undefined || event.url === '') {
      return { type: 'notice', notice }
    }
    return { notice, type: 'notice', link: { href: event.url, label: 'Открыть в Яндекс Документах', external: true } }
  }
  if (event.reconnect === true) {
    return { type: 'notice', notice: event.error ?? 'Подключите Яндекс Диск заново.', link: { href: diskLoginUrl(projectId), label: 'Подключить заново' } }
  }
  return { type: 'notice', notice: event.error ?? 'Не получилось сохранить на Яндекс Диск.' }
}

// Сборка файла идёт в фоне: ждём события export (или disk для Яндекс Диска) по WebSocket.
// Методы — стрелочные поля: их можно передавать в обработчики как есть.
class ExportTracker {
  private readonly projectId: string
  private readonly dispatch: Dispatch<Action>
  private format: ExportFormat | null = null
  private disk = false
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(projectId: string, dispatch: Dispatch<Action>) {
    this.projectId = projectId
    this.dispatch = dispatch
  }

  dispose = () => {
    clearTimeout(this.timer)
  }

  private stop(notice?: string) {
    this.format = null
    clearTimeout(this.timer)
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
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (this.format === format) {
        this.stop('Файл готовится дольше обычного. Попробуйте скачать ещё раз через минуту.')
      }
    }, EXPORT_TIMEOUT_MS)
  }

  // Сохранение на Диск тоже не держит кнопку вечно, если событие disk потерялось.
  private waitDisk() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (this.disk) {
        this.disk = false
        this.stop('Сохранение на Яндекс Диск идёт дольше обычного. Проверьте папку приложения на Диске через минуту.')
      }
    }, EXPORT_TIMEOUT_MS)
  }

  onExport = (event: ExportEvent) => {
    const format = this.format
    if (format === null || (event.format !== undefined && event.format !== null && event.format !== format)) {
      return
    }
    if (event.ok && event.export_id !== undefined && event.export_id !== '') {
      this.finish(event.export_id)
    } else {
      // Текст сервера уже готов для пользователя и сам говорит, что не получилось.
      this.stop(event.error ?? 'Не получилось подготовить файл. Попробуйте ещё раз.')
    }
  }

  onDisk = (event: DiskEvent) => {
    if (!this.disk) {
      return
    }
    this.disk = false
    clearTimeout(this.timer)
    this.dispatch({ type: 'exporting', value: null })
    this.dispatch(diskNotice(event, this.projectId))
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
        const reply = await api.requestExport(this.projectId, format)
        if (reply.ready && reply.export_id !== undefined && this.format === format) {
          this.finish(reply.export_id)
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
        const reply = await api.requestExport(this.projectId, format)
        if (reply.ready && reply.export_id !== undefined && reply.export_id !== '') {
          this.dispatch({ type: 'exporting', value: null })
          download(reply.export_id)
        } else {
          this.wait(format)
        }
      } catch (exportError) {
        this.dispatch({ type: 'exporting', value: null })
        this.dispatch({ type: 'notice', notice: errorText(exportError) })
      }
    })()
  }

  // PPTX — в папку приложения на Яндекс Диске; без подключённого Диска — сначала вход через Яндекс ID.
  exportToDisk = () => {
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
          loginToDisk(this.projectId)
          return
        }
        this.disk = true
        this.waitDisk()
        await api.requestExport(this.projectId, 'pptx', 'yandex_disk')
      } catch (diskError) {
        this.disk = false
        clearTimeout(this.timer)
        if (diskError instanceof ApiError && diskError.status === HTTP_CONFLICT && diskError.message.includes('Яндекс')) {
          loginToDisk(this.projectId)
          return
        }
        this.dispatch({ type: 'exporting', value: null })
        this.dispatch({ type: 'notice', notice: errorText(diskError) })
      }
    })()
  }
}

export function useExports(projectId: string, dispatch: Dispatch<Action>) {
  const tracker = useMemo(() => new ExportTracker(projectId, dispatch), [projectId, dispatch])
  useEffect(() => tracker.dispose, [tracker])
  return tracker
}
