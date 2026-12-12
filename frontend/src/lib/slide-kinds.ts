// Copyright (c) 2026 SLOPUS Team
import type { SlideKind } from '../api/types'

// Справочники видов слайдов: подписи, сколько пунктов, когда экспорт рисует вид, а не список.
// Зеркало composer.SPECS и render_pptx (MIN_ITEMS, MIXED, _numbers_ok).

export const KIND_LABEL: Record<SlideKind, string> = {
  title: 'Титульный',
  section: 'Раздел',
  bullets: 'Пункты',
  kpi: 'Ключевые цифры',
  statement: 'Крупная фраза',
  closing: 'Финальный',
  chart: 'Диаграмма',
  pie: 'Круговая диаграмма',
  progress: 'Доли в процентах',
  compare: 'Было → стало',
  timeline: 'Шкала времени',
  process: 'Схема этапов',
  cards: 'Смысловые блоки',
  focus: 'Главная цифра',
  columns: 'Текст в колонках',
  table: 'Таблица',
  line: 'График',
  checklist: 'Пункты с галочками',
  chevrons: 'Пункты со стрелками',
  blocks: 'Цифры и пояснения',
  insights: 'Диаграмма с выводами',
  quote: 'Цитата',
}

/**
 * Пункты слайда: сколько их может быть и как называть новый. Зеркало composer.SPECS;
 * у списка не больше 5 пунктов — по брендбуку (composer._BULLETS_MAX).
 */
const ADD_ITEM = 'Добавить пункт'

export const KIND_ITEMS: Partial<Record<SlideKind, { min: number; max: number; add: string }>> = {
  bullets: { min: 1, max: 5, add: ADD_ITEM },
  kpi: { min: 2, max: 4, add: 'Добавить цифру' },
  chart: { min: 2, max: 8, add: 'Добавить столбец' },
  pie: { min: 2, max: 6, add: 'Добавить часть' },
  progress: { min: 2, max: 5, add: 'Добавить долю' },
  compare: { min: 2, max: 2, add: 'Добавить значение' },
  timeline: { min: 3, max: 5, add: 'Добавить событие' },
  process: { min: 3, max: 4, add: 'Добавить этап' },
  cards: { min: 3, max: 6, add: 'Добавить блок' },
  focus: { min: 2, max: 5, add: 'Добавить пояснение' },
  columns: { min: 2, max: 3, add: 'Добавить колонку' },
  // первый пункт таблицы — шапка, строк данных 2–7
  table: { min: 3, max: 8, add: 'Добавить строку' },
  line: { min: 3, max: 12, add: 'Добавить точку' },
  checklist: { min: 2, max: 5, add: ADD_ITEM },
  chevrons: { min: 2, max: 4, add: ADD_ITEM },
  blocks: { min: 2, max: 7, add: 'Добавить блок' },
  insights: { min: 3, max: 9, add: ADD_ITEM },
  quote: { min: 1, max: 1, add: 'Добавить цитату' },
}

/** Виды, где пункты с цифрой рисуются, а пункты без цифры — пояснения рядом (render_pptx.MIXED). */
export const MIXED_KINDS: ReadonlySet<SlideKind> = new Set(['blocks', 'insights'])

// Сколько заполненных пунктов нужно, чтобы экспорт нарисовал вид, а не список (render_pptx.MIN_ITEMS).
export const EXPORT_MIN: Partial<Record<SlideKind, number>> = { chart: 2, pie: 2, progress: 1, compare: 2, timeline: 2, process: 2, cards: 1, focus: 1, kpi: 1, columns: 1, table: 2, line: 2, checklist: 1, chevrons: 1, blocks: 1, insights: 2, quote: 1 }

// Виды, где каждое значение рисуется числом (render_pptx._numbers_ok).
export const NUMBER_KINDS: ReadonlySet<SlideKind> = new Set(['chart', 'pie', 'progress', 'line', 'insights'])

// Виды, где все значения на одной оси: единица должна быть одна.
export const AXIS_KINDS: ReadonlySet<SlideKind> = new Set(['chart', 'line', 'insights'])
