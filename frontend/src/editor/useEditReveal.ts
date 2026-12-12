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

/** Показ правки сейчас уместен: анимации не отключены, вкладка видна, не идёт слайд-шоу. */
const canReveal = () => !reducedMotion() && !document.hidden && !presenting()

/** Непустой список или undefined: пустой план показывать нечего. */
function nonEmpty<T>(list: T[]): T[] | undefined {
  if (list.length === 0) {
    return undefined
  }
  return list
}

const noCleanup = () => {
  // Показа нет: таймер не заведён, убирать нечего.
}

function useBudget(plan: EditStep[] | undefined, onEnd: () => void) {
  // Бюджет помнит, к какому показу он относится: новый показ начинается с нуля.
  const [budget, setBudget] = useState<{ plan: EditStep[] | undefined; value: number }>({ plan: undefined, value: 0 })
  const endReference = useRef(onEnd)
  useLayoutEffect(() => {
    endReference.current = onEnd
  })
  useEffect(() => {
    if (plan === undefined) {
      return noCleanup
    }
    const total = planCost(plan)
    const speed = Math.max(BASE_CPS, total / TARGET_SECONDS)
    let value = 0
    let last = performance.now()
    // Таймер, а не requestAnimationFrame: в фоновой вкладке rAF не тикает.
    const timer = globalThis.setInterval(() => {
      const now = performance.now()
      const dt = Math.min(MAX_STEP_SECONDS, (now - last) / 1000)
      last = now
      value += speed * dt
      // Вкладку скрыли — показ никто не видит: заканчиваем.
      if (document.hidden || value >= total) {
        endReference.current()
        return
      }
      setBudget({ plan, value: Math.floor(value) })
    }, FRAME_MS)
    return () => {
      globalThis.clearInterval(timer)
    }
  }, [plan])
  if (budget.plan !== plan) {
    return 0
  }
  return budget.value
}

export function useEditReveal(aiChange: AiChange, deck: Deck | null) {
  const [plan, setPlan] = useState<EditStep[] | undefined>()
  const shownDeck = useRef<Deck | null | undefined>(undefined)
  const deckReference = useRef(deck)
  useLayoutEffect(() => {
    deckReference.current = deck
  })
  const at = aiChange?.at
  const before = aiChange?.before
  useEffect(() => {
    const after = deckReference.current
    if (at === undefined || !before || !after || !canReveal()) {
      return
    }
    const steps = planEdit(before, after)
    shownDeck.current = after
    setPlan(nonEmpty(steps))
  }, [at, before])
  // Документ поменялся ещё раз (отмена, ручная правка, соавтор) — показывать уже нечего.
  useEffect(() => {
    if (deck !== shownDeck.current) {
      setPlan(undefined)
    }
  }, [deck])
  const skip = useCallback(() => {
    setPlan(undefined)
  }, [])
  const budget = useBudget(plan, skip)
  const frame: EditFrame | undefined = plan && editFrame(plan, budget)
  return { frame, skip }
}

export type EditReveal = ReturnType<typeof useEditReveal>

interface AgentState { aiChange: AiChange; deck: Deck | null; run: RunInfo | null }

/** Ассистент на сцене: думает над правкой или показывает её; редактор открывает показываемый слайд. */
export function useAgentView({ aiChange, deck, run }: AgentState, slides: Slide[], setCurrent: (index: number) => void) {
  const { frame, skip } = useEditReveal(aiChange, deck)
  const slideId = frame?.slideId
  useEffect(() => {
    const index = slides.findIndex(s => s.id === slideId)
    if (slideId !== undefined && index !== -1) {
      setCurrent(index)
    }
  }, [slideId, slides, setCurrent])
  const thinking = run?.kind === 'edit' && frame === undefined
  const select = useCallback(
    (index: number) => {
      skip()
      setCurrent(index)
    },
    [skip, setCurrent],
  )
  return useMemo(() => ({ frame, thinking, skip, select }), [frame, thinking, skip, select])
}
