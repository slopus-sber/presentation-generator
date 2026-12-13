// Copyright (c) 2026 SLOPUS Team
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api, ApiError, errorText } from './http'

function answer(status: number, body?: unknown): Response {
  if (body === undefined) {
    return new Response(undefined, { status })
  }
  return Response.json(body, { status })
}

function replies(response: Response) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function rejection(request: Promise<unknown>): Promise<ApiError> {
  const result = await request.catch((error: unknown) => error)
  if (!(result instanceof ApiError)) {
    throw new TypeError('ожидалась ApiError')
  }
  return result
}

function failure(status: number, body?: unknown): Promise<ApiError> {
  replies(answer(status, body))
  return rejection(api.projects())
}

async function message(status: number, body?: unknown): Promise<string> {
  const error = await failure(status, body)
  return error.message
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('errorText', () => {
  it('берёт текст ошибки, иначе запасной', () => {
    expect(errorText(new Error('понятно'))).toBe('понятно')
    expect(errorText('строка', 'запасной')).toBe('запасной')
    expect(errorText(42)).toContain('Что-то пошло не так')
  })
})

describe('api: ответы сервера', () => {
  it('отдаёт тело успешного ответа и шлёт запрос с куками', async () => {
    const fetchMock = replies(answer(200, [{ id: 'p1' }]))
    await expect(api.projects()).resolves.toEqual([{ id: 'p1' }])
    expect(fetchMock).toHaveBeenCalledWith('/api/projects', { credentials: 'same-origin' })
  })

  it('204 и пустое тело дают undefined', async () => {
    replies(answer(204))
    await expect(api.deleteProject('p1')).resolves.toBeUndefined()
    replies(new Response('', { status: 200 }))
    await expect(api.yandexDisconnect()).resolves.toBeUndefined()
  })

  it('нет связи с сервером', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')))
    const error = await rejection(api.me())
    expect(error.status).toBe(0)
    expect(error.message).toContain('Нет связи')
  })
})

describe('api: текст ошибки', () => {
  it('русский detail показывает как есть, английский — нет', async () => {
    expect(await message(400, { detail: 'Неверный пароль' })).toBe('Неверный пароль')
    expect(await message(400, { detail: 'Bad Request' })).toContain('Что-то пошло не так')
  })

  it('коды ответа переводит в понятный текст', async () => {
    expect(await message(404, { detail: 'Not Found' })).toContain('Не найдено')
    expect(await message(413)).toContain('слишком большие')
    expect(await message(422, { detail: [{ loc: ['body'] }] })).toContain('Проверьте заполнение')
    expect(await message(502)).toContain('временно недоступен')
    expect(await message(401)).toContain('Нет доступа')
    expect(await message(403)).toContain('Нет доступа')
    expect(await message(409)).toContain('Что-то пошло не так')
  })

  it('сохраняет код ответа', async () => {
    const error = await failure(403)
    expect(error.status).toBe(403)
  })
})

describe('api: запросы', () => {
  it('новый проект уходит формой со всеми файлами', async () => {
    const fetchMock = replies(answer(200, { id: 'p1' }))
    const files = [new File(['a'], 'a.txt'), new File(['b'], 'b.docx')]
    await api.createProject({ prompt: 'доклад', slides: 8, speaker: 'Иванов', files })
    const body = fetchMock.mock.calls[0]?.[1]?.body
    if (!(body instanceof FormData)) {
      throw new TypeError('ожидалась форма')
    }
    expect(body.get('slides')).toBe('8')
    expect(body.getAll('files').map(file => (file instanceof File ? file.name : ''))).toEqual(['a.txt', 'b.docx'])
  })

  it('ссылки собираются без запроса к серверу', () => {
    expect(api.exportUrl('e1')).toBe('/api/exports/e1/file')
    expect(api.yandexLoginUrl('/p/1?x=1')).toBe('/api/integrations/yandex/login?next=%2Fp%2F1%3Fx%3D1')
    expect(api.shareUrl('t1')).toBe(`${location.origin}/s/t1`)
  })
})
