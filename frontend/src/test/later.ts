// Copyright (c) 2026 SLOPUS Team
// Ответ, который приходит, когда тест его отпустит: видно состояние «запрос идёт».
export function later<T>(value: T) {
  const handle: { release?: () => void } = {}
  const promise = new Promise<T>(resolve => {
    handle.release = () => {
      resolve(value)
    }
  })
  return { promise, release: () => handle.release?.() }
}
