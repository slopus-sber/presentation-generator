// Copyright (c) 2026 SLOPUS Team
import type { AccessMode, AdminUser, ChatMessage, CheckReport, ExportFormat, Project, ProjectBrief, Role, Sharing, Target, User, YandexStatus } from './types'

const SOMETHING_WRONG = 'Что-то пошло не так. Обновите страницу и попробуйте ещё раз.'

const NO_CONTENT = 204
const UNAUTHORIZED = 401
const FORBIDDEN = 403
const NOT_FOUND = 404
const TOO_LARGE = 413
const SERVER_ERROR = 500

// Текст ошибки для пользователя: ApiError уже содержит понятное сообщение.
export function errorText(error: unknown, fallback = SOMETHING_WRONG): string {
  if (error instanceof Error) {
    return error.message
  }
  return fallback
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// Стандартные английские ответы FastAPI пользователю не показываем.
const isEnglish = (text: string): boolean => /^[\u0020-\u007E]*$/u.test(text)

function errorMessage(status: number, detail: unknown): string {
  if (typeof detail === 'string' && !isEnglish(detail)) {
    return detail
  }
  if (status === NOT_FOUND) {
    return 'Не найдено: возможно, её удалили или ссылка устарела'
  }
  if (typeof detail === 'string') {
    return SOMETHING_WRONG
  }
  if (status === TOO_LARGE) {
    return 'Файлы слишком большие. Прикрепите файлы поменьше или вставьте текст доклада в поле.'
  }
  if (Array.isArray(detail)) {
    return 'Проверьте заполнение полей: слишком длинный текст или неверное значение'
  }
  if (status >= SERVER_ERROR) {
    return 'Сервис временно недоступен. Попробуйте через минуту.'
  }
  if (status === UNAUTHORIZED || status === FORBIDDEN) {
    return 'Нет доступа. Войдите в аккаунт или попросите автора открыть доступ.'
  }
  return SOMETHING_WRONG
}

async function readBody(resp: Response): Promise<unknown> {
  if (resp.status === NO_CONTENT) {
    return undefined
  }
  try {
    return await resp.json()
  } catch {
    // пустой ответ
    return undefined
  }
}

function detailOf(body: unknown): unknown {
  if (typeof body === 'object' && body !== null && 'detail' in body) {
    return body.detail
  }
  return undefined
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let resp: Response
  try {
    resp = await fetch(`/api${path}`, { credentials: 'same-origin', ...init })
  } catch {
    throw new ApiError(0, 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.')
  }
  const body = await readBody(resp)
  if (!resp.ok) {
    throw new ApiError(resp.status, errorMessage(resp.status, detailOf(body)))
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- граница доверия API: форму ответа задаёт сервер, T описан в api ниже
  return body as T
}

const json = (data: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
})

export const api = {
  me: () => call<{ user: User | null }>('/me'),
  providers: () => call<string[]>('/auth/providers'),
  register: (email: string, password: string, name: string) =>
    call<{ user: User; moved: number }>('/auth/register', json({ email, password, name })),
  login: (email: string, password: string) => call<{ user: User; moved: number }>('/auth/login', json({ email, password })),
  logout: () => call<{ user: null }>('/auth/logout', { method: 'POST' }),

  projects: () => call<ProjectBrief[]>('/projects'),
  project: (id: string) => call<Project>(`/projects/${id}`),
  deleteProject: (id: string) => call<undefined>(`/projects/${id}`, { method: 'DELETE' }),
  createProject: (form: { prompt: string; slides: number; speaker: string; files: File[] }) => {
    const data = new FormData()
    data.set('prompt', form.prompt)
    data.set('slides', String(form.slides))
    data.set('speaker', form.speaker)
    for (const file of form.files) {
      data.append('files', file)
    }
    return call<ProjectBrief>('/projects', { method: 'POST', body: data })
  },
  setAccess: (id: string, access: AccessMode) =>
    call<Sharing>(`/projects/${id}/access`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access }) }),
  setCheck: (id: string, enabled: boolean) =>
    call<{ check: CheckReport }>(`/projects/${id}/check`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) }),
  resetLink: (id: string) => call<Sharing>(`/projects/${id}/access/reset`, { method: 'POST' }),
  openShared: (token: string) => call<{ id: string; role: Role }>(`/shared/${encodeURIComponent(token)}`, { method: 'POST' }),
  shareUrl: (token: string) => `${location.origin}/s/${token}`,
  sendMessage: (id: string, text: string, slide?: number, targets: Target[] = []) => call<ChatMessage>(`/projects/${id}/messages`, json({ text, slide, targets })),
  requestExport: (id: string, format: ExportFormat, destination: 'download' | 'yandex_disk' = 'download') =>
    call<{ ready: boolean; export_id?: string; run_id?: string }>(`/projects/${id}/exports`, json({ format, destination })),
  exportUrl: (exportId: string) => `/api/exports/${exportId}/file`,
  transcribe: (audio: Blob, name: string) => {
    const data = new FormData()
    data.set('audio', audio, name)
    return call<{ text: string }>('/speech', { method: 'POST', body: data })
  },

  yandexStatus: () => call<YandexStatus>('/integrations/yandex'),
  // Вход через Яндекс ID: полная навигация, после согласия Яндекс вернёт на next с ?yandex=connected|denied|error
  yandexLoginUrl: (next: string) => `/api/integrations/yandex/login?next=${encodeURIComponent(next)}`,
  yandexDisconnect: () => call<undefined>('/integrations/yandex', { method: 'DELETE' }),

  adminLogin: (login: string, password: string) => call<{ ok: boolean }>('/admin/login', json({ login, password })),
  adminLogout: () => call<{ ok: boolean }>('/admin/logout', { method: 'POST' }),
  adminUsers: () => call<AdminUser[]>('/admin/users'),
  adminBlock: (id: string) => call<AdminUser>(`/admin/users/${id}/block`, { method: 'POST' }),
  adminUnblock: (id: string) => call<AdminUser>(`/admin/users/${id}/unblock`, { method: 'POST' }),
}
