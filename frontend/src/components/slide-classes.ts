// Copyright (c) 2026 SLOPUS Team
// Общие мелочи вёрстки визуальных видов слайда.

/** Классы элемента: включённые части через пробел. */
export const classes = (...parts: (string | false)[]) => parts.filter(Boolean).join(' ')

// Наименьшая видимая высота столбца — чтобы нулевое значение не пропадало совсем.
const MIN_BAR = 0.02

/** Высота столбца в долях самого высокого. */
export function barHeight(value: number, top: number): number {
  if (top <= 0) {
    return 0
  }
  return Math.max(MIN_BAR, value / top)
}
