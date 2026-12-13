// Copyright (c) 2026 SLOPUS Team
import { describe, expect, it } from 'vitest'

import { plural } from './plural'

const FORMS: [string, string, string] = ['цифра', 'цифры', 'цифр']

describe('plural', () => {
  it.each([
    [1, 'цифра'],
    [21, 'цифра'],
    [101, 'цифра'],
    [2, 'цифры'],
    [4, 'цифры'],
    [34, 'цифры'],
    [0, 'цифр'],
    [5, 'цифр'],
    [11, 'цифр'],
    [12, 'цифр'],
    [14, 'цифр'],
    [111, 'цифр'],
    [112, 'цифр'],
    [20, 'цифр'],
  ])('%i → %s', (count, form) => {
    expect(plural(count, FORMS)).toBe(form)
  })
})
