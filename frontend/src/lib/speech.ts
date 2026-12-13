// Copyright (c) 2026 SLOPUS Team
import type { Slide } from '../api/types'
import { plain } from './ops'

// Хронометраж выступления по заметкам докладчика.
// Доклад читают спокойно и разборчиво: около 110 слов в минуту (обычная речь — 120–150,
// выступление с цифрами перед залом — медленнее). Число произносится несколькими словами:
// «21 430» — «двадцать одна тысяча четыреста тридцать», поэтому считаем его по цифрам.
// На смену слайда и паузу перед следующей мыслью — ещё 2 секунды.

export const WORDS_PER_MINUTE = 110
export const SLIDE_PAUSE_SECONDS = 2
// Время слайда показываем с точностью до 5 секунд: точнее речь не предсказать.
const ROUND_SECONDS = 5

// Число вместе с разделителями разрядов и дробной частью: 21 430, 78,4, 2024/25.
const NUMBER = /\d(?:[\d\u00A0\u202F ]*\d)?(?:[.,/]\d+)?/gu
const WORD = /\p{L}+(?:[-'’]\p{L}+)*/gu

/** Сколько слов прозвучит при чтении текста вслух. */
export function spokenWords(text: string): number {
  let count = 0
  const words = text.replaceAll(NUMBER, number => {
    // Каждая значащая цифра — примерно одно слово, ноль не произносится («2005» — три слова).
    count += Math.max(1, number.replaceAll(/[^1-9]/gu, '').length)
    return ' '
  })
  return count + (words.match(WORD)?.length ?? 0)
}

/** Время чтения текста вслух, в секундах. */
export function speechSeconds(text: string): number {
  return (spokenWords(text) * 60) / WORDS_PER_MINUTE
}

/** Время на слайд: заметки вслух и смена слайда, с округлением вверх до 5 секунд. */
export function slideSeconds(notes: string): number {
  return Math.ceil((speechSeconds(notes) + SLIDE_PAUSE_SECONDS) / ROUND_SECONDS) * ROUND_SECONDS
}

// Как Slide.speaker_notes в pg_core. До ручной правки текст следует за заголовком.
export function speakerNotes(slide: Slide): string {
  if (slide.notes.trim() !== '') {
    return slide.notes
  }
  const title = plain(slide.title).trim().replaceAll(/\s+/gu, ' ')
  if (slide.kind === 'title' && title === '') {
    return 'Добрый день! Начнём наше выступление.'
  }
  if (slide.kind === 'title') {
    return `Добрый день! Тема моего выступления — «${title}».`
  }
  if (slide.kind === 'closing' || /^спасибо за внимание[.!]*$/iu.test(title)) {
    return 'Спасибо за внимание! С удовольствием отвечу на ваши вопросы.'
  }
  return ''
}

/** Время всего выступления: сумма времени слайдов. */
export function deckSeconds(slides: Slide[]): number {
  return slides.reduce((sum, slide) => sum + slideSeconds(speakerNotes(slide)), 0)
}

/** «≈ 45 с», «≈ 1 мин 20 с», «≈ 12 мин». */
export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  if (minutes === 0) {
    return `≈ ${String(rest)} с`
  }
  if (rest === 0) {
    return `≈ ${String(minutes)} мин`
  }
  return `≈ ${String(minutes)} мин ${String(rest)} с`
}
