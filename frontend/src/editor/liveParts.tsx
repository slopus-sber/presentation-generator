// Copyright (c) 2026 SLOPUS Team
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Slide } from '../api/types'
import { classes } from '../components/slide-classes'
import { CARET } from './liveReveal'

// Части живой генерации: курсор ассистента и заготовка слайда.

// Куда «смотрит» курсор, пока модель думает (доли ширины и высоты слайда).
const WANDER: [number, number][] = [
  [0.2, 0.36],
  [0.62, 0.42],
  [0.34, 0.6],
  [0.74, 0.7],
  [0.46, 0.28],
]
const WANDER_MS = 1700

// Место невидимого знака CARET внутри рамки: там сейчас печатается текст.
function caretRect(frame: HTMLElement): DOMRect | null {
  const walker = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(CARET) ?? -1
    if (at >= 0) {
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      const rect = range.getBoundingClientRect()
      if (rect.height === 0) {
        return null
      }
      return rect
    }
  }
  return null
}

// Где стоит курсор в рамке: у печатаемого текста или в точке блуждания step.
function cursorSpot(frame: HTMLElement, typing: boolean, step: number): { x: number; y: number; rect: DOMRect | null } {
  const box = frame.getBoundingClientRect()
  if (typing) {
    const rect = caretRect(frame)
    if (rect !== null) {
      return { rect, x: rect.left - box.left, y: rect.top - box.top }
    }
  }
  const [fx, fy] = WANDER[step % WANDER.length] ?? [0.5, 0.5]
  return { x: fx * box.width, y: fy * box.height, rect: null }
}

// Курсор ассистента: у печатаемого текста или блуждает по заготовке, пока модель думает.
// Положение пишется прямо в стиль элемента: это измерение DOM после отрисовки, а не состояние React.
export function AgentCursor({ frame, typing, label }: Readonly<{ frame: RefObject<HTMLDivElement | null>; typing: boolean; label: string }>) {
  const cursor = useRef<HTMLDivElement | null>(null)
  const [step, setStep] = useState(0)
  useEffect(() => {
    // Пока печатает, курсор стоит у текста: блуждать незачем.
    const timer = setInterval(() => {
      if (!typing) {
        setStep(current => current + 1)
      }
    }, WANDER_MS)
    return () => {
      clearInterval(timer)
    }
  }, [typing])
  useLayoutEffect(() => {
    const pointer = cursor.current
    // Курсор лежит внутри рамки: при первом показе ref рамки ещё пуст — берём родителя.
    const element = frame.current ?? pointer?.parentElement
    if (!element || !pointer) {
      return
    }
    const { x, y, rect } = cursorSpot(element, typing, step)
    pointer.classList.toggle('typing', rect !== null)
    pointer.style.setProperty('--h', `${String(rect?.height ?? 0)}px`)
    pointer.style.transform = `translate(${String(x)}px, ${String(y)}px)`
  })
  return (
    <div ref={cursor} className="agent-cursor" aria-hidden="true">
      <span className="agent-caret" />
      <svg className="agent-arrow" width="22" height="24" viewBox="0 0 22 24">
        <path d="M2 2 L19 12 L11.5 13.6 L7.6 21.5 Z" />
      </svg>
      <span className="agent-tag">{label}</span>
    </div>
  )
}

// Заготовка слайда, пока модель его пишет: фирменный фон и мерцающие строки.
export function SkeletonSlide({ kind, active }: Readonly<{ kind: Slide['kind']; active: boolean }>) {
  const full = kind === 'title' || kind === 'closing'
  return (
    <div className={classes('slide live-skel', full && 'full', active && 'active')}>
      <span className="skel-logo" />
      <span className="skel-bar t1" />
      <span className="skel-bar t2" />
      {!full && (
        <>
          <span className="skel-bar l1" />
          <span className="skel-bar l2" />
          <span className="skel-bar l3" />
          <span className="skel-bar l4" />
        </>
      )}
    </div>
  )
}

