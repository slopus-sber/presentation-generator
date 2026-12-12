import { useState } from 'react'
import type { Slide } from '../api/types'
import { SlideView } from '../components/SlideView'

type Props = {
  slides: Slide[]
  current: number
  onSelect: (i: number) => void
  onMove?: ((id: string, to: number) => void) | undefined // нет — перетаскивание выключено (только просмотр)
  flash: string | null // миниатюра, изменённая ассистентом
}

/**
 * Куда встанет перетащенный слайд. Метка рисуется над целью: слайд встаёт перед ней,
 * а после изъятия слайда сверху цель сдвигается на 1. null — слайд остаётся на месте.
 */
function dropIndex(slides: Slide[], id: string | null, target: number): number | null {
  const from = slides.findIndex((x) => x.id === id)
  const to = from < target ? target - 1 : target
  return from < 0 || to === from ? null : to
}

// Миниатюры слайдов: выбор, перетаскивание, стрелки клавиатуры.
export function Thumbs({ slides, current, onSelect, onMove, flash }: Props) {
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<number | null>(null)
  return (
    <ol
      className="thumbs"
      aria-label="Слайды"
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const next = Math.max(0, Math.min(slides.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)))
          onSelect(next)
          ;(e.currentTarget.querySelectorAll('button.thumb')[next] as HTMLElement | undefined)?.focus()
        }
      }}
    >
      {slides.map((s, i) => (
        <li
          key={s.id}
          className={over === i && drag ? 'drop-target' : ''}
          onDragOver={(e) => {
            if (!drag) {return}
            e.preventDefault()
            setOver(i)
          }}
          onDrop={(e) => {
            e.preventDefault()
            const to = dropIndex(slides, drag, i)
            if (drag !== null && to !== null) {onMove?.(drag, to)}
            setDrag(null)
            setOver(null)
          }}
        >
          <span className="tnum">{i + 1}</span>
          <button
            type="button"
            className={`thumb${i === current ? ' on' : ''}${flash === s.id ? ' flash' : ''}`}
            aria-current={i === current}
            aria-label={`Слайд ${i + 1}`}
            draggable={!!onMove}
            onDragStart={() =>{  setDrag(s.id); }}
            onDragEnd={() => {
              setDrag(null)
              setOver(null)
            }}
            onClick={() =>{  onSelect(i); }}
          >
            <SlideView slide={s} n={i + 1} />
          </button>
        </li>
      ))}
    </ol>
  )
}
