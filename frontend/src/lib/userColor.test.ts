// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import { avatarStyle, userColor } from './userColor'

describe('userColor', () => {
  it('у одного участника всегда один цвет из палитры', () => {
    expect(userColor('u-anna')).toBe(userColor('u-anna'))
    expect(userColor('')).toBe('#0083c7')
    expect(userColor('a')).toBe('#2cb6b8')
  })

  it('разные участники получают разные цвета', () => {
    const colors = new Set(['u1', 'u2', 'u3', 'u4', 'u5', 'u6'].map(key => userColor(key)))
    expect(colors.size).toBeGreaterThan(3)
  })

  it('стиль аватара — один объект на участника', () => {
    expect(avatarStyle('u-anna')).toBe(avatarStyle('u-anna'))
    expect(avatarStyle('u-anna')).toEqual({ background: userColor('u-anna') })
  })
})
