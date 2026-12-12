// Copyright (c) 2026 SLOPUS Team
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Deck, RunInfo, Slide } from '../api/types'
import { editFrame, planCost, planEdit, type EditFrame, type EditStep } from './editReveal'
import { reducedMotion } from './liveReveal'

// Показ правки ассистента печатью (editReveal.ts): запускается, когда приходит его правка.
// Документ уже новый, показ — только картинка: любая другая правка документа или переход
// на другой слайд показ прекращает.

// Шагов печати в секунду; длинная правка укладывается примерно в TARGET_SECONDS.
const BASE_CPS = 60
const TARGET_SECONDS = 10
const FRAME_MS = 33
const MAX_STEP_SECONDS = 1

type AiChange = { at: number; before: Deck } | null

const presenting = () => document.querySelector('dialog.slideshow[open]') !== null

function useBudget(plan: EditStep[] | null, onEnd: () => void) {
  // Бюджет помнит, к какому показу он относится: новый показ начинается с нуля.
  const [budget, setBudget] = useState<{ plan: EditStep[] | null; value: number }>({ plan: null, value: 0 })
  const endRef = useRef(onEnd)
  useLayoutEffect(() => {
    endRef.current = onEnd
  })
  useEffect(() => {
    if (plan === null) {
      return () => null
    }
    const total = planCost(plan)
    const speed = Math.max(BASE_CPS, total / TARGET_SECONDS)
    let value = 0
    let last = performance.now()
    // Таймер, а не requestAnimationFrame: в фоновой вкладке rAF не тикает.
    const timer = window.setInterval(() => {
      const now = performance.now()
      const dt = Math.min(MAX_STEP_SECONDS, (now - last) / 1000)
      last = now
      // Вкладку скрыли — показ никто не видит: заканчиваем.
      value = document.hidden ? total : value + speed * dt
      if (value >= total) {
        endRef.current()
        return
      }
      setBudget({ plan, value: Math.floor(value) })
    }, FRAME_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [plan])
  return budget.plan === plan ? budget.value : 0
}

export function useEditReveal(aiChange: AiChange, deck: Deck | null) {
  const [plan, setPlan] = useState<EditStep[] | null>(null)
  const shownDeck = useRef<Deck | null>(null)
  const deckRef = useRef(deck)
  useLayoutEffect(() => {
    deckRef.current = deck
  })
  const at = aiChange?.at
  const before = aiChange?.before
  useEffect(() => {
    const after = deckRef.current
    if (at === undefined || !before || !after || reducedMotion() || document.hidden || presenting()) {
      return
    }
    const steps = planEdit(before, after)
    shownDeck.current = after
    setPlan(steps.length > 0 ? steps : null)
  }, [at, before])
  // Документ поменялся ещё раз (отмена, ручная правка, соавтор) — показывать уже нечего.
  useEffect(() => {
    if (deck !== shownDeck.current) {
      setPlan(null)
    }
  }, [deck])
  const skip = useCallback(() => {
    setPlan(null)
  }, [])
  const budget = useBudget(plan, skip)
  const frame: EditFrame | null = plan ? editFrame(plan, budget) : null
  return { frame, skip }
}

export type EditReveal = ReturnType<typeof useEditReveal>

type AgentState = { aiChange: AiChange; deck: Deck | null; run: RunInfo | null }

/** Ассистент на сцене: думает над правкой или показывает её; редактор открывает показываемый слайд. */
export function useAgentView({ aiChange, deck, run }: AgentState, slides: Slide[], setCurrent: (i: number) => void) {
  const { frame, skip } = useEditReveal(aiChange, deck)
  const slideId = frame?.slideId
  useEffect(() => {
    const i = slideId === undefined ? -1 : slides.findIndex((s) => s.id === slideId)
    if (i >= 0) {
      setCurrent(i)
    }
  }, [slideId, slides, setCurrent])
  const thinking = run?.kind === 'edit' && frame === null
  const select = useCallback(
    (i: number) => {
      skip()
      setCurrent(i)
    },
    [skip, setCurrent],
  )
  return useMemo(() => ({ frame, thinking, skip, select }), [frame, thinking, skip, select])
}
