// Copyright (c) 2026 SLOPUS Team
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentCursor, SkeletonSlide } from './liveParts'
import { CARET } from './liveReveal'

const FRAME = new DOMRect(10, 20, 200, 100)
const CARET_BOX = new DOMRect(60, 50, 1, 12)

function Frame({ typing, text }: Readonly<{ typing: boolean; text: string }>) {
  const frame = useRef<HTMLDivElement>(null)
  return (
    <div ref={frame}>
      <p>{text}</p>
      <AgentCursor frame={frame} typing={typing} label="Ассистент" />
    </div>
  )
}

const pointer = (container: HTMLElement) => container.querySelector<HTMLElement>('.agent-cursor')

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(FRAME)
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => CARET_BOX })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('AgentCursor', () => {
  it('пока модель думает, блуждает по слайду', () => {
    const { container } = render(<Frame typing={false} text="" />)
    expect(pointer(container)?.style.transform).toBe('translate(40px, 36px)')
    act(() => {
      vi.advanceTimersByTime(1700)
    })
    expect(pointer(container)?.style.transform).toBe('translate(124px, 42px)')
    expect(pointer(container)?.classList.contains('typing')).toBe(false)
  })

  it('во время печати стоит у текста и не блуждает', () => {
    const { container } = render(<Frame typing text={`Ито${CARET}`} />)
    expect(pointer(container)?.style.transform).toBe('translate(50px, 30px)')
    expect(pointer(container)?.classList.contains('typing')).toBe(true)
    expect(pointer(container)?.style.getPropertyValue('--h')).toBe('12px')
    act(() => {
      vi.advanceTimersByTime(1700)
    })
    expect(pointer(container)?.style.transform).toBe('translate(50px, 30px)')
  })

  it('печать идёт, но курсора в тексте нет — стоит в точке блуждания', () => {
    const { container } = render(<Frame typing text="без каретки" />)
    expect(pointer(container)?.style.transform).toBe('translate(40px, 36px)')
  })
})

describe('SkeletonSlide', () => {
  it('титульный — без строк пунктов, активный подсвечен', () => {
    const { container } = render(<SkeletonSlide kind="title" active />)
    expect(container.firstElementChild?.className).toBe('slide live-skel full active')
    expect(container.querySelectorAll('.skel-bar')).toHaveLength(2)
  })

  it('обычный слайд — со строками пунктов', () => {
    const { container } = render(<SkeletonSlide kind="bullets" active={false} />)
    expect(container.firstElementChild?.className).toBe('slide live-skel')
    expect(container.querySelectorAll('.skel-bar')).toHaveLength(6)
  })
})
