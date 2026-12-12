import { useState } from 'react'
import type { Slide } from '../api/types'
import { SlideView } from '../components/SlideView'
import { slideHasUnverified } from '../lib/ops'

type Props = {
  slides: Slide[]
  current: number
  onSelect: (i: number) => void
  onMove: (id: string, to: number) => void
  flagUnverified: boolean
  flash: string | null // миниатюра, изменённая ассистентом
}

// Миниатюры слайдов: выбор, перетаскивание, стрелки клавиатуры.
export function Thumbs({ slides, current, onSelect, onMove, flagUnverified, flash }: Props) {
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
            if (!drag) return
            e.preventDefault()
            setOver(i)
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (drag) onMove(drag, i)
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
            draggable
            onDragStart={() => setDrag(s.id)}
            onDragEnd={() => {
              setDrag(null)
              setOver(null)
            }}
            onClick={() => onSelect(i)}
          >
            <SlideView slide={s} n={i + 1} />
            {flagUnverified && slideHasUnverified(s) && (
              <span className="tflag" title="На слайде есть цифры, которые нужно проверить" aria-label="есть цифры для проверки">
                !
              </span>
            )}
          </button>
        </li>
      ))}
    </ol>
  )
}
