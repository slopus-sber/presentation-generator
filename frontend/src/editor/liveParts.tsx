// Copyright (c) 2026 SLOPUS Team
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Slide } from '../api/types'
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
      return rect.height > 0 ? rect : null
    }
  }
  return null
}

// Курсор ассистента: у печатаемого текста или блуждает по заготовке, пока модель думает.
// Положение пишется прямо в стиль элемента: это измерение DOM после отрисовки, а не состояние React.
export function AgentCursor({ frame, typing, label }: { frame: RefObject<HTMLDivElement | null>; typing: boolean; label: string }) {
  const cursor = useRef<HTMLDivElement | null>(null)
  const [step, setStep] = useState(0)
  useEffect(() => {
    const t = typing
      ? 0
      : window.setInterval(() => {
          setStep((n) => n + 1)
        }, WANDER_MS)
    return () => {
      window.clearInterval(t)
    }
  }, [typing])
  useLayoutEffect(() => {
    const el = frame.current
    const cur = cursor.current
    if (!el || !cur) {
      return
    }
    const box = el.getBoundingClientRect()
    const rect = typing ? caretRect(el) : null
    const [fx, fy] = WANDER[step % WANDER.length] ?? [0.5, 0.5]
    const x = rect ? rect.left - box.left : fx * box.width
    const y = rect ? rect.top - box.top : fy * box.height
    cur.classList.toggle('typing', rect !== null)
    cur.style.setProperty('--h', `${String(rect?.height ?? 0)}px`)
    cur.style.transform = `translate(${String(x)}px, ${String(y)}px)`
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
export function SkeletonSlide({ kind, active }: { kind: Slide['kind']; active: boolean }) {
  const full = kind === 'title' || kind === 'closing'
  return (
    <div className={`slide live-skel${full ? ' full' : ''}${active ? ' active' : ''}`}>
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

