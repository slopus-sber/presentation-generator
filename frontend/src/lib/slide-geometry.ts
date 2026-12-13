// Copyright (c) 2026 SLOPUS Team
// Числа макета для расчёта кеглей на слайде (slideTypography.ts): повторяют render_pptx.py.
// Сантиметры переводятся в пункты через cm() там, где используются; кегли — в пунктах.

// Рамка заголовка слайда.
export const TITLE = { width: 738.619, height: 104.375, widthPad: 0.5, heightPad: 0.26, start: 44, min: 24 }
export const BULLETS = { few: 3, startFew: 28, startMany: 24, indent: 1.3, gap: 0.5, bottom: 0.3 }
export const COLUMNS = { max: 3, gap: 1.4, headHeight: 2.8, headFew: 26, headMany: 24, bodyFew: 24, bodyMany: 22, bodyTop: 0.82, headGap: 0.5, bottom: 0.4 }
export const KPI = {
  gap: 0.8, inset: 1, few: 3, longChars: 8, valueHeight: 2.6, valueMin: 20,
  longFew: 32, longMany: 26, shortFew: 44, shortMany: 34,
  pad: 1.4, labelGap: 6, minCard: 7.5, bottom: 0.5, lift: 1,
}
export const CARDS = {
  square: 4, perRow: 3, maxHeight: 8, badge: 1.3, headHeight: 1.5, headStart: 22, bodyWithHead: 18, bodyAlone: 20,
  oneRow: { pad: 0.6, gap: 0.8, badgeGap: 0.4 },
  manyRows: { pad: 0.45, gap: 0.5, badgeGap: 0.2 },
}
export const STEPS = { inset: 1, headHeight: 2.4, headStart: 22 }
export const TABLE = { minShare: 0.22, maxShare: 0.4, cellPad: 0.6, minRow: 1.25, maxRow: 1.7, rowPad: 0.4, start: 22 }
export const MARKED = { maxRow: 3.2, inset: 2, headShare: 0.45, bodyShare: 0.5, headStart: 24, bodyStart: 20 }
export const BLOCKS = { valueShare: 0.38, valuePad: 1.2, gap: 0.8, notesPad: 1.6, heightShare: 0.5, headStart: 40, headMin: 24, body: 20, point: 24 }
export const QUOTE = { width: 27.5, height: 9, start: 36, min: 24, body: 20, titleWidth: 26.1, titleHeight: 3, titleStart: 32, titleMin: 24 }
export const AXIS = { insightsHead: 20, point: 20 }
export const CHART = { manyBars: 5, labelPt: 20 }
export const PROGRESS = { valueWidth: 5, valueHeight: 2, valueStart: 32, valueMin: 20, labelPad: 5.6, maxRow: 3, rowPad: 1.45, labelStart: 20 }
export const TIMELINE = { gap: 0.5, headShare: 0.42, headPad: 0.9, headStart: 28, headMin: 18, bodyShare: 0.58, bodyPad: 1, bodyStart: 20 }
export const FOCUS = {
  width: 9.5, valueShare: 0.55, textShare: 0.45, pad: 1, valueStart: 72, valueMin: 32, textStart: 22,
  pointsFrom: 1, pointsTo: 5, pointsMax: 4, pointsPad: 13.6, pointPad: 0.3, pointStart: 22,
}
export const COMPARE = { gap: 3.6, inset: 1.8, valueHeight: 3.6, valueStart: 60, valueMin: 28, textHeight: 3.3, textStart: 22 }
