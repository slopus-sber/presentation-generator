// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import { plural } from './plural'
import { avatarStyle, userColor } from './userColor'

const FORMS: [string, string, string] = ['цифра', 'цифры', 'цифр']

describe('plural', () => {
  it.each([
    [1, 'цифра'],
    [21, 'цифра'],
    [101, 'цифра'],
    [2, 'цифры'],
    [4, 'цифры'],
    [22, 'цифры'],
    [0, 'цифр'],
    [5, 'цифр'],
    [11, 'цифр'],
    [12, 'цифр'],
    [14, 'цифр'],
    [111, 'цифр'],
    [112, 'цифр'],
  ])('%i → %s', (n, form) => {
    expect(plural(n, FORMS)).toBe(form)
  })
})

describe('userColor', () => {
  it('один ключ — один цвет', () => {
    expect(userColor('alice')).toBe(userColor('alice'))
  })

  it('цвет из палитры', () => {
    for (const key of ['', 'a', 'bob', 'Пользователь', '😀']) {
      expect(userColor(key)).toMatch(/^#[0-9a-f]{6}$/u)
    }
  })

  it('разные ключи дают разные цвета хотя бы иногда', () => {
    const colors = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((k) => userColor(k)))
    expect(colors.size).toBeGreaterThan(1)
  })

  it('avatarStyle возвращает один и тот же объект для ключа', () => {
    const first = avatarStyle('carol')
    expect(avatarStyle('carol')).toBe(first)
    expect(first.background).toBe(userColor('carol'))
  })
})
