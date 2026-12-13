// Copyright (c) 2026 SLOPUS Team
// 11–14 склоняются как 5–20: «11 цифр», «12 цифр».
const TEENS = { from: 11, to: 14 } as const

// Склонение по числу: plural(3, ['цифра', 'цифры', 'цифр']) → «цифры»
export function plural(count: number, forms: [string, string, string]): string {
  const lastDigit = count % 10
  const lastTwo = count % 100
  if (lastTwo >= TEENS.from && lastTwo <= TEENS.to) {
    return forms[2]
  }
  if (lastDigit === 1) {
    return forms[0]
  }
  if (lastDigit >= 2 && lastDigit <= 4) {
    return forms[1]
  }
  return forms[2]
}
