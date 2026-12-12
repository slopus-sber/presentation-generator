// Copyright (c) 2026 SLOPUS Team
// Пределы числа слайдов, как на сервере (pg_api.routes): вместе с титульным и финальным.
// 0 — «Автоматически»: число выбирает нейросеть.
export const MIN_SLIDES = 5
export const MAX_SLIDES = 20

export const slidesOk = (n: number) => n === 0 || (n >= MIN_SLIDES && n <= MAX_SLIDES)
export const clampSlides = (n: number) => Math.min(MAX_SLIDES, Math.max(MIN_SLIDES, n))
